import { z } from 'zod';

import type { MethodDef } from '../method-def.js';

const Bounds = z.object({ x: z.number(), y: z.number(), width: z.number(), height: z.number() });

const WindowInfo = z.object({
  id: z.number().int(),
  /** Target id of the window's page, when it has one. */
  target: z.string().optional(),
  title: z.string(),
  visible: z.boolean(),
  focused: z.boolean(),
  minimized: z.boolean(),
  bounds: Bounds,
});

/** Which menu: the application menu, or the context menu the app has open (1.3). */
const MenuKind = z.enum(['app', 'context']);

/** Most entries `menu.read` lists. */
export const MAX_MENU_ENTRIES = 500;

const MenuEntry = z.object({
  /** Labels from the top of the menu down to this item. */
  path: z.array(z.string()),
  id: z.string().optional(),
  type: z.string(),
  enabled: z.boolean(),
  visible: z.boolean(),
  checked: z.boolean().optional(),
  accelerator: z.string().optional(),
});

/** Main-process control (FR9). */
export const mainMethods = {
  'app.info': {
    params: z.object({}),
    data: z.object({
      name: z.string(),
      version: z.string(),
      electron: z.string(),
      chrome: z.string(),
      node: z.string(),
      platform: z.string(),
      arch: z.string(),
      isPackaged: z.boolean(),
      pid: z.number().int(),
      windows: z.array(WindowInfo),
    }),
    capability: 'observe',
  },
  'window.control': {
    params: z.object({
      window: z.number().int(),
      action: z.enum(['focus', 'show', 'hide', 'minimize', 'maximize', 'restore', 'close', 'setBounds']),
      bounds: Bounds.partial().optional(),
    }),
    data: z.object({ window: WindowInfo.optional() }),
    capability: 'interact',
  },
  /**
   * Click a menu item by id or by label path (`['File', 'Open…']`): in the application menu, or with
   * `menu: 'context'` in the context menu the app has open (which then closes).
   */
  'menu.click': {
    params: z
      .strictObject({
        id: z.string().max(256).optional(),
        path: z.array(z.string().max(256)).min(1).max(10).optional(),
        menu: MenuKind.optional(),
      })
      .refine((params) => (params.id === undefined) !== (params.path === undefined), {
        error: 'pass exactly one of id or path',
      }),
    data: z.object({ label: z.string() }),
    capability: 'interact',
  },
  /** The items of the application menu, or of the context menu the app has open (1.3). */
  'menu.read': {
    params: z.strictObject({ menu: MenuKind.optional() }),
    data: z.object({
      menu: MenuKind,
      /** For `context`: whether one is open (`items` is then empty when not). */
      open: z.boolean(),
      items: z.array(MenuEntry),
      truncated: z.boolean(),
    }),
    capability: 'observe',
  },
  /** Queue answers for native dialogs so flows do not block on them; restored on reset/disconnect. */
  'dialog.stub': {
    params: z.object({
      method: z.enum(['showOpenDialog', 'showSaveDialog', 'showMessageBox']),
      response: z.record(z.string(), z.unknown()),
      times: z.number().int().min(1).max(100).optional(),
    }),
    data: z.object({ queued: z.number().int() }),
    capability: 'eval',
  },
  /** Evaluate JavaScript in the main process. Only when the app grants `eval`. */
  'main.eval': {
    params: z.object({
      expression: z.string().min(1).max(10_000),
      timeoutMs: z.number().int().min(0).max(60_000).optional(),
    }),
    data: z.object({ type: z.string(), value: z.unknown(), truncated: z.boolean() }),
    capability: 'eval',
  },
} as const satisfies Record<string, MethodDef>;
