import { BridgeError, type MethodData } from '@electron-agent-bridge/core';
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
    'focuses, shows, hides, minimizes, maximizes, restores, moves or closes a window, by its id from info or ' +
    'the `target` page it shows (close cannot be undone); ' +
    'action=menu clicks an application-menu item by id or label path and runs whatever it does. For page ' +
    'content use snapshot and act; for anything else in main, eval. Returns the info, or a one-line ' +
    'confirmation.',
  inputSchema: {
    action: z.enum(['info', 'window', 'menu']),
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
  },
  compactSchema: {
    action: z.enum(['info', 'window', 'menu']),
    window: z.number().optional().describe('Window id from info.'),
    target: z.string().optional().describe('Or the page (from targets) whose window.'),
    windowAction: z
      .enum(['focus', 'show', 'hide', 'minimize', 'maximize', 'restore', 'close', 'setBounds'])
      .optional(),
    bounds: z.looseObject({}).optional().describe('x, y, width, height.'),
    menuId: z.string().optional(),
    menuPath: z.array(z.string()).optional().describe('e.g. ["File", "Open…"]'),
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
      case 'menu': {
        if ((input.menuId === undefined) === (input.menuPath === undefined)) {
          throw new BridgeError('INVALID_PARAMS', 'action=menu needs exactly one of menuId or menuPath');
        }
        const result = await client.call(
          'menu.click',
          input.menuId === undefined ? { path: input.menuPath ?? [] } : { id: input.menuId },
        );
        return `Clicked menu item ${JSON.stringify(result.data.label)}.${renderLimitations(result.limitations)}`;
      }
    }
  },
});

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
