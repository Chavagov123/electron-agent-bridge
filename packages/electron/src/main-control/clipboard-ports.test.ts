import { describe, expect, it } from 'vitest';

import {
  clipboardPort,
  pngSize,
  type ClipboardItemLike,
  type LegacyClipboardLike,
  type ModernClipboardLike,
} from './clipboard-ports.js';

/** Electron up to 39. */
interface LegacyData {
  text?: string;
  html?: string;
  rtf?: string;
  image?: unknown;
}

class LegacyFake implements LegacyClipboardLike {
  data: LegacyData = {};
  readText = (): string => this.data.text ?? '';
  readHTML = (): string => this.data.html ?? '';
  readRTF = (): string => this.data.rtf ?? '';
  readImage = () => ({
    isEmpty: () => this.data.image === undefined,
    getSize: () => ({ width: 2, height: 3 }),
  });
  availableFormats = (): string[] =>
    [this.data.text && 'text/plain', this.data.html && 'text/html', this.data.image && 'image/png'].filter(
      (format): format is string => typeof format === 'string',
    );
  write = (data: Record<string, unknown>): void => {
    this.data = { ...data };
  };
  clear = (): void => {
    this.data = {};
  };
}

/** Electron 40 and later: `ClipboardItem`s whose data is fetched lazily, like the real ones. */
class Item implements ClipboardItemLike {
  constructor(readonly entries: Record<string, unknown>) {}
  get types(): string[] {
    return Object.keys(this.entries);
  }
  getType = (type: string): Promise<unknown> => {
    const value = this.entries[type];
    if (value === undefined) return Promise.reject(new Error(`no ${type}`));
    return Promise.resolve(typeof value === 'string' ? new Blob([value], { type }) : value);
  };
}

class ModernFake implements ModernClipboardLike {
  items: Item[] = [];
  read = (): Promise<ClipboardItemLike[]> =>
    // Lazy, as the platform's: reading an item later sees whatever the clipboard holds then.
    Promise.resolve(
      this.items.map((item, index) => ({
        types: item.types,
        getType: (type: string) => (this.items[index] ?? item).getType(type),
      })),
    );
  readText = async (): Promise<string> => {
    const item = this.items.find((candidate) => candidate.types.includes('text/plain'));
    return item === undefined ? '' : ((await item.getType('text/plain')) as Blob).text();
  };
  write = (items: unknown[]): Promise<void> => {
    this.items = items as Item[];
    return Promise.resolve();
  };
  clear = (): void => {
    this.items = [];
  };
}

/** A 1×1 PNG's first 24 bytes: signature, IHDR length and type, width 640, height 480. */
function pngHeader(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]);
  new DataView(bytes.buffer).setUint32(16, width);
  new DataView(bytes.buffer).setUint32(20, height);
  return bytes;
}

describe('clipboardPort', () => {
  it('knows neither a missing clipboard nor the newer API without ClipboardItem', () => {
    expect(clipboardPort(undefined)).toBeUndefined();
    expect(clipboardPort(new ModernFake())).toBeUndefined();
  });

  it('reads, writes, saves and puts back through the older API', async () => {
    const legacy = new LegacyFake();
    legacy.data = { text: 'user', rtf: '{\\rtf1 user}', image: {} };
    const port = clipboardPort(legacy)!;
    expect(await port.read()).toEqual({
      text: 'user',
      html: '',
      formats: ['text/plain', 'image/png'],
      image: { width: 2, height: 3 },
    });
    const saved = await port.save();
    await port.write({ text: 'x', html: '<b>x</b>' });
    expect(legacy.data).toEqual({ text: 'x', html: '<b>x</b>' });
    await port.put(saved);
    expect(legacy.data).toMatchObject({ text: 'user', rtf: '{\\rtf1 user}' });
    expect(legacy.data.image).toBeDefined();

    const empty = new LegacyFake();
    const emptyPort = clipboardPort(empty)!;
    const nothing = await emptyPort.save();
    await emptyPort.write({ text: 'x' });
    await emptyPort.put(nothing);
    expect(empty.data).toEqual({});
  });

  it('reads, writes, saves and puts back through ClipboardItems', async () => {
    const modern = new ModernFake();
    modern.items = [
      new Item({
        'text/plain': 'user',
        'text/html': '<i>user</i>',
        'image/png': new Blob([pngHeader(640, 480).buffer as ArrayBuffer]),
      }),
    ];
    const port = clipboardPort(modern, Item)!;
    expect(await port.read()).toEqual({
      text: 'user',
      html: '<i>user</i>',
      formats: ['text/plain', 'text/html', 'image/png'],
      image: { width: 640, height: 480 },
    });

    // Saved eagerly: the items are lazy, and the write below replaces what they would read.
    const saved = await port.save();
    await port.write({ text: 'x' });
    expect(await port.read()).toEqual({ text: 'x', html: '', formats: ['text/plain'], image: undefined });
    await port.put(saved);
    expect(await port.read()).toMatchObject({
      text: 'user',
      html: '<i>user</i>',
      image: { width: 640, height: 480 },
    });

    modern.items = [];
    const nothing = await port.save();
    await port.write({ html: '<b>x</b>' });
    await port.put(nothing);
    expect(modern.items).toEqual([]);
  });

  it('sizes PNGs from their header only', () => {
    expect(pngSize(pngHeader(3, 5))).toEqual({ width: 3, height: 5 });
    expect(pngSize(new Uint8Array(24))).toBeUndefined();
    expect(pngSize(undefined)).toBeUndefined();
  });

  it('reads past a type the platform will not hand over', async () => {
    const modern = new ModernFake();
    modern.items = [new Item({ 'text/plain': 'user' })];
    const port = clipboardPort(modern, Item)!;
    const read = modern.read;
    // Listed, but rejected when fetched (the clipboard changed, or a private format).
    modern.read = async () =>
      (await read()).map((item) => ({
        types: [...item.types, 'text/html', 'image/png'],
        getType: (type: string) => item.getType(type),
      }));
    expect(await port.read()).toEqual({
      text: 'user',
      html: '',
      formats: ['text/plain', 'text/html', 'image/png'],
      image: undefined,
    });
  });

  it('puts back the common types when the platform refuses a private one', async () => {
    const modern = new ModernFake();
    modern.items = [new Item({ 'text/plain': 'user', 'text/html': '<i>user</i>', 'text/rtf': '{\\rtf1}' })];
    const port = clipboardPort(modern, Item)!;
    const saved = await port.save();
    await port.write({ text: 'x' });
    const write = modern.write;
    modern.write = (items) =>
      (items as Item[]).some((item) => item.types.includes('text/rtf'))
        ? Promise.reject(new Error('unsupported type'))
        : write(items);
    await port.put(saved);
    expect(await port.read()).toMatchObject({ text: 'user', html: '<i>user</i>' });
  });
});
