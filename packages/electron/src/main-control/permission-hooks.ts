export interface ContentsLike {
  readonly id: number;
}

export interface RequestDetails {
  requestingUrl?: string;
  mediaTypes?: string[];
}

/** Electron's permission request handler. */
export type RequestHandler = (
  contents: ContentsLike | null,
  permission: string,
  callback: (granted: boolean) => void,
  details: RequestDetails,
) => void;
/** Electron's permission check handler. */
export type CheckHandler = (
  contents: ContentsLike | null,
  permission: string,
  origin: string,
  details: unknown,
) => boolean;

export interface PermissionSessionLike {
  setPermissionRequestHandler(handler: RequestHandler | null): void;
  setPermissionCheckHandler(handler: CheckHandler | null): void;
}

/** The handlers the app set on a session; `null` where it set none. */
export interface AppHandlers {
  request: RequestHandler | null;
  check: CheckHandler | null;
}

/**
 * One session's permission handlers. Its two setters are replaced: the app's calls record the app's
 * handler, and `sync` decides what Electron gets. The bridge's handlers are installed only while they
 * are needed: while rules apply (`active`), or to pass requests on to the app's own handler and record
 * them. Otherwise Electron keeps its default (no handler), so an idle bridge changes nothing.
 */
export class SessionHook {
  readonly app: AppHandlers = { request: null, check: null };
  readonly #setRequest: (handler: RequestHandler | null) => void;
  readonly #setCheck: (handler: CheckHandler | null) => void;
  readonly #target: Record<string, unknown>;
  readonly #bridge: { request: RequestHandler; check: CheckHandler };
  readonly #active: () => boolean;

  constructor(
    session: PermissionSessionLike,
    bridge: { request: (app: AppHandlers) => RequestHandler; check: (app: AppHandlers) => CheckHandler },
    active: () => boolean,
  ) {
    // Electron's own methods, from the prototype, before they are shadowed below.
    this.#setRequest = session.setPermissionRequestHandler.bind(session);
    this.#setCheck = session.setPermissionCheckHandler.bind(session);
    this.#bridge = { request: bridge.request(this.app), check: bridge.check(this.app) };
    this.#active = active;
    this.#target = session as unknown as Record<string, unknown>;
    this.#target['setPermissionRequestHandler'] = (handler: RequestHandler | null): void => {
      this.app.request = handler;
      this.sync();
    };
    this.#target['setPermissionCheckHandler'] = (handler: CheckHandler | null): void => {
      this.app.check = handler;
      this.sync();
    };
  }

  /** Give Electron the bridge's handlers where needed, else the app's (or none). */
  sync(): void {
    const active = this.#active();
    this.#setRequest(active || this.app.request !== null ? this.#bridge.request : null);
    this.#setCheck(active ? this.#bridge.check : this.app.check);
  }

  /** Electron's setters back, and the app's handlers installed. */
  unhook(): void {
    delete this.#target['setPermissionRequestHandler'];
    delete this.#target['setPermissionCheckHandler'];
    this.#setRequest(this.app.request);
    this.#setCheck(this.app.check);
  }
}
