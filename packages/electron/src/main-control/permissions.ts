import {
  BridgeError,
  MAX_PERMISSION_REQUESTS,
  ok,
  type Envelope,
  type MethodData,
  type MethodParams,
  type PermissionDecision,
  type PermissionRequest,
} from '@electron-agent-bridge/core';
import { safeUrl } from '@electron-agent-bridge/engine';

interface ContentsLike {
  readonly id: number;
}

/** Electron's permission request handler. */
export type RequestHandler = (
  contents: ContentsLike,
  permission: string,
  callback: (granted: boolean) => void,
  details: { requestingUrl?: string; mediaTypes?: string[] },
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

export interface PermissionsHost {
  readonly app: {
    on(event: 'session-created', listener: (session: PermissionSessionLike) => void): unknown;
    off(event: 'session-created', listener: (session: PermissionSessionLike) => void): unknown;
    isReady(): boolean;
  };
}

/** The handlers the app set on one session (the bridge's own stay installed in their place). */
interface AppHandlers {
  request: RequestHandler | null;
  check: CheckHandler | null;
}

interface Entry {
  readonly record: PermissionRequest;
  claimed: boolean;
}

const DEFAULT_WAIT_MS = 10_000;

/**
 * Permission requests and checks of every session (1.4). The bridge installs its own handlers when a
 * session is created and keeps the app's: `setPermissionRequestHandler` and `setPermissionCheckHandler`
 * on that session record the app's handler instead of replacing the bridge's. Under `app` the app's
 * handler answers (or Electron's default, which grants); a rule `allow` or `deny` answers instead.
 * Sessions that existed before the bridge started (it was enabled after the app was ready) are left
 * alone: their handlers are unknown, so replacing them could change the app.
 */
export class Permissions {
  readonly #host: PermissionsHost;
  readonly #now: () => number;
  readonly #undo: (() => void)[] = [];
  readonly #entries: Entry[] = [];
  readonly #listeners = new Set<() => void>();
  readonly #rules = new Map<string, PermissionDecision>();
  #default: PermissionDecision = 'app';
  #sessions = 0;
  #next = 1;

  constructor(host: PermissionsHost, now: () => number = Date.now) {
    this.#host = host;
    this.#now = now;
  }

  start(): void {
    const { app } = this.#host;
    const onSession = (session: PermissionSessionLike): void => {
      this.#hook(session);
    };
    app.on('session-created', onSession);
    this.#undo.push(() => app.off('session-created', onSession));
  }

  /** Back to `app` everywhere, and forget the requests. Never throws. */
  restore(): void {
    this.#rules.clear();
    this.#default = 'app';
    this.#entries.length = 0;
    this.#notify();
  }

  /** `restore`, and give every session the app's own handlers back. */
  stop(): void {
    this.restore();
    for (const undo of this.#undo.splice(0).reverse()) {
      try {
        undo();
      } catch {
        // A destroyed session has nothing left to restore.
      }
    }
  }

  setPolicy(input: MethodParams<'permission.policy'>): Envelope<MethodData<'permission.policy'>> {
    if (this.#sessions === 0 && this.#host.app.isReady()) {
      throw new BridgeError(
        'UNSUPPORTED',
        'the bridge started after the app was ready: permissions are not watched',
        {
          hint: 'Load @electron-agent-bridge/electron/register first in the main process (or use Launch mode).',
        },
      );
    }
    if (input.permission === '*') this.#default = input.decision;
    else if (input.decision === 'app') this.#rules.delete(input.permission);
    else this.#rules.set(input.permission, input.decision);
    return ok(this.#policy());
  }

  list(): Envelope<MethodData<'permission.list'>> {
    return ok({ ...this.#policy(), requests: this.#entries.map((entry) => ({ ...entry.record })) });
  }

  async wait(input: MethodParams<'permission.wait'>): Promise<Envelope<MethodData<'permission.wait'>>> {
    const timeoutMs = input.timeoutMs ?? DEFAULT_WAIT_MS;
    const deadline = this.#now() + timeoutMs;
    for (;;) {
      const entry = this.#entries.find(
        (candidate) =>
          !candidate.claimed &&
          (input.permission === undefined || candidate.record.permission === input.permission),
      );
      if (entry !== undefined) {
        entry.claimed = true;
        return ok({ request: { ...entry.record } });
      }
      const left = deadline - this.#now();
      if (left <= 0 || !(await this.#changed(left))) {
        const what = input.permission === undefined ? 'permission' : JSON.stringify(input.permission);
        throw new BridgeError('TIMEOUT', `no ${what} request within ${timeoutMs} ms`, {
          hint: 'A permission the check already grants needs no request. Set a rule first to see every request.',
        });
      }
    }
  }

  #policy(): MethodData<'permission.policy'> {
    return { default: this.#default, rules: Object.fromEntries(this.#rules) };
  }

  #decision(permission: string): PermissionDecision {
    return this.#rules.get(permission) ?? this.#default;
  }

  #hook(session: PermissionSessionLike): void {
    // Electron's own methods, from the prototype: the app's calls below go to the bridge instead.
    const setRequest = session.setPermissionRequestHandler.bind(session);
    const setCheck = session.setPermissionCheckHandler.bind(session);
    const own: AppHandlers = { request: null, check: null };
    const target = session as unknown as Record<string, unknown>;
    target['setPermissionRequestHandler'] = (handler: RequestHandler | null): void => {
      own.request = handler;
    };
    target['setPermissionCheckHandler'] = (handler: CheckHandler | null): void => {
      own.check = handler;
    };
    setRequest((contents, permission, callback, details) => {
      this.#request(own, { contents, permission, callback, details });
    });
    setCheck((contents, permission, origin, details) =>
      this.#check(own, { contents, permission, origin, details }),
    );
    this.#sessions += 1;
    this.#undo.push(() => {
      delete target['setPermissionRequestHandler'];
      delete target['setPermissionCheckHandler'];
      setRequest(own.request);
      setCheck(own.check);
    });
  }

  #request(
    own: AppHandlers,
    call: {
      contents: ContentsLike;
      permission: string;
      callback: (granted: boolean) => void;
      details: { requestingUrl?: string; mediaTypes?: string[] };
    },
  ): void {
    const decision = this.#decision(call.permission);
    if (decision !== 'app') {
      this.#record(call, 'bridge', decision === 'allow' ? 'allowed' : 'denied');
      call.callback(decision === 'allow');
      return;
    }
    const record = this.#record(call, 'app', 'pending');
    const answer = (granted: boolean): void => {
      if (record.outcome === 'pending') {
        record.outcome = granted ? 'allowed' : 'denied';
        this.#notify();
      }
      call.callback(granted);
    };
    // Electron grants when the app has no handler.
    if (own.request === null) answer(true);
    else own.request(call.contents, call.permission, answer, call.details);
  }

  #check(
    own: AppHandlers,
    call: { contents: ContentsLike | null; permission: string; origin: string; details: unknown },
  ): boolean {
    const decision = this.#decision(call.permission);
    if (decision !== 'app') return decision === 'allow';
    // Electron grants when the app has no handler.
    return own.check === null ? true : own.check(call.contents, call.permission, call.origin, call.details);
  }

  #record(
    call: {
      contents: ContentsLike;
      permission: string;
      details: { requestingUrl?: string; mediaTypes?: string[] };
    },
    by: 'bridge' | 'app',
    outcome: PermissionRequest['outcome'],
  ): PermissionRequest {
    const { mediaTypes, requestingUrl } = call.details;
    const record: PermissionRequest = {
      id: `p${this.#next++}`,
      permission: call.permission,
      ...(mediaTypes === undefined || mediaTypes.length === 0 ? {} : { mediaTypes: [...mediaTypes] }),
      url: safeUrl(requestingUrl ?? ''),
      ...(typeof call.contents.id === 'number' ? { target: `wc${call.contents.id}` } : {}),
      outcome,
      by,
      at: this.#now(),
    };
    this.#entries.push({ record, claimed: false });
    if (this.#entries.length > MAX_PERMISSION_REQUESTS) this.#entries.shift();
    this.#notify();
    return record;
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
}
