/**
 * @electron-agent-bridge/electron: In-app runtime for the Electron main process, preload and renderer. Off unless explicitly enabled.
 * @packageDocumentation
 */
import * as electron from 'electron';
import {
  BrowserWindow,
  Menu,
  MessageChannelMain,
  app,
  clipboard,
  dialog,
  ipcMain,
  net,
  session,
  utilityProcess,
  webContents,
} from 'electron';

import { SECRET_ENV_KEYS, readConfig, type BridgeOptions, type RuntimeConfig } from './runtime/config.js';
import { startRuntime, type Runtime } from './runtime/composition-root.js';
import { evaluateGate } from './runtime/gate.js';
import { claimRuntime, existingRuntime, releaseRuntime } from './runtime/singleton.js';
import type { UtilityProcessLike } from './ipc/utility-capture.js';
import type { ClipboardItemClass } from './main-control/clipboard-ports.js';
import type { MenuLike } from './main-control/menu.js';
import type { NetLike } from './network/main-network.js';
import { pageLayout } from './targets/page-layout.js';
import { setTargetName } from './targets/target-names.js';

export {
  DEFAULT_LOGGER_METHODS,
  addLogSource,
  loggerSource,
  type CustomLogEntry,
  type LogSink,
  type LogSource,
} from './logs/log-sources.js';
export type { BridgeOptions } from './runtime/config.js';
export type { Runtime } from './runtime/composition-root.js';

/**
 * Give a page a stable name agents can use instead of its id (e.g. `nameTarget(win.webContents, 'settings')`).
 * Works before or after the bridge starts, and is a harmless no-op while it is off.
 */
export function nameTarget(contents: Electron.WebContents, name: string): void {
  setTargetName(contents, name);
}

/** Outcome of {@link enableAgentBridge}. */
export interface BridgeStatus {
  readonly enabled: boolean;
  /** Why the bridge is off, when it is. */
  readonly reason?: string;
  /** Resolves with the running bridge, or `undefined` when it is off or failed to start (never rejects). */
  readonly ready: Promise<Runtime | undefined>;
}

/**
 * Turn the bridge on for this app — only if `EAB_ENABLE=1` and the app is unpackaged (or opted in).
 * Call it, or `import '@electron-agent-bridge/electron/register'`, before the app registers IPC handlers or creates windows.
 * Safe to call more than once and from several bundle copies: the first call wins.
 */
export function enableAgentBridge(options: BridgeOptions = {}): BridgeStatus {
  if (process.type !== 'browser') return off('not the Electron main process');
  const decision = evaluateGate({
    env: process.env,
    isPackaged: app.isPackaged,
    allowPackaged: options.allowPackaged ?? false,
  });
  if (!decision.enabled) return off(decision.reason);
  // Every copy of this package stores a BridgeStatus in the slot.
  const existing = existingRuntime() as BridgeStatus | undefined;
  if (existing) {
    if (Object.keys(options).length > 0) warnIgnoredOptions();
    return existing;
  }

  const status: BridgeStatus = { enabled: true, ready: start(options) };
  claimRuntime(status);
  status.ready
    .then((runtime) => {
      if (!runtime) releaseRuntime(status);
    })
    .catch(() => undefined);
  return status;
}

/**
 * Close the runtime when the app quits. Usually that needs no waiting (the older clipboard API puts the
 * user's clipboard back at once). With the newer, asynchronous clipboard API still holding the bridge's
 * write, the quit is held until it is put back (at most 2 s), then started again. The check runs after
 * the app's own will-quit listeners (it is added at before-quit), and an app that held the quit itself
 * is left to finish it: the bridge then closes on the app's next quit. Electron can ignore a quit asked
 * for right after a held one (seen on macOS, and on Windows with Electron 35): the bridge asks again until
 * the quit starts (before-quit), never forcing an exit, and stops once it has, so an app that cancels its
 * own quit is not asked over and over.
 */
/** How often, and how many more times, a quit Electron ignored is asked for again. */
const REQUIT_MS = 250;
const REQUIT_TRIES = 8;

function closeOnQuit(runtime: Runtime): void {
  let closing: Promise<void> | undefined;
  const close = (): Promise<void> => (closing ??= runtime.close());
  let armed = false;
  let quits = 0;
  const quitAgain = (tries: number): void => {
    const before = quits;
    app.quit();
    if (tries > 0) {
      setTimeout(() => {
        if (quits === before) quitAgain(tries - 1);
      }, REQUIT_MS);
    }
  };
  const onWillQuit = (event: { preventDefault(): void; readonly defaultPrevented: boolean }): void => {
    armed = false;
    if (event.defaultPrevented) return;
    if (!runtime.restoresOnQuit()) {
      void close();
      return;
    }
    event.preventDefault();
    void close().finally(() => {
      quitAgain(REQUIT_TRIES);
    });
  };
  app.on('before-quit', () => {
    quits += 1;
    if (armed) return;
    armed = true;
    app.once('will-quit', onWillQuit);
  });
  // A quit without before-quit (the system ending the session): close without waiting.
  app.on('will-quit', () => {
    if (!armed) void close();
  });
}

async function start(options: BridgeOptions): Promise<Runtime | undefined> {
  try {
    const runtime = await startRuntime(
      {
        app,
        allWebContents: () => webContents.getAllWebContents(),
        layoutOf: (contents) => {
          const window = BrowserWindow.fromWebContents(contents);
          return window ? pageLayout(window, contents.id) : undefined;
        },
        electronVersion: process.versions.electron,
        ipcMain,
        defaultSession: () => session.defaultSession,
        windows: BrowserWindow,
        // MenuItem.click is typed as a bare `Function`; it is called with Electron's own arguments.
        applicationMenu: () => Menu.getApplicationMenu() as unknown as MenuLike | null,
        menuPrototype: Menu.prototype,
        clipboard,
        // Electron 40+ only; read off the module so older versions (no such export) still load.
        clipboardItem: (electron as { ClipboardItem?: ClipboardItemClass }).ClipboardItem,
        dialog,
        electron,
        utilityProcess: utilityProcess as unknown as UtilityProcessLike,
        createMessageChannel: () => new MessageChannelMain(),
        net: net as unknown as NetLike,
      },
      configFromEnvironment(options),
    );
    closeOnQuit(runtime);
    return runtime;
  } catch (error) {
    // Never break the host: report and stay off.
    process.stderr.write(
      `[electron-agent-bridge] failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
    );
    return undefined;
  }
}

/**
 * Read the configuration, then remove secrets from `process.env` so child processes the app spawns
 * (which inherit its environment) never see the session token.
 */
function configFromEnvironment(options: BridgeOptions): RuntimeConfig {
  try {
    return readConfig(process.env, options);
  } finally {
    for (const key of SECRET_ENV_KEYS) Reflect.deleteProperty(process.env, key);
  }
}

/** The first call wins; never silently keep a wider capability ceiling than the app asked for. */
function warnIgnoredOptions(): void {
  process.stderr.write(
    '[electron-agent-bridge] enableAgentBridge(options) ignored: the bridge is already enabled ' +
      '(e.g. by @electron-agent-bridge/electron/register). Pass options in the first call and drop the register import.\n',
  );
}

function off(reason: string): BridgeStatus {
  return { enabled: false, reason, ready: Promise.resolve(undefined) };
}
