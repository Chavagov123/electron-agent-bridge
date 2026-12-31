import { describe, expect, it } from 'vitest';

import { Clipboard } from './clipboard.js';
import type { ClipboardContent, ClipboardPort, SavedClipboard } from './clipboard-ports.js';

/** An in-memory clipboard behind the port interface: what someone copied, and every write. */
class FakePort implements ClipboardPort {
  async = true;
  content: ClipboardContent = { text: '', html: '', formats: [] };
  writes = 0;
  failPut = false;
  /** A write the platform drops (another program holds the clipboard open). */
  dropWrites = false;

  read = (): Promise<ClipboardContent> => Promise.resolve(this.content);
  write = (data: { text?: string; html?: string }): Promise<void> => {
    this.writes += 1;
    if (this.dropWrites) return Promise.resolve();
    this.copy(data.text ?? '', data.html ?? '');
    return Promise.resolve();
  };
  save = (): Promise<SavedClipboard> => Promise.resolve({ payload: this.content });
  put = (saved: SavedClipboard): Promise<void> => {
    if (this.failPut) return Promise.reject(new Error('clipboard busy'));
    this.writes += 1;
    this.content = saved.payload as ClipboardContent;
    return Promise.resolve();
  };

  /** Someone (the user, the app) copies. */
  copy(text: string, html = ''): void {
    const formats = [text === '' ? undefined : 'text/plain', html === '' ? undefined : 'text/html'];
    this.content = { text, html, formats: formats.filter((format) => format !== undefined) };
  }
}

describe('Clipboard', () => {
  it('reads text, HTML, formats and the image size, clipped to maxChars, and changes nothing', async () => {
    const port = new FakePort();
    port.content = {
      text: 'ORD-1001 shipped',
      html: '<b>ORD-1001</b> shipped',
      formats: ['text/plain', 'text/html', 'image/png'],
      image: { width: 16, height: 8 },
    };
    const clipboard = new Clipboard(port);

    expect((await clipboard.read({})).data).toEqual({
      text: 'ORD-1001 shipped',
      html: '<b>ORD-1001</b> shipped',
      formats: ['text/plain', 'text/html', 'image/png'],
      image: { width: 16, height: 8 },
      truncated: false,
    });
    expect((await clipboard.read({ maxChars: 8 })).data).toMatchObject({
      text: 'ORD-1001',
      html: '<b>ORD-1',
      truncated: true,
    });
    expect(port.writes).toBe(0);
  });

  it('leaves html out when the clipboard has none', async () => {
    const port = new FakePort();
    port.copy('plain');
    expect((await new Clipboard(port).read({})).data).toEqual({
      text: 'plain',
      formats: ['text/plain'],
      truncated: false,
    });
  });

  it('writes, then puts back what was there before the first write', async () => {
    const port = new FakePort();
    port.copy('user secret', '<i>user</i>');
    const clipboard = new Clipboard(port);

    expect((await clipboard.write({ text: 'first' })).data.formats).toEqual(['text/plain']);
    await clipboard.write({ text: 'second', html: '<i>second</i>' });
    expect(port.content.text).toBe('second');

    // Not awaited: the read waits for the restore anyway.
    void clipboard.restore();
    expect((await clipboard.read({})).data).toMatchObject({ text: 'user secret', html: '<i>user</i>' });
    const writes = port.writes;
    await clipboard.restore();
    expect(port.writes).toBe(writes);
  });

  it('keeps what was copied after its write', async () => {
    const port = new FakePort();
    port.copy('user secret');
    const clipboard = new Clipboard(port);
    await clipboard.write({ text: 'test data' });
    // The app's Copy button (or the user) copies something.
    port.copy('ORD-1001');

    await clipboard.restore();
    expect(port.content.text).toBe('ORD-1001');
  });

  it('restores nothing without a write, and never rejects', async () => {
    const port = new FakePort();
    port.copy('user');
    const clipboard = new Clipboard(port);
    await clipboard.restore();
    expect(port.writes).toBe(0);

    await clipboard.write({ text: 'x' });
    port.failPut = true;
    await expect(clipboard.restore()).resolves.toBeUndefined();
    // Later operations still run.
    expect((await clipboard.read({})).data.text).toBe('x');
  });

  it('saves only once while concurrent writes queue', async () => {
    const port = new FakePort();
    port.copy('user');
    const clipboard = new Clipboard(port);
    await Promise.all([clipboard.write({ text: 'a' }), clipboard.write({ text: 'b' })]);
    await clipboard.restore();
    expect(port.content.text).toBe('user');
  });

  it('fails a write the clipboard did not take, and keeps what it had saved', async () => {
    const port = new FakePort();
    port.copy('user secret');
    const clipboard = new Clipboard(port);
    port.dropWrites = true;
    await expect(clipboard.write({ text: 'Ada' })).rejects.toMatchObject({ code: 'INTERNAL' });
    expect(clipboard.pending).toBe(false);
    // Nothing of the bridge's is on the clipboard: nothing to put back.
    await clipboard.restore();
    expect(port.content.text).toBe('user secret');

    port.dropWrites = false;
    await clipboard.write({ text: 'Ada' });
    expect(clipboard.pending).toBe(true);
    await clipboard.restore();
    expect([port.content.text, clipboard.pending]).toEqual(['user secret', false]);
  });

  it('accepts the platform wrapping HTML and changing line breaks', async () => {
    const port = new FakePort();
    port.write = (data) => {
      port.copy((data.text ?? '').replace(/\n/g, '\r\n'), `<meta charset="utf-8">${data.html ?? ''}`);
      return Promise.resolve();
    };
    const clipboard = new Clipboard(port);
    await expect(clipboard.write({ text: 'a\nb', html: '<b>a</b>' })).resolves.toMatchObject({ data: {} });
  });

  it('keeps the user’s latest copy while no write has taken yet', async () => {
    const port = new FakePort();
    port.copy('A');
    const clipboard = new Clipboard(port);
    port.dropWrites = true;
    await expect(clipboard.write({ text: 'X' })).rejects.toMatchObject({ code: 'INTERNAL' });
    // The user copies something else before the agent tries again.
    port.copy('B');
    port.dropWrites = false;
    await clipboard.write({ text: 'X' });
    await clipboard.restore();
    expect(port.content.text).toBe('B');
  });

  it('puts the user’s clipboard back after a write the platform altered', async () => {
    const port = new FakePort();
    port.copy('user');
    // Windows cuts text at a NUL.
    port.write = (data) => {
      port.copy((data.text ?? '').split('\u0000')[0] ?? '');
      return Promise.resolve();
    };
    const clipboard = new Clipboard(port);
    await expect(clipboard.write({ text: 'a\u0000b' })).rejects.toMatchObject({ code: 'INTERNAL' });
    expect([port.content.text, clipboard.pending]).toEqual(['a', true]);
    await clipboard.restore();
    expect(port.content.text).toBe('user');
  });

  it('counts a write under way as pending, and holds a quit only for the asynchronous API', async () => {
    const port = new FakePort();
    const clipboard = new Clipboard(port);
    const writing = clipboard.write({ text: 'x' });
    expect([clipboard.pending, clipboard.holdsQuit]).toEqual([true, true]);
    await writing;
    const legacy = Object.assign(new FakePort(), { async: false });
    const older = new Clipboard(legacy);
    await older.write({ text: 'x' });
    expect([older.pending, older.holdsQuit]).toEqual([true, false]);
  });
});
