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

import {
  SessionHook,
  type AppHandlers,
  type ContentsLike,
  type PermissionSessionLike,
  type RequestDetails,
} from './permission-hooks.js';

export type { CheckHandler, PermissionSessionLike, RequestHandler } from './permission-hooks.js';

export interface PermissionsHost {
  readonly app: {
    prependListener(event: 'session-created', listener: (session: PermissionSessionLike) => void): unknown;
    off(event: 'session-created', listener: (session: PermissionSessionLike) => void): unknown;
    isReady(): boolean;
  };
  /** Valid once the app is ready. */
  readonly defaultSession: () => PermissionSessionLike;
}

interface Entry {
  readonly record: PermissionRequest;
  claimed: boolean;
}

const DEFAULT_WAIT_MS = 10_000;

/** Permissions `*` does not cover: opening other programs and device access need a rule of their own. */
const EXPLICIT_ONLY = new Set(['openExternal', 'hid', 'serial', 'usb']);
/** What Electron refuses when the app has no handler (it grants the rest). */
const REFUSED_BY_DEFAULT = new Set(['deprecated-sync-clipboard-read']);

/**
 * Permission requests of every session (1.4). Each session is hooked when it is created, before the app
 * can set handlers (see {@link SessionHook}). While no rule applies, Electron gets the app's own handlers
 * (or none), wrapped only to record requests, so the app behaves as without the bridge. A rule `allow` or
 * `deny` answers requests and checks of its permission; under `app` the app's handler answers, or
 * Electron's default. Sessions that existed before the bridge started are left alone: their handlers
 * cannot be read, so replacing them could change the app.
 */
export class Permissions {
  readonly #host: PermissionsHost;
  readonly #now: () => number;
  readonly #undo: (() => void)[] = [];
  readonly #entries: Entry[] = [];
  readonly #listeners = new Set<() => void>();
  readonly #rules = new Map<string, PermissionDecision>();
  #default: PermissionDecision = 'app';
  readonly #hooks = new Map<PermissionSessionLike, SessionHook>();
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
    // First, so that an app listener setting handlers on the new session goes through the bridge's setters.
    app.prependListener('session-created', onSession);
    this.#undo.push(() => app.off('session-created', onSession));
  }

  /** Back to `app` everywhere, and forget the requests. Never throws. */
  restore(): void {
    this.#rules.clear();
    this.#default = 'app';
    this.#entries.length = 0;
    this.#notify();
    this.#syncAll();
  }

  /** `restore`, and give every session the app's own handlers back. */
  stop(): void {
    this.restore();
    for (const undo of this.#undo.splice(0)) undo();
    for (const hook of this.#hooks.values()) {
      try {
        hook.unhook();
      } catch {
        // A destroyed session has nothing left to restore.
      }
    }
    this.#hooks.clear();
  }

  setPolicy(input: MethodParams<'permission.policy'>): Envelope<MethodData<'permission.policy'>> {
    if (this.#host.app.isReady() && !this.#hooks.has(this.#host.defaultSession())) {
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
    this.#syncAll();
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
    return this.#rules.get(permission) ?? (EXPLICIT_ONLY.has(permission) ? 'app' : this.#default);
  }

  #active(): boolean {
    return this.#rules.size > 0 || this.#default !== 'app';
  }

  #syncAll(): void {
    for (const hook of this.#hooks.values()) {
      try {
        hook.sync();
      } catch {
        // A destroyed session takes no handlers.
      }
    }
  }

  #hook(session: PermissionSessionLike): void {
    if (this.#hooks.has(session)) return;
    const hook = new SessionHook(
      session,
      {
        request: (app) => (contents, permission, callback, details) => {
          this.#request(app, { contents, permission, callback, details });
        },
        check: (app) => (contents, permission, origin, details) =>
          this.#check(app, { contents, permission, origin, details }),
      },
      () => this.#active(),
    );
    this.#hooks.set(session, hook);
    hook.sync();
  }

  #request(
    own: AppHandlers,
    call: {
      contents: ContentsLike | null;
      permission: string;
      callback: (granted: boolean) => void;
      details: RequestDetails;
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
      if (record?.outcome === 'pending') {
        record.outcome = granted ? 'allowed' : 'denied';
        this.#notify();
      }
      call.callback(granted);
    };
    if (own.request === null) answer(!REFUSED_BY_DEFAULT.has(call.permission));
    else own.request(call.contents, call.permission, answer, call.details);
  }

  #check(
    own: AppHandlers,
    call: { contents: ContentsLike | null; permission: string; origin: string; details: unknown },
  ): boolean {
    const decision = this.#decision(call.permission);
    if (decision !== 'app') return decision === 'allow';
    return own.check === null
      ? !REFUSED_BY_DEFAULT.has(call.permission)
      : own.check(call.contents, call.permission, call.origin, call.details);
  }

  #record(
    call: { contents: ContentsLike | null; permission: string; details: RequestDetails | undefined },
    by: 'bridge' | 'app',
    outcome: PermissionRequest['outcome'],
  ): PermissionRequest | undefined {
    // Bookkeeping must never keep the page from its answer.
    try {
      return this.#remember(call, by, outcome);
    } catch {
      return undefined;
    }
  }

  #remember(
    call: { contents: ContentsLike | null; permission: string; details: RequestDetails | undefined },
    by: 'bridge' | 'app',
    outcome: PermissionRequest['outcome'],
  ): PermissionRequest {
    const { mediaTypes, requestingUrl } = call.details ?? {};
    const record: PermissionRequest = {
      id: `p${this.#next++}`,
      permission: call.permission,
      ...(mediaTypes === undefined || mediaTypes.length === 0 ? {} : { mediaTypes: [...mediaTypes] }),
      url: safeUrl(requestingUrl ?? ''),
      ...(typeof call.contents?.id === 'number' ? { target: `wc${call.contents.id}` } : {}),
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
