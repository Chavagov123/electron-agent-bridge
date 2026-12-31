import { EventEmitter } from 'node:events';

import { describe, expect, it } from 'vitest';

import {
  Permissions,
  type CheckHandler,
  type PermissionSessionLike,
  type RequestHandler,
} from './permissions.js';

/** A session whose setters live on the prototype, as Electron's do; it keeps what was installed last. */
class FakeSession implements PermissionSessionLike {
  request: RequestHandler | null = null;
  check: CheckHandler | null = null;

  setPermissionRequestHandler(handler: RequestHandler | null): void {
    this.request = handler;
  }

  setPermissionCheckHandler(handler: CheckHandler | null): void {
    this.check = handler;
  }

  /** A page asks, as Chromium would; resolves with the answer (or `undefined` while none came). */
  ask(permission: string, url = 'file:///app/index.html?token=abc'): { answer: boolean | undefined } {
    const result: { answer: boolean | undefined } = { answer: undefined };
    const callback = (granted: boolean): void => {
      result.answer = granted;
    };
    // Electron grants without a handler.
    if (this.request === null) callback(true);
    else this.request({ id: 3 }, permission, callback, { requestingUrl: url, mediaTypes: ['audio'] });
    return result;
  }

  checks(permission: string): boolean {
    return this.check === null ? true : this.check({ id: 3 }, permission, 'file://', {});
  }
}

class FakeApp extends EventEmitter {
  ready = false;
  isReady = (): boolean => this.ready;
}

function started(): { app: FakeApp; session: FakeSession; permissions: Permissions } {
  const app = new FakeApp();
  let now = 1_000;
  const permissions = new Permissions({ app }, () => now++);
  permissions.start();
  const session = new FakeSession();
  app.emit('session-created', session);
  return { app, session, permissions };
}

describe('Permissions', () => {
  it('leaves requests to Electron’s default and records them', async () => {
    const { session, permissions } = started();
    expect(session.ask('notifications').answer).toBe(true);
    expect(session.checks('geolocation')).toBe(true);
    const { data } = permissions.list();
    expect(data).toEqual({
      default: 'app',
      rules: {},
      requests: [
        {
          id: 'p1',
          permission: 'notifications',
          mediaTypes: ['audio'],
          url: expect.not.stringContaining('abc') as unknown,
          target: 'wc3',
          outcome: 'allowed',
          by: 'app',
          at: 1_000,
        },
      ],
    });
    expect((await permissions.wait({ permission: 'notifications' })).data.request.id).toBe('p1');
  });

  it('answers with rules, requests and checks alike, and the default for the rest', () => {
    const { session, permissions } = started();
    permissions.setPolicy({ permission: 'media', decision: 'deny' });
    expect(permissions.setPolicy({ permission: '*', decision: 'allow' }).data).toEqual({
      default: 'allow',
      rules: { media: 'deny' },
    });
    expect(session.ask('media').answer).toBe(false);
    expect(session.checks('media')).toBe(false);
    expect(session.ask('geolocation').answer).toBe(true);
    expect(
      permissions.list().data.requests.map((request) => [request.permission, request.outcome, request.by]),
    ).toEqual([
      ['media', 'denied', 'bridge'],
      ['geolocation', 'allowed', 'bridge'],
    ]);
    // `app` removes a rule.
    expect(permissions.setPolicy({ permission: 'media', decision: 'app' }).data.rules).toEqual({});
  });

  it('keeps the app’s handlers: they answer under `app`, and get their session back on stop', () => {
    const { session, permissions } = started();
    const pending: ((granted: boolean) => void)[] = [];
    // The app sets its handlers after the bridge hooked the session.
    session.setPermissionRequestHandler((_contents, permission, callback) => {
      if (permission === 'media') pending.push(callback);
      else callback(permission !== 'geolocation');
    });
    session.setPermissionCheckHandler((_contents, permission) => permission !== 'geolocation');
    expect(session.request).not.toBeNull();

    expect(session.ask('geolocation').answer).toBe(false);
    expect(session.checks('geolocation')).toBe(false);
    // An app that asks the user answers later.
    const media = session.ask('media');
    expect(permissions.list().data.requests.at(-1)?.outcome).toBe('pending');
    pending[0]?.(true);
    expect(media.answer).toBe(true);
    expect(permissions.list().data.requests.at(-1)?.outcome).toBe('allowed');

    permissions.setPolicy({ permission: 'geolocation', decision: 'allow' });
    expect(session.ask('geolocation').answer).toBe(true);

    permissions.stop();
    // The app's own handlers are back in place, and its setter is Electron's again.
    expect(session.ask('geolocation').answer).toBe(false);
    expect(Object.hasOwn(session, 'setPermissionRequestHandler')).toBe(false);
    expect(permissions.list().data).toEqual({ default: 'app', rules: {}, requests: [] });
  });

  it('forgets rules and requests on restore, and waits for the next request', async () => {
    const { session, permissions } = started();
    permissions.setPolicy({ permission: '*', decision: 'deny' });
    session.ask('midi');
    permissions.restore();
    expect(permissions.list().data).toEqual({ default: 'app', rules: {}, requests: [] });

    const waiting = permissions.wait({ permission: 'notifications', timeoutMs: 1_000 });
    session.ask('midi');
    session.ask('notifications');
    expect((await waiting).data.request).toMatchObject({ id: 'p3', permission: 'notifications' });
    await expect(permissions.wait({ timeoutMs: 0 })).resolves.toMatchObject({
      data: { request: { id: 'p2' } },
    });
    await expect(permissions.wait({ timeoutMs: 0 })).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('refuses rules when it started after the app was ready and so saw no session', () => {
    const app = new FakeApp();
    app.ready = true;
    const permissions = new Permissions({ app });
    permissions.start();
    expect(() => permissions.setPolicy({ permission: 'media', decision: 'deny' })).toThrow(
      /after the app was ready/,
    );
  });
});
