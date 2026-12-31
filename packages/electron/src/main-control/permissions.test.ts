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

  /** A page asks, as Chromium would; `answer` stays undefined until someone answers. */
  ask(permission: string, contents: { id: number } | null = { id: 3 }): { answer: boolean | undefined } {
    const result: { answer: boolean | undefined } = { answer: undefined };
    const callback = (granted: boolean): void => {
      result.answer = granted;
    };
    // Electron's default without a handler.
    if (this.request === null) callback(true);
    else {
      this.request(contents, permission, callback, {
        requestingUrl: 'file:///app/index.html?token=abc',
        mediaTypes: ['audio'],
      });
    }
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

function started(beforeBridge?: (session: FakeSession) => void): {
  app: FakeApp;
  session: FakeSession;
  permissions: Permissions;
} {
  const app = new FakeApp();
  // An app listener registered before the bridge started.
  if (beforeBridge) app.on('session-created', beforeBridge);
  const session = new FakeSession();
  let now = 1_000;
  const permissions = new Permissions({ app, defaultSession: () => session }, () => now++);
  permissions.start();
  app.emit('session-created', session);
  app.ready = true;
  return { app, session, permissions };
}

describe('Permissions', () => {
  it('changes nothing while idle: Electron keeps its default, and nothing is recorded', () => {
    const { session, permissions } = started();
    expect([session.request, session.check]).toEqual([null, null]);
    expect(session.ask('notifications').answer).toBe(true);
    expect(permissions.list().data).toEqual({ default: 'app', rules: {}, requests: [] });
  });

  it('answers with rules, requests and checks alike, and the default for the rest', async () => {
    const { session, permissions } = started();
    permissions.setPolicy({ permission: 'media', decision: 'deny' });
    expect(permissions.setPolicy({ permission: '*', decision: 'allow' }).data).toEqual({
      default: 'allow',
      rules: { media: 'deny' },
    });
    expect(session.ask('media').answer).toBe(false);
    expect(session.checks('media')).toBe(false);
    expect(session.ask('geolocation').answer).toBe(true);
    const [first] = permissions.list().data.requests;
    expect(first).toEqual({
      id: 'p1',
      permission: 'media',
      mediaTypes: ['audio'],
      url: expect.not.stringContaining('abc') as unknown,
      target: 'wc3',
      outcome: 'denied',
      by: 'bridge',
      at: 1_000,
    });
    expect((await permissions.wait({ permission: 'geolocation' })).data.request.outcome).toBe('allowed');

    // `app` removes a rule; with none left, Electron gets its default back.
    permissions.setPolicy({ permission: 'media', decision: 'app' });
    permissions.setPolicy({ permission: '*', decision: 'app' });
    expect([session.request, session.check]).toEqual([null, null]);
  });

  it('keeps `*` away from opening programs and devices, unless a rule names them', () => {
    const { session, permissions } = started();
    session.setPermissionRequestHandler((_contents, permission, callback) => {
      callback(permission !== 'openExternal');
    });
    permissions.setPolicy({ permission: '*', decision: 'allow' });
    expect(session.ask('openExternal').answer).toBe(false);
    expect(session.checks('hid')).toBe(true);
    permissions.setPolicy({ permission: 'openExternal', decision: 'allow' });
    expect(session.ask('openExternal').answer).toBe(true);
  });

  it('keeps the app’s handlers: they answer under `app`, and get their session back on stop', () => {
    const { session, permissions } = started();
    const pending: ((granted: boolean) => void)[] = [];
    session.setPermissionRequestHandler((_contents, permission, callback) => {
      if (permission === 'media') pending.push(callback);
      else callback(permission !== 'geolocation');
    });
    const appCheck: CheckHandler = (_contents, permission) => permission !== 'geolocation';
    session.setPermissionCheckHandler(appCheck);
    // Idle: the app's check handler as it is; its request handler wrapped to record requests.
    expect(session.check).toBe(appCheck);

    expect(session.ask('geolocation').answer).toBe(false);
    expect(session.checks('geolocation')).toBe(false);
    const media = session.ask('media');
    expect(permissions.list().data.requests.at(-1)).toMatchObject({ outcome: 'pending', by: 'app' });
    pending[0]?.(true);
    expect(media.answer).toBe(true);
    expect(permissions.list().data.requests.at(-1)?.outcome).toBe('allowed');

    permissions.setPolicy({ permission: 'geolocation', decision: 'allow' });
    expect(session.ask('geolocation').answer).toBe(true);
    expect(session.checks('geolocation')).toBe(true);

    permissions.stop();
    expect(session.check).toBe(appCheck);
    expect(session.ask('geolocation').answer).toBe(false);
    expect(Object.hasOwn(session, 'setPermissionRequestHandler')).toBe(false);
    expect(permissions.list().data).toEqual({ default: 'app', rules: {}, requests: [] });
  });

  it('sees handlers an app sets from its own session-created listener', () => {
    const { session } = started((created) => {
      created.setPermissionRequestHandler((_contents, permission, callback) => {
        callback(permission !== 'media');
      });
    });
    expect(session.ask('media').answer).toBe(false);
    expect(session.ask('midi').answer).toBe(true);
  });

  it('answers requests without a page, and forgets rules on restore', async () => {
    const { session, permissions } = started();
    permissions.setPolicy({ permission: 'midi', decision: 'deny' });
    expect(session.ask('midi', null).answer).toBe(false);
    expect(session.ask('notifications', null).answer).toBe(true);
    expect(permissions.list().data.requests.map((request) => request.target)).toEqual([undefined, undefined]);

    permissions.restore();
    expect(permissions.list().data).toEqual({ default: 'app', rules: {}, requests: [] });
    expect(session.request).toBeNull();

    permissions.setPolicy({ permission: 'midi', decision: 'deny' });
    const waiting = permissions.wait({ permission: 'notifications', timeoutMs: 1_000 });
    session.ask('midi');
    session.ask('notifications');
    expect((await waiting).data.request).toMatchObject({ permission: 'notifications' });
    await expect(permissions.wait({ timeoutMs: 0 })).resolves.toMatchObject({
      data: { request: { permission: 'midi' } },
    });
    await expect(permissions.wait({ timeoutMs: 0 })).rejects.toMatchObject({ code: 'TIMEOUT' });
  });

  it('refuses rules when it did not see the default session created', () => {
    const app = new FakeApp();
    app.ready = true;
    const defaultSession = new FakeSession();
    const permissions = new Permissions({ app, defaultSession: () => defaultSession });
    permissions.start();
    // A session the app creates later is hooked, but the default one was not.
    app.emit('session-created', new FakeSession());
    expect(() => permissions.setPolicy({ permission: 'media', decision: 'deny' })).toThrow(
      /after the app was ready/,
    );
  });
});
