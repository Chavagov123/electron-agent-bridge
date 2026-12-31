import { createRequire } from 'node:module';
import { resolve } from 'node:path';

import { BridgeError, ok } from '@electron-agent-bridge/core';
import type { App } from 'electron';

import type { MethodHandlers } from '../control/rpc-session.js';
import { Clipboard } from './clipboard.js';
import { clipboardPort, type ClipboardItemClass } from './clipboard-ports.js';
import { ContextMenus } from './context-menus.js';
import { DialogStubs } from './dialog-stubs.js';
import { Downloads, type DownloadSessionLike } from './downloads.js';
import { evaluateInMain } from './main-eval.js';
import { clickMenu, menuEntries, type MenuLike } from './menu.js';
import { Permissions, type PermissionSessionLike } from './permissions.js';
import { controlWindow, windowInfo, type WindowsLike } from './windows.js';

/** The Electron main-process objects main control works on. */
export interface MainControlHost {
  readonly app: App;
  readonly windows: WindowsLike;
  readonly applicationMenu: () => MenuLike | null;
  readonly dialog: object;
  /** The `electron` module, in scope for `main.eval`. */
  readonly electron: unknown;
  readonly electronVersion: string;
  /** The default session (valid once the app is ready); without it downloads are not handled. */
  readonly defaultSession?: () => DownloadSessionLike & PermissionSessionLike;
  /** `Menu.prototype`: its `popup` is wrapped to see context menus; without it they are not seen. */
  readonly menuPrototype?: object;
  /** Electron's `clipboard`; without it (or with an API the bridge does not know) clipboard methods answer `UNSUPPORTED`. */
  readonly clipboard?: unknown;
  /** Electron's `ClipboardItem` class (Electron 40 and later), to write with the newer clipboard API. */
  readonly clipboardItem?: ClipboardItemClass | undefined;
}

export interface MainControl {
  readonly handlers: Pick<
    MethodHandlers,
    | 'app.info'
    | 'window.control'
    | 'menu.click'
    | 'menu.read'
    | 'dialog.stub'
    | 'main.eval'
    | 'download.policy'
    | 'download.list'
    | 'download.wait'
    | 'download.read'
    | 'clipboard.read'
    | 'clipboard.write'
    | 'permission.policy'
    | 'permission.list'
    | 'permission.wait'
  >;
  /**
   * Undo what automation changed in the main process: dialog stubs, download policy and files, permission
   * rules, and the clipboard (when it still holds the bridge's write).
   */
  restore(): Promise<void>;
  /** `restore`, stop watching downloads and context menus, and give sessions the app's permission handlers. */
  stop(): Promise<void>;
  /** Whether quitting should wait for `stop`: the asynchronous clipboard API may still hold the bridge's write. */
  restoresOnQuit(): boolean;
}

/** Handlers of FR9: app info, windows, application menu, dialog stubs and main-process evaluation. */
export function createMainControl(host: MainControlHost): MainControl {
  const dialogs = new DialogStubs(host.dialog);
  const { defaultSession } = host;
  const downloads =
    defaultSession === undefined ? undefined : new Downloads({ app: host.app, defaultSession });
  downloads?.start();
  // With a real session (not in unit tests of other features): every session gets the bridge's handlers.
  const permissions =
    defaultSession === undefined ? undefined : new Permissions({ app: host.app, defaultSession });
  permissions?.start();
  const noPermissions = (): never => {
    throw new BridgeError('UNSUPPORTED', 'permissions are not watched in this runtime');
  };
  const contextMenus =
    host.menuPrototype === undefined ? undefined : new ContextMenus(host.menuPrototype, host.windows);
  contextMenus?.start();
  const noContextMenus = (): never => {
    throw new BridgeError('UNSUPPORTED', 'context menus are not watched in this runtime');
  };
  const port = clipboardPort(host.clipboard, host.clipboardItem);
  const clipboard = port === undefined ? undefined : new Clipboard(port);
  const noClipboard = (): never => {
    throw new BridgeError('UNSUPPORTED', 'the clipboard is not reachable in this runtime');
  };
  const noDownloads = (): never => {
    throw new BridgeError('UNSUPPORTED', 'downloads are not watched in this runtime');
  };
  // Resolved per call: early in a launch (injected before the app is set up) the app path is still empty.
  const appRequire = (id: string): unknown =>
    createRequire(resolve(host.app.getAppPath() || process.cwd(), 'package.json'))(id);
  return {
    handlers: {
      'app.info': () =>
        ok({
          name: host.app.getName(),
          version: host.app.getVersion(),
          electron: host.electronVersion,
          chrome: process.versions.chrome,
          node: process.versions.node,
          platform: process.platform,
          arch: process.arch,
          isPackaged: host.app.isPackaged,
          pid: process.pid,
          windows: host.windows
            .getAllWindows()
            .filter((window) => !window.isDestroyed())
            .map(windowInfo),
        }),
      'window.control': (input) => controlWindow(host.windows, input),
      'menu.click': (input) =>
        input.menu === 'context'
          ? (contextMenus ?? noContextMenus()).click(input)
          : clickMenu(host.applicationMenu(), host.windows, input),
      'menu.read': (input) => {
        if (input.menu === 'context') return (contextMenus ?? noContextMenus()).read();
        const menu = host.applicationMenu();
        return ok({
          menu: 'app' as const,
          open: menu !== null,
          ...(menu === null ? { items: [], truncated: false } : menuEntries(menu)),
        });
      },
      'dialog.stub': (input) => dialogs.stub(input),
      'main.eval': (input) => evaluateInMain({ require: appRequire, electron: host.electron }, input),
      'download.policy': (input) => (downloads ?? noDownloads()).setPolicy(input),
      'download.list': () => (downloads ?? noDownloads()).list(),
      'download.wait': (input) => (downloads ?? noDownloads()).wait(input),
      'download.read': (input) => (downloads ?? noDownloads()).read(input),
      'clipboard.read': (input) => (clipboard ?? noClipboard()).read(input),
      'clipboard.write': (input) => (clipboard ?? noClipboard()).write(input),
      'permission.policy': (input) => (permissions ?? noPermissions()).setPolicy(input),
      'permission.list': () => (permissions ?? noPermissions()).list(),
      'permission.wait': (input) => (permissions ?? noPermissions()).wait(input),
    },
    restore: async () => {
      dialogs.restore();
      downloads?.restore();
      permissions?.restore();
      await clipboard?.restore();
    },
    restoresOnQuit: () => clipboard?.holdsQuit === true,
    stop: async () => {
      dialogs.restore();
      downloads?.stop();
      permissions?.stop();
      contextMenus?.stop();
      await clipboard?.restore();
    },
  };
}
