import { closeSync, fstatSync, mkdirSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join, relative, isAbsolute } from 'node:path';

import {
  BridgeError,
  MAX_DOWNLOADS,
  globMatcher,
  ok,
  type Download,
  type DownloadPolicy,
  type Envelope,
  type MethodData,
  type MethodInput,
} from '@electron-agent-bridge/core';
import { safeUrl } from '@electron-agent-bridge/engine';

/** Default `download.wait`. */
const DEFAULT_WAIT_MS = 10_000;
/** Default `download.read` size. */
const DEFAULT_READ_BYTES = 64 * 1024;

/** The parts of Electron's `DownloadItem` the bridge uses (faked in tests). */
export interface DownloadItemLike {
  getURL(): string;
  getFilename(): string;
  getMimeType(): string;
  getTotalBytes(): number;
  getReceivedBytes(): number;
  getSavePath(): string;
  setSavePath(path: string): void;
  cancel(): void;
  on(event: 'updated', listener: (event: unknown, state: 'progressing' | 'interrupted') => void): unknown;
  once(
    event: 'done',
    listener: (event: unknown, state: 'completed' | 'cancelled' | 'interrupted') => void,
  ): unknown;
}

type WillDownload = (event: unknown, item: DownloadItemLike, contents?: { readonly id: number }) => void;

/** The parts of Electron's `Session` the bridge uses. */
export interface DownloadSessionLike {
  on(event: 'will-download', listener: WillDownload): unknown;
  off(event: 'will-download', listener: WillDownload): unknown;
}

export interface DownloadsHost {
  readonly app: {
    on(event: 'session-created', listener: (session: DownloadSessionLike) => void): unknown;
    off(event: 'session-created', listener: (session: DownloadSessionLike) => void): unknown;
    whenReady(): Promise<unknown>;
  };
  readonly defaultSession: () => DownloadSessionLike;
}

interface Entry {
  readonly record: Download;
  readonly item: DownloadItemLike;
  /** Already returned by a `download.wait` without an id. */
  claimed: boolean;
  /** Where the bridge saved it (policy `save`). */
  ownPath?: string;
}

/**
 * Downloads of every session (FR9, 1.3): recorded as they start, progress and end, and handled by the
 * policy in force when they start. `save` writes each into its own folder under a temporary directory the
 * bridge owns, without a dialog; only those files can be read back. `restore` (reset, controller gone)
 * goes back to `app`, forgets the downloads and deletes the saved files; `stop` also unhooks the sessions.
 */
export class Downloads {
  readonly #host: DownloadsHost;
  readonly #now: () => number;
  readonly #hooked = new WeakSet<DownloadSessionLike>();
  readonly #undo: (() => void)[] = [];
  readonly #entries: Entry[] = [];
  readonly #listeners = new Set<() => void>();
  #policy: DownloadPolicy = 'app';
  #directory: string | undefined;
  /** Folders a delete failed for (a file still open on Windows): tried again on the next restore and on stop. */
  readonly #leftovers = new Set<string>();
  #next = 1;

  constructor(host: DownloadsHost, now: () => number = Date.now) {
    this.#host = host;
    this.#now = now;
  }

  start(): void {
    const { app } = this.#host;
    const onSession = (session: DownloadSessionLike): void => {
      this.#hook(session);
    };
    app.on('session-created', onSession);
    this.#undo.push(() => app.off('session-created', onSession));
    void app.whenReady().then(() => {
      this.#hook(this.#host.defaultSession());
    });
  }

