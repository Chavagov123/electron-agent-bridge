import { existsSync } from 'node:fs';
import { join } from 'node:path';

import { launch } from '@electron-agent-bridge/client';
import { handshakeFileName } from '@electron-agent-bridge/core';

import { isolatedEndpoint, type IsolatedEndpoint } from '../../harness/endpoint-env.js';
import { startMcpClient, type McpTestClient } from '../../harness/mcp-client.js';
import { waitFor } from '../../harness/wait.js';
import {
  cdpProbe,
  debuggingPort,
  isFixture,
  launchApp,
  launchPlan,
  whenReady,
  type LaunchedApp,
} from '../apps.js';
import type { Task } from '../types.js';
import { scriptFor, type Driver, type DriverSession, type Meter } from '../types.js';

/** The bridge through its MCP server (eab-mcp over stdio), as an agent host would use it. */
export const bridgeDriver: Driver = {
  name: 'bridge',
  async open(task, userDataDir) {
    const endpoint = isolatedEndpoint();
    const app = await started(task, userDataDir, endpoint);
    let mcp: McpTestClient | undefined;
    // A driver that fails to open after its app started must not leave the app running: it would hold
    // its files and single-instance lock against the next attempt.
    const end = async (): Promise<void> => {
      await mcp?.close().catch(() => undefined);
      await app.dispose();
      endpoint.cleanup();
    };
    let tools: Awaited<ReturnType<McpTestClient['client']['listTools']>>['tools'];
    try {
      mcp = await startMcpClient(endpoint.env);
      const connected = await mcp.call('session', { action: 'connect', pid: app.pid });
      if (connected.isError) throw new Error(connected.text);
      ({ tools } = await mcp.client.listTools());
    } catch (error) {
      await end();
      throw error;
    }
    const client = mcp;
    const session: DriverSession = {
      probe: cdpProbe(app.port, task.app, app.profile),
      agent: {
        tools: tools.map((listed) => {
          const input_schema: Record<string, unknown> = { ...listed.inputSchema };
          delete input_schema['$schema'];
          return { name: listed.name, description: listed.description ?? '', input_schema };
        }),
        async call(name, input) {
          const { text, isError } = await client.call(name, input);
          return isError ? `Error: ${text}` : text;
        },
      },
      run: (current, meter) => scriptFor(SCRIPTS, current.id, 'bridge')(tool(client, meter)),
      dispose: end,
    };
    return session;
  },
};

/**
 * Fixtures load the bridge themselves (Integrated mode, EAB_ENABLE=1). A real app stays unmodified:
 * the client's launch() injects the bridge (Launch mode), as `session launch` does for an agent.
 */
async function started(task: Task, userDataDir: string, endpoint: IsolatedEndpoint): Promise<LaunchedApp> {
  if (isFixture(task)) {
    const app = await launchApp(task, userDataDir, { ...endpoint.env, EAB_ENABLE: '1' });
    try {
      await waitFor(() => existsSync(join(endpoint.directory, handshakeFileName(app.pid))), {
        what: 'handshake file',
      });
    } catch (error) {
      await app.dispose();
      throw error;
    }
    return app;
  }
  const plan = launchPlan(task, userDataDir);
  const [profileFlag = '', ...rest] = plan.args;
  const launched = await launch({
    executable: plan.executable,
    args: [profileFlag, '--remote-debugging-port=0', ...rest],
    ...(plan.cwd === undefined ? {} : { cwd: plan.cwd }),
    env: { ...endpoint.env, ...plan.env, ELECTRON_ENABLE_LOGGING: '0' },
    // Observer: the MCP server's own session takes the controller slot.
    role: 'observer',
    timeoutMs: 90_000,
  });
  launched.client.close();
  try {
    const port = await debuggingPort(plan.profile);
    await whenReady(task, port);
    return { pid: launched.pid, port, profile: plan.profile, dispose: launched.close };
  } catch (error) {
    // An app left running keeps its files locked (and its single-instance lock) against the next launch.
    await launched.close();
    throw error;
  }
}

/** A bridge script: `call(tool, args)` returns the text the agent reads. */
export type BridgeScript = (call: Call) => Promise<string | undefined>;

export type Call = (name: string, args?: Record<string, unknown>) => Promise<string>;

/** Every tool call is metered: one call, and the text the agent reads back. */
function tool(mcp: McpTestClient, meter: Meter): Call {
  return async (name, args = {}) => {
    const { text, isError } = await mcp.call(name, args);
    meter.read(text);
    if (isError) throw new Error(`${name}: ${text}`);
    return text;
  };
}

const SCRIPTS: Record<string, BridgeScript> = {
  async form(call) {
    await call('snapshot');
    await call('act', {
      actions: [
        { type: 'fill', locator: { role: 'textbox', name: 'Customer' }, value: 'Ada' },
        { type: 'fill', locator: { role: 'spinbutton', name: 'Quantity' }, value: '3' },
        { type: 'select', locator: { role: 'combobox', name: 'Priority' }, values: ['high'] },
        { type: 'check', locator: { role: 'radio', name: 'Courier' } },
        { type: 'check', locator: { role: 'checkbox', name: 'Gift wrap' } },
        { type: 'click', locator: { role: 'button', name: 'Save order' } },
      ],
    });
    return undefined;
  },
  async lookup(call) {
    // The outline collapses long tables, so the agent looks, then asks for the row.
    await call('snapshot');
    const found = await call('find', { role: 'row', name: 'Item 437' });
    return /Item 437\D[^\n]*?(\d+\.\d\d)/.exec(found)?.[1];
  },
  async async(call) {
    await call('snapshot');
    await call('act', {
      actions: [
        { type: 'click', locator: { role: 'button', name: 'Add to cart' } },
        { type: 'click', locator: { role: 'button', name: 'Add to cart' } },
      ],
    });
    await call('wait_for', { condition: { kind: 'text', text: '2' } });
    return undefined;
  },
  async console(call) {
    await call('snapshot');
    // act reports console errors the click caused; read logs only if it did not.
    const acted = await call('act', {
      actions: [{ type: 'click', locator: { role: 'button', name: 'Break things' } }],
    });
    const text = acted.includes('fixture failure')
      ? acted
      : await call('logs', { minLevel: 'error', newOnly: true });
    return /fixture failure/.exec(text)?.[0];
  },
  async window(call) {
    // The agent reads which page is the Settings window, then uses its name or id as `target`.
    const listed = await call('targets');
    const line = listed.split('\n').find((entry) => entry.includes('Settings'));
    const target = line && /^\s*(?:- )?(\S+)/.exec(line)?.[1];
    if (!target) throw new Error('no Settings page in targets');
    await call('snapshot', { target });
    await call('act', {
      target,
      actions: [{ type: 'check', locator: { role: 'checkbox', name: 'Dark mode' } }],
    });
    return undefined;
  },
  async zettlr(call) {
    await call('snapshot');
    const step = (name: string) => ({ type: 'click', locator: { role: 'button', name, exact: true } });
    await call('act', { actions: [step('Start setup'), step('Next'), step('Next')] });
    // The switch's checkbox is display:none, so it is in no accessibility tree: the agent sees the
    // label "Activate dark mode" in the outline and clicks it.
    await call('snapshot');
    await call('act', { actions: [{ type: 'click', locator: { text: 'Activate dark mode', exact: true } }] });
    return undefined;
  },
};
