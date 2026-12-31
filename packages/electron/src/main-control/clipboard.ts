import {
  BridgeError,
  ok,
  type Envelope,
  type MethodData,
  type MethodParams,
} from '@electron-agent-bridge/core';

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
  /** Writes asked for and not finished: the clipboard may already hold one. */
  #writing = 0;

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
    this.#writing += 1;
    return this.#serial(async () => {
      try {
        const before = await this.#port.read();
        // Until a write took, what is there now is the user's latest: keep that one.
        if (this.#written === undefined) this.#saved = await this.#port.save();
        await this.#port.write({
          ...(input.text === undefined ? {} : { text: input.text }),
          ...(input.html === undefined ? {} : { html: input.html }),
        });
        const now = await this.#port.read();
        if (!holds(now, input)) {
          // Changed all the same (the platform altered the data, e.g. cut it at a NUL): remember it, so
          // the user's clipboard is still put back.
          if (now.text !== before.text || now.html !== before.html) {
            this.#written = { text: now.text, html: now.html };
          }
          // A write can also fail silently (on Windows, while another program holds the clipboard open):
          // then it still holds the user's data, which a paste would put into the app.
          throw new BridgeError('INTERNAL', 'the clipboard did not take the write', {
            hint: 'Another program may be holding the clipboard; try again.',
          });
        }
        this.#written = { text: now.text, html: now.html };
        return ok({ formats: now.formats });
      } finally {
        this.#writing -= 1;
      }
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

  /** Whether the clipboard may hold the bridge's write (one done or under way), so `restore` may have work. */
  get pending(): boolean {
    return this.#written !== undefined || this.#writing > 0;
  }

  /** Whether a quit should wait for `restore`: only the asynchronous API needs time to put things back. */
  get holdsQuit(): boolean {
    return this.#port.async && this.pending;
  }

  #serial<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#queue.then(operation, operation);
    this.#queue = result.catch(() => undefined);
    return result;
  }
}

/** Whether the clipboard holds what was written (line breaks and the platform's HTML wrapping aside). */
function holds(
  now: { text: string; html: string },
  input: { text?: string | undefined; html?: string | undefined },
): boolean {
  const lines = (value: string): string => value.replace(/\r\n/g, '\n');
  if (input.text !== undefined && lines(now.text) !== lines(input.text)) return false;
  return input.html === undefined || lines(now.html).includes(lines(input.html));
}
