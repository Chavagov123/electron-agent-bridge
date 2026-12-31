import {
  BridgeError,
  DOWNLOAD_POLICIES,
  MAX_CLIPBOARD_WRITE_CHARS,
  type DownloadPolicy,
  type MethodData,
} from '@electron-agent-bridge/core';
import { z } from 'zod';

import { renderLimitations, untrusted } from '../render/text.js';
import { useClipboard } from './app-clipboard.js';
import { listDownloads, waitDownload } from './app-downloads.js';
import { usePermissions } from './app-permissions.js';
import { definedOf } from './defined.js';
import { needProtocol } from './speaks.js';
import { defineTool } from './tool.js';
import type { SessionManager } from '../session/session-manager.js';

type WindowInfo = MethodData<'app.info'>['windows'][number];

export const appTool = defineTool({
  name: 'app',
  title: 'Main process',
  annotations: { readOnlyHint: false, destructiveHint: true, openWorldHint: false },
  requiresFeature: 'mainControl',
  description:
    'The app’s main process. action=info: versions and windows; window: run windowAction on a window ' +
    '(id from info, or its `target` page; close is final); menu: click an item by id or label ' +
    'path, or list items (context=true: the open right-click menu; open it with act, button "right"); ' +
    'downloads: list them, `policy` sets the next ones’ fate (save: to a bridge folder, no dialog); ' +
    'download: wait for the next to finish, `read` adds its text; clipboard: show it, or copy `text` ' +
    '(undone on reset); permissions: list requests, `permission` + `policy` allow/deny/app sets a rule. ' +
    'Page content: snapshot and act; other main code: eval.',
  inputSchema: {
    action: z.enum(['info', 'window', 'menu', 'downloads', 'download', 'clipboard', 'permissions']),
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
    context: z.boolean().optional().describe('action=menu: the open context menu, not the application menu.'),
    policy: z
      .enum([...DOWNLOAD_POLICIES, 'allow', 'deny'])
      .optional()
      .describe('downloads: app, save or cancel; permissions: app, allow or deny.'),
    permission: z
      .string()
      .max(64)
      .optional()
      .describe('action=permissions: e.g. media, geolocation, notifications; "*" = all others.'),
    downloadId: z.string().max(32).optional().describe('action=download: this one (e.g. d1).'),
    url: z.string().min(1).max(2_000).optional().describe('action=download: URL glob, e.g. "*report*".'),
    timeoutMs: z.number().int().min(0).max(60_000).optional().describe('action=download: default 10000.'),
    read: z.boolean().optional().describe('action=download: include the file as text (first 32 KB).'),
    text: z.string().max(MAX_CLIPBOARD_WRITE_CHARS).optional().describe('action=clipboard: copy this.'),
  },
  compactSchema: {
    action: z.enum(['info', 'window', 'menu', 'downloads', 'download', 'clipboard', 'permissions']),
    window: z.number().optional().describe('Window id from info.'),
    target: z.string().optional().describe('Or the page it shows.'),
    windowAction: z
      .enum(['focus', 'show', 'hide', 'minimize', 'maximize', 'restore', 'close', 'setBounds'])
      .optional(),
    bounds: z.looseObject({}).optional().describe('x, y, width, height.'),
    menuId: z.string().optional(),
    menuPath: z.array(z.string()).optional(),
    context: z.boolean().optional(),
    policy: z.enum([...DOWNLOAD_POLICIES, 'allow', 'deny']).optional(),
    permission: z.string().optional(),
    downloadId: z.string().optional(),
    url: z.string().optional(),
    timeoutMs: z.number().optional(),
    read: z.boolean().optional(),
    text: z.string().optional(),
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
        return listDownloads(client, downloadPolicy(input.policy));
      case 'download':
        return waitDownload(client, input);
      case 'clipboard':
        return useClipboard(client, input.text);
      case 'permissions':
        return usePermissions(client, input.permission, input.policy);
    }
  },
});

type Client = Awaited<ReturnType<SessionManager['current']>>;

/** action=menu: click a menu item by id or label path, or list the menu's items when none is given. */
async function clickMenuItem(
  client: Client,
  input: { menuId?: string | undefined; menuPath?: string[] | undefined; context?: boolean | undefined },
): Promise<string> {
  const menu = input.context === true ? 'context' : 'app';
  if (input.menuId === undefined && input.menuPath === undefined) {
    const { data } = await client.call('menu.read', { menu });
    if (!data.open) {
      return menu === 'context'
        ? 'No context menu is open. Right-click an element with act (button "right") first.'
        : 'The app has no application menu.';
    }
    const lines = data.items.filter((entry) => entry.visible).map(renderMenuEntry);
    const cut = data.truncated ? '\n(more items not shown)' : '';
    return `${menu === 'context' ? 'Context menu' : 'Application menu'}:\n${untrusted(lines.join('\n'))}${cut}`;
  }
  if (input.menuId !== undefined && input.menuPath !== undefined) {
    throw new BridgeError('INVALID_PARAMS', 'action=menu takes one of menuId or menuPath, not both');
  }
  // A 1.2 runtime drops the unknown `menu` field and would click the application-menu item instead.
  if (menu === 'context') needProtocol(client.session.protocolVersion, 1, 3, 'context menus');
  const result = await client.call('menu.click', {
    ...(input.menuId === undefined ? { path: input.menuPath ?? [] } : { id: input.menuId }),
    // Only when needed: a 1.2 runtime knows no `menu`.
    ...(menu === 'context' ? { menu } : {}),
  });
  return `Clicked menu item ${JSON.stringify(result.data.label)}.${renderLimitations(result.limitations)}`;
}

type MenuEntry = MethodData<'menu.read'>['items'][number];

/** One item, indented by depth: `  Open… (id file.open, Ctrl+O)`. */
function renderMenuEntry(entry: MenuEntry): string {
  const flags = [
    entry.id === undefined ? undefined : `id ${entry.id}`,
    entry.accelerator,
    entry.enabled ? undefined : 'disabled',
    entry.checked === true ? 'checked' : undefined,
    entry.type === 'submenu' ? 'submenu' : undefined,
  ].filter((flag) => flag !== undefined);
  const label = entry.path.at(-1) ?? '';
  return `${'  '.repeat(entry.path.length - 1)}${label}${flags.length === 0 ? '' : ` (${flags.join(', ')})`}`;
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

/** A download policy, refusing the permission decisions `policy` also takes. */
function downloadPolicy(policy: string | undefined): DownloadPolicy | undefined {
  if (policy === undefined || (DOWNLOAD_POLICIES as readonly string[]).includes(policy)) {
    return policy as DownloadPolicy | undefined;
  }
  throw new BridgeError('INVALID_PARAMS', `action=downloads takes policy app, save or cancel, not ${policy}`);
}