  stop(): void {
    this.restore();
    for (const undo of this.#undo.splice(0)) undo();
  }

  /** Never throws: it runs on reset, on disconnect and on stop, before other clean-up. */
  restore(): void {
    this.#policy = 'app';
    // Downloads still writing into the bridge's folder would keep their files open.
    for (const entry of this.#entries) {
      if (entry.ownPath !== undefined && !entry.record.done) {
        try {
          entry.item.cancel();
        } catch {
          // Already over.
        }
      }
    }
    this.#entries.length = 0;
    this.#notify();
    if (this.#directory !== undefined) this.#leftovers.add(this.#directory);
    this.#directory = undefined;
    for (const directory of this.#leftovers) {
      try {
        rmSync(directory, { recursive: true, force: true, maxRetries: 2 });
        this.#leftovers.delete(directory);
      } catch {
        // Still in use: the next restore or stop tries again.
      }
    }
  }

  setPolicy(input: MethodInput<'download.policy'>): Envelope<MethodData<'download.policy'>> {
    this.#policy = input.policy;
    return ok({ policy: this.#policy });
  }

  list(): Envelope<MethodData<'download.list'>> {
    return ok({ policy: this.#policy, downloads: this.#entries.map((entry) => ({ ...entry.record })) });
  }

  async wait(input: MethodInput<'download.wait'>): Promise<Envelope<MethodData<'download.wait'>>> {
    const timeoutMs = input.timeoutMs ?? DEFAULT_WAIT_MS;
    const matches = input.url === undefined ? () => true : globMatcher(input.url);
    const find = (): Entry | undefined =>
      input.id === undefined
        ? this.#entries.find((entry) => !entry.claimed && matches(entry.record.url))
        : this.#entries.find((entry) => entry.record.id === input.id);
    if (input.id !== undefined && find() === undefined) throw this.#notFound(input.id);
    const deadline = this.#now() + timeoutMs;
    for (;;) {
      const entry = find();
      if (entry?.record.done === true) {
        if (input.id === undefined) entry.claimed = true;
        return ok({ download: { ...entry.record } });
      }
      const left = deadline - this.#now();
      if (left <= 0 || !(await this.#changed(left))) {
        throw new BridgeError(
          'TIMEOUT',
          entry === undefined
            ? `no download ${input.url === undefined ? '' : `matching ${JSON.stringify(input.url)} `}started within ${timeoutMs} ms`
            : `download ${entry.record.id} still in progress after ${timeoutMs} ms`,
          {
            hint:
              this.#policy === 'app'
                ? 'The policy is `app`: the app may be showing a save dialog. Set policy `save` before starting the download.'
                : `Downloads so far: ${this.#summary()}.`,
          },
        );
      }
    }
  }

  read(input: MethodInput<'download.read'>): Envelope<MethodData<'download.read'>> {
    const entry = this.#entries.find((candidate) => candidate.record.id === input.id);
    if (entry === undefined) throw this.#notFound(input.id);
    const path = entry.ownPath;
    if (path === undefined || !this.#owns(path)) {
      throw new BridgeError('UNSUPPORTED', `download ${input.id} was not saved by the bridge`, {
        hint: 'Only downloads made under policy `save` can be read. Set it before starting the download.',
      });
    }
    if (entry.record.state !== 'completed') {
      throw new BridgeError('NOT_FOUND', `download ${input.id} is ${entry.record.state}, not completed`, {
        hint: 'Wait for it with download.wait first.',
      });
    }
    const limit = input.maxBytes ?? DEFAULT_READ_BYTES;
    // Only the bytes returned: the file may be gigabytes, and this is the app's main process.
    const file = openSync(path, 'r');
    let bytes: number;
    let buffer: Buffer;
    try {
      bytes = fstatSync(file).size;
      buffer = Buffer.alloc(Math.min(limit, bytes));
      let read = 0;
      while (read < buffer.length) {
        const got = readSync(file, buffer, read, buffer.length - read, read);
        if (got === 0) break;
        read += got;
      }
      buffer = buffer.subarray(0, read);
    } finally {
      closeSync(file);
    }
    const encoding = input.encoding ?? 'text';
    return ok({
      encoding,
      content: encoding === 'text' ? buffer.toString('utf8') : buffer.toString('base64'),
      bytes,
      truncated: bytes > limit,
    });
  }

  #hook(session: DownloadSessionLike): void {
    if (this.#hooked.has(session)) return;
    this.#hooked.add(session);
    const listener: WillDownload = (_event, item, contents) => {
      try {
        this.#began(item, contents?.id);
      } catch {
        // Never break the app's download over bookkeeping.
      }
    };
    session.on('will-download', listener);
    this.#undo.push(() => session.off('will-download', listener));
  }

  #began(item: DownloadItemLike, contentsId: number | undefined): void {
    const id = `d${this.#next++}`;
    const policy = this.#policy;
    let ownPath: string | undefined;
    if (policy === 'save') {
      // Each in its own folder: two downloads with the same name do not overwrite each other.
      const folder = join(this.#ownDirectory(), id);
      mkdirSync(folder, { recursive: true });
      ownPath = join(folder, safeName(item.getFilename()));
      item.setSavePath(ownPath);
    }
    const record: Download = {
      id,
      url: safeUrl(item.getURL()),
      filename: item.getFilename(),
      mimeType: item.getMimeType(),
      totalBytes: item.getTotalBytes(),
      receivedBytes: item.getReceivedBytes(),
      state: 'progressing',
      done: false,
      policy,
      readable: false,
      ...(contentsId === undefined ? {} : { target: `wc${contentsId}` }),
      startedAt: this.#now(),
    };
    const entry: Entry = { record, item, claimed: false, ...(ownPath === undefined ? {} : { ownPath }) };
    this.#remember(entry);
    item.on('updated', (_event, state) => {
      record.state = state;
      record.receivedBytes = item.getReceivedBytes();
      record.totalBytes = item.getTotalBytes();
      this.#notify();
    });
    item.once('done', (_event, state) => {
      record.state = state;
      record.done = true;
      record.receivedBytes = item.getReceivedBytes();
      record.totalBytes = item.getTotalBytes();
      record.endedAt = this.#now();
      // The app may have chosen its own path after the bridge did: only the bridge's files are readable.
      record.readable = state === 'completed' && ownPath !== undefined && item.getSavePath() === ownPath;
      if (!record.readable) delete entry.ownPath;
      this.#notify();
    });
    if (policy === 'cancel') item.cancel();
    this.#notify();
  }

  #remember(entry: Entry): void {
    this.#entries.push(entry);
    while (this.#entries.length > MAX_DOWNLOADS) {
      const index = this.#entries.findIndex((candidate) => candidate.record.done);
      this.#entries.splice(index === -1 ? 0 : index, 1);
    }
  }

  #ownDirectory(): string {
    this.#directory ??= mkdtempSync(join(tmpdir(), 'eab-downloads-'));
    return this.#directory;
  }

  #owns(path: string): boolean {
    if (this.#directory === undefined) return false;
    const inside = relative(this.#directory, path);
    return inside !== '' && !inside.startsWith('..') && !isAbsolute(inside);
  }

  /** Resolves true on the next change, false after `ms` without one. */
  #changed(ms: number): Promise<boolean> {
    return new Promise((resolve) => {
      const done = (changed: boolean): void => {
        clearTimeout(timer);
        this.#listeners.delete(onChange);
        resolve(changed);
      };
      const onChange = (): void => {
        done(true);
      };
      const timer = setTimeout(() => {
        done(false);
      }, ms);
      this.#listeners.add(onChange);
    });
  }

  #notify(): void {
    for (const listener of [...this.#listeners]) listener();
  }

  #notFound(id: string): BridgeError {
    return new BridgeError('NOT_FOUND', `no download ${JSON.stringify(id)}`, {
      hint: `Downloads: ${this.#summary()}.`,
    });
  }

  #summary(): string {
    if (this.#entries.length === 0) return 'none';
    return this.#entries.map(({ record }) => `${record.id} ${record.state} ${record.filename}`).join(', ');
  }
}

/** A file name that stays inside its folder. */
function safeName(name: string): string {
  const base = basename(name.replaceAll('\\', '/')).trim();
  return base === '' || base === '.' || base === '..' ? 'download' : base;
}
