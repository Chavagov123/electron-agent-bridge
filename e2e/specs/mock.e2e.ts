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

/** app-basic's "Load orders" fetches from https://orders.invalid, a host that never resolves. */
const ORDERS_URL = '*://orders.invalid/api/orders';
const LOAD = { type: 'click', locator: { role: 'button', name: 'Load orders', exact: true } } as const;

describe.each(versionModes())('network mocks on Electron %s (%s mode)', (electron, mode) => {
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

  async function launched(): Promise<string> {
    endpoint = isolatedEndpoint();
    app = await launchFixture({
      fixture: 'app-basic',
      electron,
      mode,
      env: { ...endpoint.env, EAB_ENABLE: '1' },
    });
    const handshake = join(endpoint.directory, handshakeFileName(app.pid));
    await waitFor(() => existsSync(handshake), { what: 'handshake file' });
    return handshake;
  }

  /** Click "Load orders" and wait for the message it shows. */
  async function load(bridge: BridgeClient, expected: string): Promise<void> {
    const acted = await bridge.call('action.run', { actions: [LOAD] });
    expect(acted.data.steps[0]?.ok).toBe(true);
    // 30 s: an uncached lookup of a host that does not exist can take over 10 s on Windows.
    await bridge.call('wait.for', { condition: { kind: 'text', text: expected }, timeoutMs: 30_000 });
  }

  it('answers page requests from rules, newest first, and marks them in the network log', async () => {
    client = await connect({ handshakePath: await launched() });
    const bridge = client;
    await bridge.call('network.query', {});
    await load(bridge, 'Load failed: offline');

    const added = await bridge.call('network.mock.add', {
      url: ORDERS_URL,
      method: 'GET',
      respond: { json: [{ id: 1 }, { id: 2 }] },
    });
    expect(added.data.rule).toMatchObject({ id: 'm1', method: 'GET', hits: 0 });
    await load(bridge, 'Loaded 2 order(s)');

    // Newer and used up after one request: then the older rule answers again.
    await bridge.call('network.mock.add', {
      url: ORDERS_URL,
      respond: { status: 503, body: 'down' },
      times: 1,
    });
    await load(bridge, 'Load failed: HTTP 503');
    await load(bridge, 'Loaded 2 order(s)');
    expect(
      (await bridge.call('network.mock.list', {})).data.rules.map((rule) => [rule.id, rule.hits]),
    ).toEqual([
      ['m2', 1],
      ['m1', 2],
    ]);

    const requests = await waitFor(
      async () => {
        const items = (await bridge.call('network.query', { url: '*orders.invalid*', limit: 100 })).data
          .items;
        return items.length >= 4 ? items : undefined;
      },
      { what: 'four recorded loads' },
    );
    expect(requests.map((record) => [record.failed ?? record.status, record.mocked])).toEqual([
      ['net::ERR_NAME_NOT_RESOLVED', undefined],
      [200, 'm1'],
      [503, 'm2'],
      [200, 'm1'],
    ]);

    await bridge.call('network.mock.add', { url: ORDERS_URL, fail: 'connectionRefused' });
    await load(bridge, 'Load failed: offline');
    expect((await bridge.call('network.mock.remove', { all: true })).data.removed).toBe(3);
    await load(bridge, 'Load failed: offline');
    expect((await bridge.call('network.mock.list', {})).data.rules).toEqual([]);
  });

  it('serves the mock tool through MCP and drops the rules when the agent disconnects', async () => {
    const handshake = await launched();
    mcp = await startMcpClient(endpoint!.env);
    await mcp.call('session', { action: 'connect', pid: app!.pid });
    await mcp.call('network', {});
    const added = await mcp.call('mock', { url: ORDERS_URL, respond: { json: [{ id: 7 }] } });
    expect(added.text).toBe(
      'Added m1: any *://orders.invalid/api/orders → 200 application/json (10 B), used 0',
    );
    const acted = await mcp.call('act', { actions: [LOAD] });
    expect(acted.isError).toBe(false);
    const loaded = await mcp.call('wait_for', { condition: { kind: 'text', text: 'Loaded 1 order(s)' } });
    expect(loaded.isError).toBe(false);
    const network = await waitFor(
      async () => {
        const listed = await mcp!.call('network', { url: '*orders.invalid*' });
        return listed.text.includes('mocked m1') ? listed : undefined;
      },
      { what: 'the mocked request in the network log' },
    );
    expect(network.text).toMatch(/GET https:\/\/orders\.invalid\/api\/orders → 200 \(Fetch, .*mocked m1\)/);
    expect((await mcp.call('mock', { action: 'list' })).text).toContain('m1: any');
    await mcp.call('session', { action: 'close' });

    client = await connect({ handshakePath: handshake });
    expect((await client.call('network.mock.list', {})).data.rules).toEqual([]);
    await load(client, 'Load failed: offline');
  });
});
