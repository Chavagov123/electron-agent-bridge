import {
  BridgeError,
  DOWNLOAD_POLICIES,
  type Download,
  type DownloadPolicy,
  type MethodData,
} from '@electron-agent-bridge/core';
import { z } from 'zod';

import { renderLimitations, untrusted } from '../render/text.js';
import { definedOf } from './defined.js';
import { defineTool } from './tool.js';
import type { SessionManager } from '../session/session-manager.js';

type WindowInfo = MethodData<'app.info'>['windows'][number];

export const appTool = defineTool({
  name: 'app',
  title: 'Main process',
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  requiresFeature: 'mainControl',
  description:
    'The app’s main process. action=info (read-only) returns versions, platform and windows; action=window ' +
    'runs a windowAction on a window, by its id from info or the `target` page it shows (close cannot be ' +
    'undone); action=menu clicks an application-menu item by id or label path and runs whatever it does; ' +
    'action=downloads lists downloads; `policy` sets what happens to the next ones (save: into a bridge ' +
    'folder, no dialog); action=download waits for the next to finish, `read` adds its text. For page ' +
    'content use snapshot and act; for anything else in main, eval.',
  inputSchema: {
    action: z.enum(['info', 'window', 'menu', 'downloads', 'download']),
    window: z.number().int().optional().describe('Window id (from info) for action=window.'),
    target: z
      .string()
      .max(256)
      .optional()
      .describe('Instead of `window`: the page (id or name from targets) whose window to control.'),
    windowAction: z
      .enum(['focus', 'show', 'hide', 'minimize', 'maximize', 'restore', 'close', 'setBounds'])
      .optional(),
    bounds: z
      .object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() })
      .partial()
      .optional(),
    menuId: z.string().max(256).optional(),
    menuPath: z.array(z.string().max(256)).min(1).max(10).optional().describe('e.g. ["File", "Open…"]'),
    policy: z
      .enum(DOWNLOAD_POLICIES)
      .optional()
      .describe('action=downloads: what happens to the next downloads.'),
    downloadId: z.string().max(32).optional().describe('action=download: this one (e.g. d1).'),
    url: z.string().min(1).max(2_000).optional().describe('action=download: URL glob, e.g. "*report*".'),
    timeoutMs: z.number().int().min(0).max(60_000).optional().describe('action=download: default 10000.'),
    read: z.boolean().optional().describe('action=download: include the file as text (first 32 KB).'),
  },
  compactSchema: {
    action: z.enum(['info', 'window', 'menu', 'downloads', 'download']),
    window: z.number().optional().describe('Window id from info.'),
    target: z.string().optional().describe('Or the page it shows.'),
    windowAction: z
      .enum(['focus', 'show', 'hide', 'minimize', 'maximize', 'restore', 'close', 'setBounds'])
      .optional(),
    bounds: z.looseObject({}).optional().describe('x, y, width, height.'),
    menuId: z.string().optional(),
    menuPath: z.array(z.string()).optional().describe('e.g. ["File", "Open…"]'),
    policy: z.enum(DOWNLOAD_POLICIES).optional(),
    downloadId: z.string().optional(),
    url: z.string().optional(),
    timeoutMs: z.number().optional(),
    read: z.boolean().optional(),
  },
  async handle(input, { sessions }) {
    const client = await sessions.current();
    switch (input.action) {
      case 'info': {
        const result = await client.call('app.info', {});
        const info = result.data;
        const head =
          `${info.name} ${info.version} (pid ${info.pid}, ${info.isPackaged ? 'packaged' : 'development'})\n` +
          `Electron ${info.electron}, Chrome ${info.chrome}, Node ${info.node}, ${info.platform}-${info.arch}`;
        const windows =
          info.windows.length === 0 ? 'No windows.' : untrusted(info.windows.map(renderWindow).join('\n'));
        return `${head}\n${windows}${renderLimitations(result.limitations)}`;
      }
      case 'window': {
        if (
          (input.window === undefined) === (input.target === undefined) ||
          input.windowAction === undefined
        ) {
          throw new BridgeError(
            'INVALID_PARAMS',
            'action=window needs `windowAction` and one of `window` or `target`',
            {
              hint: 'Get window ids from action=info, or page names from targets.',
            },
          );
        }
        const window = input.window ?? (await windowOf(client, input.target ?? ''));
        const result = await client.call('window.control', {
          window,
          action: input.windowAction,
          ...definedOf({ bounds: input.bounds }),
        });
        const after = result.data.window;
        const state = after === undefined ? 'closed' : untrusted(renderWindow(after));
        return `Window ${window}: ${input.windowAction} done.\n${state}${renderLimitations(result.limitations)}`;
      }
      case 'menu':
        return clickMenuItem(client, input);
      case 'downloads':
        return listDownloads(client, input.policy);
      case 'download':
        return waitDownload(client, input);
    }
  },
});

