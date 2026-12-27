import { EventEmitter } from 'node:events';
import { existsSync, writeFileSync } from 'node:fs';

import { afterEach, describe, expect, it } from 'vitest';

import { Downloads, type DownloadItemLike, type DownloadSessionLike } from './downloads.js';

class FakeItem extends EventEmitter implements DownloadItemLike {
  savePath = '';
  received = 0;
  cancelled = false;

  constructor(
    readonly url: string,
    readonly filename: string,
    readonly total = 5,
  ) {
    super();
  }

  getURL = (): string => this.url;
  getFilename = (): string => this.filename;
  getMimeType = (): string => 'text/csv';
  getTotalBytes = (): number => this.total;
  getReceivedBytes = (): number => this.received;
  getSavePath = (): string => this.savePath;
  setSavePath = (path: string): void => {
    this.savePath = path;
  };
  cancel = (): void => {
    this.cancelled = true;
    this.emit('done', {}, 'cancelled');
  };

  /** Write `content` where it was told to save, then finish. */
  complete(content: string): void {
    if (this.savePath !== '') writeFileSync(this.savePath, content);
    this.received = content.length;
    this.emit('done', {}, 'completed');
  }
}

class FakeSession extends EventEmitter implements DownloadSessionLike {
  start(item: FakeItem, contentsId = 3): void {
    this.emit('will-download', {}, item, { id: contentsId });
  }
}

function setup(): { downloads: Downloads; session: FakeSession; ready: Promise<unknown>; app: EventEmitter } {
  const session = new FakeSession();
  const app = new EventEmitter() as EventEmitter & { whenReady(): Promise<unknown> };
  const ready = Promise.resolve();
  app.whenReady = () => ready;
  const downloads = new Downloads({ app, defaultSession: () => session });
  downloads.start();
  running.push(downloads);
  return { downloads, session, ready, app };
}

const running: Downloads[] = [];
afterEach(() => {
  for (const downloads of running.splice(0)) downloads.stop();
});

describe('Downloads', () => {
  it('leaves downloads to the app by default, and records them', async () => {
    const { downloads, session, ready } = setup();
    await ready;
    const item = new FakeItem('https://example.test/r.csv?token=secret', 'r.csv');
    session.start(item);
    expect(item.savePath).toBe('');
    item.complete('a,b');
    const [record] = downloads.list().data.downloads;
    expect(record).toMatchObject({
      id: 'd1',
      filename: 'r.csv',
      state: 'completed',
      done: true,
      policy: 'app',
      readable: false,
      target: 'wc3',
    });
    expect(record?.url).not.toContain('secret');
  });

  it('saves into its own folder under policy save, and reads the file back', async () => {
    const { downloads, session, ready } = setup();
    await ready;
    downloads.setPolicy({ policy: 'save' });
    const item = new FakeItem('https://example.test/r.csv', '../r.csv');
    session.start(item);
    expect(item.savePath).toMatch(/eab-downloads-.*d1.r\.csv$/);
    item.complete('id,total\n1,9\n');
    const { download } = (await downloads.wait({})).data;
    expect(download).toMatchObject({ id: 'd1', readable: true, policy: 'save' });
    expect(downloads.read({ id: 'd1' }).data).toEqual({
      encoding: 'text',
      content: 'id,total\n1,9\n',
      bytes: 13,
      truncated: false,
    });
    expect(downloads.read({ id: 'd1', maxBytes: 2, encoding: 'base64' }).data).toMatchObject({
      content: Buffer.from('id').toString('base64'),
      truncated: true,
    });
    // Reset: back to app, forgotten, files deleted.
    const path = item.savePath;
    downloads.restore();
    expect(existsSync(path)).toBe(false);
    expect(downloads.list().data).toEqual({ policy: 'app', downloads: [] });
  });

  it('cancels downloads still saving into its folder on reset, and never throws', async () => {
    const { downloads, session, ready } = setup();
    await ready;
    const appOwned = new FakeItem('https://example.test/a.bin', 'a.bin');
    session.start(appOwned);
    downloads.setPolicy({ policy: 'save' });
    const saving = new FakeItem('https://example.test/big.iso', 'big.iso');
    session.start(saving);
    writeFileSync(saving.savePath, 'partial');
    expect(() => {
      downloads.restore();
    }).not.toThrow();
    expect(saving.cancelled).toBe(true);
    // Not the bridge's: left to the app.
    expect(appOwned.cancelled).toBe(false);
    expect(existsSync(saving.savePath)).toBe(false);
  });

  it('cancels under policy cancel', async () => {
    const { downloads, session, ready } = setup();
    await ready;
    downloads.setPolicy({ policy: 'cancel' });
    const item = new FakeItem('https://example.test/big.zip', 'big.zip');
    session.start(item);
    expect(item.cancelled).toBe(true);
    expect((await downloads.wait({ timeoutMs: 0 })).data.download.state).toBe('cancelled');
  });

  it('waits for the next unreturned download, by URL glob', async () => {
    const { downloads, session, ready } = setup();
    await ready;
    downloads.setPolicy({ policy: 'save' });
    const waiting = downloads.wait({ url: '*report*', timeoutMs: 2_000 });
    const other = new FakeItem('https://example.test/logo.png', 'logo.png');
    const report = new FakeItem('https://example.test/report.csv', 'report.csv');
    session.start(other);
    session.start(report);
    other.complete('png');
    report.complete('x');
    expect((await waiting).data.download.id).toBe('d2');
    // Each download is returned once by waits without an id; with an id, again.
    expect((await downloads.wait({ timeoutMs: 0 })).data.download.id).toBe('d1');
    await expect(downloads.wait({ timeoutMs: 0 })).rejects.toMatchObject({ code: 'TIMEOUT' });
    expect((await downloads.wait({ id: 'd2', timeoutMs: 0 })).data.download.id).toBe('d2');
  });

  it('refuses to read what it did not save, and unknown ids', async () => {
    const { downloads, session, ready } = setup();
    await ready;
    const item = new FakeItem('https://example.test/r.csv', 'r.csv');
    session.start(item);
    item.complete('x');
    expect(() => downloads.read({ id: 'd1' })).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
    expect(() => downloads.read({ id: 'd9' })).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }));
    await expect(downloads.wait({ id: 'd9' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('does not let the app path be read when the app chose its own', async () => {
    const { downloads, session, ready } = setup();
    await ready;
    downloads.setPolicy({ policy: 'save' });
    const item = new FakeItem('https://example.test/r.csv', 'r.csv');
    session.start(item);
    const ours = item.savePath;
    item.savePath = `${ours}.elsewhere`;
    item.emit('done', {}, 'completed');
    expect(downloads.list().data.downloads[0]?.readable).toBe(false);
    expect(() => downloads.read({ id: 'd1' })).toThrow(expect.objectContaining({ code: 'UNSUPPORTED' }));
  });

  it('hooks sessions created later, once each, and unhooks them on stop', async () => {
    const { downloads, session, ready, app } = setup();
    await ready;
    const later = new FakeSession();
    app.emit('session-created', later);
    app.emit('session-created', session);
    expect(session.listenerCount('will-download')).toBe(1);
    expect(later.listenerCount('will-download')).toBe(1);
    later.start(new FakeItem('https://example.test/a', 'a'));
    expect(downloads.list().data.downloads).toHaveLength(1);
    downloads.stop();
    expect(session.listenerCount('will-download')).toBe(0);
    expect(later.listenerCount('will-download')).toBe(0);
    expect(app.listenerCount('session-created')).toBe(0);
  });
});
