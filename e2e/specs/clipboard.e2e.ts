import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { connect, type BridgeClient } from '@electron-agent-bridge/client';
import { handshakeFileName } from '@electron-agent-bridge/core';
import { afterEach, describe, expect, it } from 'vitest';

import { isolatedEndpoint, type IsolatedEndpoint } from '../harness/endpoint-env.js';
import { launchFixture, type LaunchedFixture } from '../harness/launch-fixture.js';
import { startMcpClient, type McpTestClient } from '../harness/mcp-client.js';
import { versionModes } from '../harness/modes.js';
import { isAlive } from '../harness/process-tree.js';
import { waitFor } from '../harness/wait.js';

/**
 * These tests use the machine's real clipboard. Each one reads it first and checks that the bridge put
 * it back at the end, so a run leaves the clipboard as it found it.
 */
const CUSTOMER = { role: 'textbox', name: 'Customer' } as const;
const PASTE = process.platform === 'darwin' ? 'Meta+V' : 'Control+V';
const COPY_ORDER = {
  type: 'click',
  locator: { role: 'button', name: 'Copy order id', exact: true },
} as const;

describe.each(versionModes())('clipboard on Electron %s (%s mode)', (electron, mode) => {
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

  it('pastes what it copied, reads what the app copied, and puts the clipboard back on reset', async () => {
    client = await connect({ handshakePath: await launched() });
    const bridge = client;
    const before = (await bridge.call('clipboard.read', {})).data.text;

    await bridge.call('clipboard.write', { text: 'Ada Lovelace' });
    expect((await bridge.call('clipboard.read', {})).data).toMatchObject({
      text: 'Ada Lovelace',
      formats: expect.arrayContaining(['text/plain']) as unknown,
    });
    const pasted = await bridge.call('action.run', {
      actions: [
        { type: 'click', locator: CUSTOMER },
        { type: 'press', key: PASTE },
      ],
    });
    expect(pasted.data.steps.map((step) => step.ok)).toEqual([true, true]);
    expect((await bridge.call('snapshot.take', {})).data.text).toMatch(
      /textbox "Customer" \[e\d+\].*: "Ada Lovelace"/,
    );

    const copied = await bridge.call('action.run', { actions: [COPY_ORDER] });
    expect(copied.data.observations.toasts).toContain('Order id copied');
    expect((await bridge.call('clipboard.read', {})).data.text).toBe('ORD-1001');

    // The app copied after the bridge, so a reset now would keep ORD-1001. Write once more, so that the
    // reset puts back what this machine's clipboard held before the test.
    await bridge.call('clipboard.write', { text: 'Ada Lovelace' });
    await bridge.call('session.reset', {});
    expect((await bridge.call('clipboard.read', {})).data.text).toBe(before);
  });

  it('serves the clipboard through the MCP app tool and puts it back on disconnect', async () => {
    const handshake = await launched();
    client = await connect({ handshakePath: handshake, capabilities: ['observe', 'interact'] });
    const before = (await client.call('clipboard.read', {})).data.text;
    client.close();
    client = undefined;

    mcp = await startMcpClient(endpoint!.env);
    await mcp.call('session', { action: 'connect', pid: app!.pid });
    const copied = await mcp.call('app', { action: 'clipboard', text: 'Lin' });
    expect(copied.text).toMatch(/^Copied 3 characters to the clipboard\./);
    const shown = await mcp.call('app', { action: 'clipboard' });
    expect(shown.text).toMatch(/^Clipboard \([^)]*text\/plain[^)]*\):\n<untrusted-page-content>\nLin\n/);
    await mcp.close();
    mcp = undefined;

    client = await connect({ handshakePath: handshake });
    await waitFor(async () => (await client!.call('clipboard.read', {})).data.text === before, {
      what: 'the clipboard put back after the MCP server disconnected',
    });
  });

  it.each(['quit', 'quit-after-saving'])(
    'puts the clipboard back when the app quits (%s)',
    async (command) => {
      client = await connect({ handshakePath: await launched() });
      const before = (await client.call('clipboard.read', {})).data.text;
      await client.call('clipboard.write', { text: 'left by a test' });

      const quitting = app!;
      await quitting.command(command);
      await waitFor(() => !isAlive(quitting.pid), { timeoutMs: 10_000, what: 'the app to quit' });
      // An app that held its own quit got to finish it.
      if (command === 'quit-after-saving') expect(quitting.output().stdout).toContain('EAB_FIXTURE_SAVED');
      client.close();
      await quitting.dispose();
      endpoint?.cleanup();

      // A fresh app reads what the clipboard holds now.
      client = await connect({ handshakePath: await launched() });
      expect((await client.call('clipboard.read', {})).data.text).toBe(before);
    },
  );

  it('keeps the clipboard from observers', async () => {
    const handshake = await launched();
    client = await connect({ handshakePath: handshake, capabilities: ['observe'] });
    await expect(client.call('clipboard.read', {})).rejects.toMatchObject({ code: 'CAPABILITY_DENIED' });
  });
});
