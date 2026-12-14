import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import type { App, IpcMainEvent, Session } from 'electron';

import {
  STATE_HOOK_PRELOAD_SOURCE,
  STATE_HOOK_PRELOAD_VERSION,
} from '../generated/state-hook-preload-source.js';
import { safely, type IpcTarget } from '../ipc/ipc-main-wrapper.js';
import { STATE_HOOK_CHANNEL } from '../ipc/ipc-recorder.js';

const PRELOAD_ID = 'electron-agent-bridge-state';

export interface StateHookPreloadDeps {
  readonly app: App;
  readonly ipcMain: Pick<IpcTarget, 'on' | 'removeListener'>;
  readonly defaultSession: () => Session;
  /** The private endpoint directory, where the preload file is written. */
  readonly directory: string;
  /** The configured hook, as `stateHookSource(...)` builds it for the CDP route. */
  readonly source: string;
}

/**
 * Puts the state hook into every top-level app page before its scripts run, through a session frame
 * preload (the same route as the IPC preload, ADR-0003). The CDP route stays for iframes, attach mode
 * and pages that loaded before the bridge.
 */
export class StateHookPreload {
  readonly #deps: StateHookPreloadDeps;
  readonly #undo: (() => void)[] = [];

  constructor(deps: StateHookPreloadDeps) {
    this.#deps = deps;
  }

  start(): void {
    const { app, ipcMain, source } = this.#deps;
    const answer = (event: IpcMainEvent): void => {
      try {
        // App pages only: a <webview> shows foreign content (docs/security.md, T23); main frames only.
        const appPage = event.sender.getType() !== 'webview';
        const topLevel = (event.senderFrame?.parent ?? null) === null;
        event.returnValue = appPage && topLevel ? source : null;
      } catch {
        event.returnValue = null;
      }
    };
    ipcMain.on(STATE_HOOK_CHANNEL, answer as never);
    this.#undo.push(() => ipcMain.removeListener(STATE_HOOK_CHANNEL, answer as never));

    const filePath = writePreload(this.#deps.directory);
    const register = (session: Session): void => {
      safely(() => {
        const id = session.registerPreloadScript({ type: 'frame', id: PRELOAD_ID, filePath });
        this.#undo.push(() => {
          session.unregisterPreloadScript(id);
        });
      });
    };
    const onSession = (session: Session): void => {
      register(session);
    };
    app.on('session-created', onSession);
    this.#undo.push(() => app.off('session-created', onSession));
    // Before the app's own whenReady handlers (the bridge is installed first), so before any window.
    void app.whenReady().then(() => {
      register(this.#deps.defaultSession());
    });
  }

  stop(): void {
    for (const undo of this.#undo.splice(0).reverse()) safely(undo);
  }
}

/** Written atomically unless already there with this content (same rule as the IPC preload). */
function writePreload(directory: string): string {
  const filePath = join(directory, `state-hook-${STATE_HOOK_PRELOAD_VERSION}.cjs`);
  if (existsSync(filePath) && readFileSync(filePath, 'utf8') === STATE_HOOK_PRELOAD_SOURCE) return filePath;
  const temporary = `${filePath}.${process.pid}.tmp`;
  writeFileSync(temporary, STATE_HOOK_PRELOAD_SOURCE, { mode: 0o600 });
  renameSync(temporary, filePath);
  return filePath;
}

/** Start the state-hook preload for this app (see {@link StateHookPreload}). */
export function startStateHookPreload(
  host: Pick<StateHookPreloadDeps, 'app' | 'ipcMain' | 'defaultSession'>,
  directory: string,
  source: string,
): StateHookPreload {
  const preload = new StateHookPreload({
    app: host.app,
    ipcMain: host.ipcMain,
    defaultSession: host.defaultSession,
    directory,
    source,
  });
  preload.start();
  return preload;
}
