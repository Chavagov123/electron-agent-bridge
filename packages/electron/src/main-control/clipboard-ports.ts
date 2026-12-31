/** What the clipboard holds, as the bridge reports it. */
export interface ClipboardContent {
  readonly text: string;
  /** Empty when there is no HTML. */
  readonly html: string;
  readonly formats: string[];
  readonly image?: { width: number; height: number } | undefined;
}

/** Everything a clipboard held, kept to be put back later (opaque to callers). */
export interface SavedClipboard {
  readonly payload: unknown;
}

/** The clipboard behind one interface, whichever API the Electron version has. */
export interface ClipboardPort {
  /** Whether the API is asynchronous (Electron 40+): then putting the clipboard back takes real time. */
  readonly async: boolean;
  read(): Promise<ClipboardContent>;
  write(data: { text?: string; html?: string }): Promise<void>;
  save(): Promise<SavedClipboard>;
  put(saved: SavedClipboard): Promise<void>;
}

/** Electron up to 39: synchronous `readText`, `readHTML`, `readImage`, `write({ text, html, … })`. */
export interface LegacyClipboardLike {
  readText(): string;
  readHTML(): string;
  readRTF(): string;
  readImage(): { isEmpty(): boolean; getSize(): { width: number; height: number } };
  availableFormats(): string[];
  write(data: Record<string, unknown>): void;
  clear(): void;
}

/** Electron 40 and later: promises and `ClipboardItem`s, after the web's Clipboard API. */
export interface ModernClipboardLike {
  read(): Promise<ClipboardItemLike[]>;
  readText(): Promise<string>;
  write(items: unknown[]): Promise<void>;
  clear(): void;
}

export interface ClipboardItemLike {
  readonly types: readonly string[];
  getType(type: string): Promise<unknown>;
}

/** Electron's `ClipboardItem` class. */
export type ClipboardItemClass = new (items: Record<string, unknown>) => unknown;

/** The port for Electron's `clipboard` module, or `undefined` when its API is not one the bridge knows. */
export function clipboardPort(clipboard: unknown, itemClass?: ClipboardItemClass): ClipboardPort | undefined {
  const candidate = clipboard as Partial<Record<string, unknown>> | undefined;
  if (typeof candidate?.['readHTML'] === 'function') return legacyPort(clipboard as LegacyClipboardLike);
  if (typeof candidate?.['read'] === 'function' && itemClass !== undefined) {
    return modernPort(clipboard as ModernClipboardLike, itemClass);
  }
  return undefined;
}

export function legacyPort(clipboard: LegacyClipboardLike): ClipboardPort {
  return {
    async: false,
    read: () => {
      const formats = clipboard.availableFormats();
      const image = clipboard.readImage();
      return Promise.resolve({
        text: clipboard.readText(),
        html: formats.includes('text/html') ? clipboard.readHTML() : '',
        formats,
        image: image.isEmpty() ? undefined : image.getSize(),
      });
    },
    write: (data) => {
      clipboard.write(data);
      return Promise.resolve();
    },
    save: () => {
      const image = clipboard.readImage();
      const data = {
        text: clipboard.readText(),
        html: clipboard.readHTML(),
        rtf: clipboard.readRTF(),
        ...(image.isEmpty() ? {} : { image }),
      };
      return Promise.resolve({ payload: data });
    },
    put: (saved) => {
      const data = Object.fromEntries(
        Object.entries(saved.payload as Record<string, unknown>).filter(([, value]) => value !== ''),
      );
      if (Object.keys(data).length === 0) clipboard.clear();
      else clipboard.write(data);
      return Promise.resolve();
    },
  };
}

export function modernPort(clipboard: ModernClipboardLike, itemClass: ClipboardItemClass): ClipboardPort {
  return {
    async: true,
    read: async () => {
      const items = await clipboard.read();
      const formats = [...new Set(items.flatMap((item) => item.types))];
      return {
        text: await clipboard.readText(),
        html: await textOf(items, 'text/html'),
        formats,
        image: pngSize(await bytesOf(items, 'image/png')),
      };
    },
    write: (data) =>
      clipboard.write([
        new itemClass({
          ...(data.text === undefined ? {} : { 'text/plain': data.text }),
          ...(data.html === undefined ? {} : { 'text/html': data.html }),
        }),
      ]),
    // Read every type now: items from `read` may fetch their data lazily, after the clipboard changed.
    save: async () => {
      const items: Record<string, unknown>[] = [];
      for (const item of await clipboard.read()) {
        const entries: [string, unknown][] = [];
        for (const type of item.types) {
          try {
            entries.push([type, await item.getType(type)]);
          } catch {
            // A type the platform lists but cannot hand over is left out.
          }
        }
        if (entries.length > 0) items.push(Object.fromEntries(entries));
      }
      return { payload: items };
    },
    // Every saved type first; if the platform refuses one of them, the common ones, then the text.
    put: async (saved) => {
      const items = saved.payload as Record<string, unknown>[];
      if (items.length === 0) {
        clipboard.clear();
        return;
      }
      let failure: unknown;
      for (const keep of [undefined, COMMON_TYPES, ['text/plain']]) {
        const kept = items.map((item) => pick(item, keep)).filter((item) => Object.keys(item).length > 0);
        if (kept.length === 0) continue;
        try {
          await clipboard.write(kept.map((item) => new itemClass(item)));
          return;
        } catch (error) {
          failure = error;
        }
      }
      throw failure;
    },
  };
}

/** Types most clipboards and Electron's `write` take. */
const COMMON_TYPES = ['text/plain', 'text/html', 'image/png'];

function pick(item: Record<string, unknown>, types: readonly string[] | undefined): Record<string, unknown> {
  return types === undefined
    ? item
    : Object.fromEntries(Object.entries(item).filter(([type]) => types.includes(type)));
}

/**
 * The data of one type, or `undefined` when there is none: `getType` rejects for a type the clipboard
 * no longer holds (it changed since `read`) or cannot hand over.
 */
async function dataOf(items: ClipboardItemLike[], type: string): Promise<unknown> {
  const item = items.find((candidate) => candidate.types.includes(type));
  try {
    return item === undefined ? undefined : await item.getType(type);
  } catch {
    return undefined;
  }
}

async function textOf(items: ClipboardItemLike[], type: string): Promise<string> {
  const value = await dataOf(items, type);
  if (typeof value === 'string') return value;
  return value instanceof Blob ? value.text() : '';
}

async function bytesOf(items: ClipboardItemLike[], type: string): Promise<Uint8Array | undefined> {
  const value = await dataOf(items, type);
  return value instanceof Blob ? new Uint8Array(await value.slice(0, 32).arrayBuffer()) : undefined;
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** Width and height from a PNG's header (its IHDR chunk), or `undefined`. */
export function pngSize(bytes: Uint8Array | undefined): { width: number; height: number } | undefined {
  if (bytes === undefined || bytes.length < 24) return undefined;
  if (PNG_SIGNATURE.some((byte, index) => bytes[index] !== byte)) return undefined;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: view.getUint32(16), height: view.getUint32(20) };
}
