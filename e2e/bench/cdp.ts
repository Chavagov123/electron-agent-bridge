/**
 * A minimal Chrome DevTools Protocol client over Node's global WebSocket: one socket per page target.
 * Used by the raw-CDP driver and by the probe that checks task results for every driver.
 */

export interface PageTarget {
  readonly id: string;
  readonly type: string;
  readonly title: string;
  readonly url: string;
  readonly webSocketDebuggerUrl: string;
}

/** Page targets of the app listening on `port` (`/json/list`), plus the raw response for byte counting. */
export async function listTargets(port: number): Promise<{ targets: PageTarget[]; raw: string }> {
  const response = await fetch(`http://127.0.0.1:${port}/json/list`);
  const raw = await response.text();
  const targets = (JSON.parse(raw) as PageTarget[]).filter((target) => target.type === 'page');
  return { targets, raw };
}

interface Pending {
  resolve(value: unknown): void;
  reject(error: Error): void;
}

export class CdpPage {
  readonly #socket: WebSocket;
  readonly #pending = new Map<number, Pending>();
  readonly #listeners = new Map<string, ((params: unknown, raw: string) => void)[]>();
  #nextId = 1;

  private constructor(socket: WebSocket) {
    this.#socket = socket;
    // A page that closes or reloads its socket must fail what is waiting on it, not leave it hanging.
    const fail = (): void => {
      for (const pending of this.#pending.values()) pending.reject(new Error('the page connection closed'));
      this.#pending.clear();
    };
    socket.addEventListener('close', fail);
    socket.addEventListener('error', fail);
    socket.addEventListener('message', (event) => {
      const raw = String(event.data);
      const message = JSON.parse(raw) as {
        id?: number;
        method?: string;
        params?: unknown;
        result?: unknown;
        error?: { message: string };
      };
      if (message.id !== undefined) {
        const pending = this.#pending.get(message.id);
        this.#pending.delete(message.id);
        if (message.error) pending?.reject(new Error(message.error.message));
        else pending?.resolve({ result: message.result, raw });
        return;
      }
      for (const listener of this.#listeners.get(message.method ?? '') ?? []) listener(message.params, raw);
    });
  }

  static connect(url: string): Promise<CdpPage> {
    return new Promise((resolve, reject) => {
      const socket = new WebSocket(url);
      socket.addEventListener(
        'open',
        () => {
          resolve(new CdpPage(socket));
        },
        { once: true },
      );
      socket.addEventListener(
        'error',
        () => {
          reject(new Error(`cannot connect to ${url}`));
        },
        { once: true },
      );
    });
  }

  /** Send a command; resolves with the result and the raw JSON reply (what a client would read). */
  send(method: string, params: object = {}): Promise<{ result: unknown; raw: string }> {
    if (this.#socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error(`cannot send ${method}: the page connection is closed`));
    }
    const id = this.#nextId++;
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject });
      this.#socket.send(JSON.stringify({ id, method, params }));
    });
  }

  on(method: string, listener: (params: unknown, raw: string) => void): void {
    this.#listeners.set(method, [...(this.#listeners.get(method) ?? []), listener]);
  }

  /** Evaluate an expression in the page and return its value (promises are awaited). */
  async evaluate(expression: string): Promise<{ value: unknown; raw: string }> {
    const { result, raw } = await this.send('Runtime.evaluate', {
      expression,
      returnByValue: true,
      awaitPromise: true,
    });
    const reply = result as { result: { value?: unknown }; exceptionDetails?: { text: string } };
    if (reply.exceptionDetails) throw new Error(`page threw: ${reply.exceptionDetails.text}`);
    return { value: reply.result.value, raw };
  }

  close(): void {
    this.#socket.close();
  }
}
