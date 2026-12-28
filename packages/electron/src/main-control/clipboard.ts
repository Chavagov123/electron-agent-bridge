import { ok, type Envelope, type MethodData, type MethodParams } from '@electron-agent-bridge/core';

import type { ClipboardPort, SavedClipboard } from './clipboard-ports.js';

/** What the bridge last wrote, to tell whether something else was copied since. */
interface Written {
  readonly text: string;
  readonly html: string;
}

const DEFAULT_READ_CHARS = 64 * 1024;

/**
 * The system clipboard. Reads change nothing. Before its first write the bridge keeps everything the
 * clipboard held; `restore` puts that back, but only while the clipboard still holds the bridge's last
 * write: what the app or the user copied since is never overwritten. Operations run one at a time, so a
 * read right after a reset sees the clipboard put back.
 */
export class Clipboard {
  readonly #port: ClipboardPort;
  #saved: SavedClipboard | undefined;
  #written: Written | undefined;
  #queue: Promise<unknown> = Promise.resolve();

  constructor(port: ClipboardPort) {
    this.#port = port;
  }

  read(input: MethodParams<'clipboard.read'>): Promise<Envelope<MethodData<'clipboard.read'>>> {
    return this.#serial(async () => {
      const limit = input.maxChars ?? DEFAULT_READ_CHARS;
      const { text, html, formats, image } = await this.#port.read();
      return ok({
        text: text.slice(0, limit),
        ...(html === '' ? {} : { html: html.slice(0, limit) }),
        formats,
        ...(image === undefined ? {} : { image }),
        truncated: text.length > limit || html.length > limit,
      });
    });
  }

  write(input: MethodParams<'clipboard.write'>): Promise<Envelope<MethodData<'clipboard.write'>>> {
    return this.#serial(async () => {
      this.#saved ??= await this.#port.save();
      await this.#port.write({
        ...(input.text === undefined ? {} : { text: input.text }),
        ...(input.html === undefined ? {} : { html: input.html }),
      });
      const now = await this.#port.read();
      this.#written = { text: now.text, html: now.html };
      return ok({ formats: now.formats });
    });
  }

  /**
   * Put back what the clipboard held before the first write, if nothing else was copied since. Never
   * throws; the returned promise settles once done (later operations wait for it anyway).
   */
  restore(): Promise<void> {
    return this.#serial(async () => {
      const saved = this.#saved;
      const written = this.#written;
      this.#saved = undefined;
      this.#written = undefined;
      if (saved === undefined || written === undefined) return;
      try {
        const now = await this.#port.read();
        if (now.text === written.text && now.html === written.html) await this.#port.put(saved);
      } catch {
        // Best effort: restoring must never break a reset or a disconnect.
      }
    });
  }

  #serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(operation, operation);
    this.#queue = result.catch(() => undefined);
    return result;
  }
}