type Client = Awaited<ReturnType<SessionManager['current']>>;

/** action=menu: click an application-menu item by id or label path. */
async function clickMenuItem(
  client: Client,
  input: { menuId?: string | undefined; menuPath?: string[] | undefined },
): Promise<string> {
  if ((input.menuId === undefined) === (input.menuPath === undefined)) {
    throw new BridgeError('INVALID_PARAMS', 'action=menu needs exactly one of menuId or menuPath');
  }
  const result = await client.call(
    'menu.click',
    input.menuId === undefined ? { path: input.menuPath ?? [] } : { id: input.menuId },
  );
  return `Clicked menu item ${JSON.stringify(result.data.label)}.${renderLimitations(result.limitations)}`;
}

/** action=downloads: set the policy when given, then list. */
async function listDownloads(client: Client, policy: DownloadPolicy | undefined): Promise<string> {
  if (policy !== undefined) await client.call('download.policy', { policy });
  const { data } = await client.call('download.list', {});
  const list =
    data.downloads.length === 0 ? 'No downloads.' : untrusted(data.downloads.map(renderDownload).join('\n'));
  return `Download policy: ${data.policy}.\n${list}`;
}

/** action=download: wait for one to finish, and with `read` show its text. */
async function waitDownload(
  client: Client,
  input: {
    downloadId?: string | undefined;
    url?: string | undefined;
    timeoutMs?: number | undefined;
    read?: boolean | undefined;
  },
): Promise<string> {
  const { data } = await client.call(
    'download.wait',
    definedOf({ id: input.downloadId, url: input.url, timeoutMs: input.timeoutMs }),
    // The call must outlive the wait: if it gave up first, the runtime would still claim the download.
    { timeoutMs: (input.timeoutMs ?? DEFAULT_DOWNLOAD_WAIT_MS) + RPC_MARGIN_MS },
  );
  const head = untrusted(renderDownload(data.download));
  if (input.read !== true) return head;
  if (!data.download.readable) {
    return `${head}\nNot readable: only completed downloads saved under policy save can be read.`;
  }
  const file = await client.call('download.read', { id: data.download.id, maxBytes: READ_BYTES });
  const cut = file.data.truncated ? ` (first ${READ_BYTES} of ${file.data.bytes} bytes)` : '';
  return `${head}\nContent${cut}:\n${untrusted(file.data.content)}`;
}

/** The id of the window showing a page, given the page's id or name as listed by targets. */
async function windowOf(
  client: Awaited<ReturnType<SessionManager['current']>>,
  target: string,
): Promise<number> {
  const [{ data: pages }, { data: info }] = await Promise.all([
    client.call('targets.list', {}),
    client.call('app.info', {}),
  ]);
  const page = pages.targets.find((candidate) => candidate.id === target || candidate.name === target);
  const window =
    page === undefined ? undefined : info.windows.find((candidate) => candidate.target === page.id);
  if (window === undefined) {
    throw new BridgeError('NOT_FOUND', `no window shows the page ${JSON.stringify(target)}`, {
      hint: 'List pages with targets (views and webviews have no window of their own), or windows with action=info.',
    });
  }
  return window.id;
}

/** `download.wait`'s own default, and how much longer the call waits for its answer. */
const DEFAULT_DOWNLOAD_WAIT_MS = 10_000;
const RPC_MARGIN_MS = 5_000;

/** Bytes of a download `read` shows. */
const READ_BYTES = 32 * 1024;

function renderDownload(download: Download): string {
  const size =
    download.totalBytes > 0 && download.receivedBytes !== download.totalBytes
      ? `${download.receivedBytes} of ${download.totalBytes} B`
      : `${download.receivedBytes} B`;
  const page = download.target === undefined ? '' : ` from ${download.target}`;
  const flags = [download.policy === 'save' ? 'saved by the bridge' : `policy ${download.policy}`];
  if (download.readable) flags.push('readable');
  return (
    `${download.id} ${download.state} ${JSON.stringify(download.filename)} ${download.mimeType || '?'} ${size}` +
    `${page} ${download.url} (${flags.join(', ')})`
  );
}

function renderWindow(window: WindowInfo): string {
  const flags = [
    window.focused ? 'focused' : undefined,
    window.visible ? undefined : 'hidden',
    window.minimized ? 'minimized' : undefined,
  ].filter((flag) => flag !== undefined);
  const { x, y, width, height } = window.bounds;
  const page = window.target === undefined ? '' : ` target=${window.target}`;
  return (
    `window ${window.id}${page} ${JSON.stringify(window.title)} ${width}×${height} at ${x},${y}` +
    (flags.length === 0 ? '' : ` (${flags.join(', ')})`)
  );
}
