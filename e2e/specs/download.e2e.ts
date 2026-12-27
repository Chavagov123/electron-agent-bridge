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

/** app-basic's "Export CSV" downloads this as orders.csv, from a blob URL. */
const CSV = 'id,customer,total\n1,Ada,12.50\n2,Lin,7.25\n';
const EXPORT = { type: 'click', locator: { role: 'button', name: 'Export CSV', exact: true } } as const;

describe.each(versionModes())('downloads on Electron %s (%s mode)', (electron, mode) => {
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

  async function exportCsv(bridge: BridgeClient): Promise<void> {
    const acted = await bridge.call('action.run', { actions: [EXPORT] });
    expect(acted.data.steps[0]?.ok).toBe(true);
  }

  it('saves downloads without a dialog, reads them back, cancels them, and forgets them on reset', async () => {
    client = await connect({ handshakePath: await launched() });
    const bridge = client;
    expect((await bridge.call('download.list', {})).data).toEqual({ policy: 'app', downloads: [] });

    await bridge.call('download.policy', { policy: 'save' });
    await exportCsv(bridge);
    const { download } = (await bridge.call('download.wait', { timeoutMs: 15_000 })).data;
    expect(download).toMatchObject({
      id: 'd1',
      filename: 'orders.csv',
      state: 'completed',
      done: true,
      policy: 'save',
      readable: true,
      receivedBytes: CSV.length,
    });
    expect(download.url).toMatch(/^blob:/);
    expect(download.target).toMatch(/^wc\d+$/);
    expect((await bridge.call('download.read', { id: 'd1' })).data).toEqual({
      encoding: 'text',
      content: CSV,
      bytes: CSV.length,
      truncated: false,
    });

    await bridge.call('download.policy', { policy: 'cancel' });
    await exportCsv(bridge);
    const cancelled = (await bridge.call('download.wait', { timeoutMs: 15_000 })).data.download;
    expect(cancelled).toMatchObject({ id: 'd2', state: 'cancelled', readable: false });
    await expect(bridge.call('download.read', { id: 'd2' })).rejects.toMatchObject({ code: 'UNSUPPORTED' });

    await bridge.call('session.reset', {});
    expect((await bridge.call('download.list', {})).data).toEqual({ policy: 'app', downloads: [] });
  });

  it('serves downloads through the MCP app tool', async () => {
    await launched();
    mcp = await startMcpClient(endpoint!.env);
    await mcp.call('session', { action: 'connect', pid: app!.pid });
    const listed = await mcp.call('app', { action: 'downloads', policy: 'save' });
    expect(listed.text).toBe('Download policy: save.\nNo downloads.');
    expect((await mcp.call('act', { actions: [EXPORT] })).isError).toBe(false);
    const got = await mcp.call('app', { action: 'download', read: true, timeoutMs: 15_000 });
    expect(got.isError).toBe(false);
    expect(got.text).toMatch(/d1 completed "orders\.csv" text\/csv \d+ B from wc\d+ blob:/);
    expect(got.text).toContain(CSV);
  });
});
