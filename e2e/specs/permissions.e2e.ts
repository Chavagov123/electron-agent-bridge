import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { connect, type BridgeClient } from '@electron-agent-bridge/client';
import { handshakeFileName } from '@electron-agent-bridge/core';
import { afterEach, describe, expect, it } from 'vitest';

import { isolatedEndpoint, type IsolatedEndpoint } from '../harness/endpoint-env.js';
import { launchFixture, type LaunchedFixture } from '../harness/launch-fixture.js';
import { startMcpClient, type McpTestClient } from '../harness/mcp-client.js';
import { versionModes } from '../harness/modes.js';
import { waitFor } from '../harness/wait.js';

/** app-basic's button asks for the notifications permission and shows the answer as a toast. */
const ASK = {
  type: 'click',
  locator: { role: 'button', name: 'Ask for notifications', exact: true },
} as const;

describe.each(versionModes())('permissions on Electron %s (%s mode)', (electron, mode) => {
  let endpoint: IsolatedEndpoint | undefined;
  let app: LaunchedFixture | undefined;
  let client: BridgeClient | undefined;
  let mcp: McpTestClient | undefined;

  afterEach(async () => {
    await mcp?.close();
    client?.close();
    await app?.dispose();
    endpoint?.cleanup();
    [mcp, client, app, endpoint] = [undefined, undefined, undefined, undefined];
  });

  async function launched(env: Record<string, string> = {}): Promise<string> {
    endpoint = isolatedEndpoint();
    app = await launchFixture({
      fixture: 'app-basic',
      electron,
      mode,
      env: { ...endpoint.env, EAB_ENABLE: '1', ...env },
    });
    const handshake = join(endpoint.directory, handshakeFileName(app.pid));
    await waitFor(() => existsSync(handshake), { what: 'handshake file' });
    return handshake;
  }

  /** Click the button and return the toast it shows. */
  async function ask(bridge: BridgeClient): Promise<string | undefined> {
    const acted = await bridge.call('action.run', { actions: [ASK] });
    expect(acted.data.steps[0]?.ok).toBe(true);
    return acted.data.observations.toasts.find((toast) => toast.startsWith('Notifications '));
  }

  it('records requests, answers them by rule, and goes back to Electron’s default on reset', async () => {
    client = await connect({ handshakePath: await launched() });
    const bridge = client;
    // No handler in the app: Electron grants.
    expect(await ask(bridge)).toBe('Notifications granted');
    expect(
      (await bridge.call('permission.wait', { permission: 'notifications' })).data.request,
    ).toMatchObject({
      id: 'p1',
      permission: 'notifications',
      outcome: 'allowed',
      by: 'app',
      target: expect.stringMatching(/^wc\d+$/) as unknown,
      url: expect.stringMatching(/^file:/) as unknown,
    });

    expect(
      (await bridge.call('permission.policy', { permission: 'notifications', decision: 'deny' })).data,
    ).toEqual({
      default: 'app',
      rules: { notifications: 'deny' },
    });
    expect(await ask(bridge)).toBe('Notifications denied');
    expect((await bridge.call('permission.wait', {})).data.request).toMatchObject({
      id: 'p2',
      outcome: 'denied',
      by: 'bridge',
    });

    await bridge.call('session.reset', {});
    expect((await bridge.call('permission.list', {})).data).toEqual({
      default: 'app',
      rules: {},
      requests: [],
    });
    expect(await ask(bridge)).toBe('Notifications granted');
  });

  it('keeps the app’s own handler: it answers under `app` and again after a rule is reset', async () => {
    client = await connect({ handshakePath: await launched({ FIXTURE_PERMISSION_HANDLER: '1' }) });
    const bridge = client;
    expect(await ask(bridge)).toBe('Notifications denied');
    expect((await bridge.call('permission.list', {})).data.requests.at(-1)).toMatchObject({
      outcome: 'denied',
      by: 'app',
    });

    await bridge.call('permission.policy', { permission: '*', decision: 'allow' });
    expect(await ask(bridge)).toBe('Notifications granted');

    await bridge.call('session.reset', {});
    expect(await ask(bridge)).toBe('Notifications denied');
  });

  it('serves permissions through the MCP app tool', async () => {
    await launched();
    mcp = await startMcpClient(endpoint!.env);
    await mcp.call('session', { action: 'connect', pid: app!.pid });
    const set = await mcp.call('app', { action: 'permissions', permission: 'notifications', policy: 'deny' });
    expect(set.text).toBe('Permissions: default app, notifications deny.\nNo permission requests.');
    const acted = await mcp.call('act', { actions: [ASK] });
    expect(acted.text).toContain('Notifications denied');
    const listed = await mcp.call('app', { action: 'permissions' });
    expect(listed.text).toMatch(/p1 notifications denied by bridge from wc\d+ file:/);
  });
});
