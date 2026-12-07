import { spawn } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { electronBinary } from '../harness/electron-versions.js';
import { launchFixture } from '../harness/launch-fixture.js';
import { isAlive, killProcessTree } from '../harness/process-tree.js';
import { waitFor } from '../harness/wait.js';
import { CdpPage, listTargets } from './cdp.js';
import type { Probe, Task } from './types.js';

export const ELECTRON = process.env['EAB_BENCH_ELECTRON'] ?? '45';

const requireFromHere = createRequire(import.meta.url);
const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Real apps prepared by `node e2e/oss/prepare.mjs` (packaged app.asar run by the e2e Electron). */
const OSS_APPS: Readonly<Record<string, string>> = {
  zettlr: join(
    repo,
    '.oss',
    'zettlr',
    'out',
    `Zettlr-${process.platform}-${process.arch}`,
    'resources',
    'app.asar',
  ),
};

/** Whether a task needs a prepared real app that is missing on this machine. */
export function missingApp(task: Task): boolean {
  const app = OSS_APPS[task.app];
  return app !== undefined && !existsSync(app);
}

/** What Electron is given to start the task's app: a fixture directory or a real app's app.asar. */
export function appPath(task: Task): string {
  return OSS_APPS[task.app] ?? dirname(requireFromHere.resolve(`@eab-fixtures/${task.app}/package.json`));
}

/** Arguments every launch gets: its own profile (never the app's real one) and a debugging port. */
export function isolationArgs(userDataDir: string): string[] {
  return [`--user-data-dir=${userDataDir}`, '--remote-debugging-port=0'];
}

export interface LaunchedApp {
  readonly pid: number;
  /** The app's remote debugging port (for the probe and the CDP driver). */
  readonly port: number;
  dispose(): Promise<void>;
}

/** The debugging port Chromium writes into the profile, once the app has started. */
export async function debuggingPort(userDataDir: string): Promise<number> {
  const portFile = join(userDataDir, 'DevToolsActivePort');
  await waitFor(() => existsSync(portFile), { what: 'DevToolsActivePort', timeoutMs: 60_000 });
  return Number(readFileSync(portFile, 'utf8').split('\n')[0]);
}

/** Wait until the app's main page shows the task's ready text (real apps take a while to start). */
export async function whenReady(task: Task, port: number): Promise<void> {
  if (task.readyText === undefined) return;
  const deadline = Date.now() + 60_000;
  for (;;) {
    try {
      const page = await CdpPage.connect(await pageUrl(port, task.app));
      try {
        const { value } = await page.evaluate(`document.body?.innerText ?? ''`);
        if (typeof value === 'string' && value.includes(task.readyText)) return;
      } finally {
        page.close();
      }
    } catch {
      // The page is not there yet.
    }
    if (Date.now() > deadline) throw new Error(`${task.app} never showed "${task.readyText}"`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

/**
 * Launch the task's app with its own profile and a debugging port. `env` turns the bridge on in
 * fixtures (the bridge driver passes it); without it the bridge stays off. Real apps start unmodified.
 */
export async function launchApp(
  task: Task,
  userDataDir: string,
  env: Readonly<Record<string, string>> = {},
): Promise<LaunchedApp> {
  if (OSS_APPS[task.app] !== undefined) {
    const child = spawn(electronBinary(ELECTRON), [...isolationArgs(userDataDir), appPath(task)], {
      env: { ...process.env, ...env, ELECTRON_ENABLE_LOGGING: '0' },
      stdio: 'ignore',
      detached: process.platform !== 'win32',
    });
    const pid = child.pid;
    if (pid === undefined) throw new Error(`failed to start ${task.app}`);
    const dispose = async (): Promise<void> => {
      killProcessTree(pid);
      await waitFor(() => !isAlive(pid), { what: `${task.app} exit`, timeoutMs: 10_000 });
    };
    try {
      const port = await debuggingPort(userDataDir);
      await whenReady(task, port);
      return { pid, port, dispose };
    } catch (error) {
      await dispose();
      throw error;
    }
  }
  const app = await launchFixture({
    fixture: task.app as Parameters<typeof launchFixture>[0]['fixture'],
    electron: ELECTRON,
    env,
    args: isolationArgs(userDataDir),
  });
  return { pid: app.pid, port: await debuggingPort(userDataDir), dispose: app.dispose };
}

/** Pick the page for `title`, else the page titled like the app, else the first page. */
export async function pageUrl(port: number, app: string, title?: string): Promise<string> {
  const { targets } = await listTargets(port);
  const wanted = title ?? app;
  const target =
    targets.find((candidate) => candidate.title.toLowerCase() === wanted.toLowerCase()) ??
    (title ? undefined : targets[0]);
  if (!target) throw new Error(`no page titled "${wanted}"`);
  return target.webSocketDebuggerUrl;
}

/** Reads state over a separate CDP connection, so checking never goes through the driver under test. */
export function cdpProbe(port: number, app: string, userDataDir: string): Probe {
  return {
    userDataDir,
    async evaluate<T>(expression: string, title?: string): Promise<T> {
      const page = await CdpPage.connect(await pageUrl(port, app, title));
      try {
        return (await page.evaluate(expression)).value as T;
      } finally {
        page.close();
      }
    },
  };
}
