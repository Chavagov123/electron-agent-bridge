import { spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  unlinkSync,
} from 'node:fs';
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

const here = dirname(fileURLToPath(import.meta.url));
const requireFromHere = createRequire(import.meta.url);
const repo = join(here, '..', '..');

/** How to start an app that is not a fixture. */
export interface AppSpec {
  /** Electron executable (the app's own, when its native modules are built for it). */
  readonly executable: string;
  /** Arguments after the profile flags, usually the app directory or app.asar. */
  readonly args: readonly string[];
  readonly cwd?: string;
  /**
   * Point every per-user path (appData, userData, documents, logs, LOCALAPPDATA) at the throwaway
   * directory, for apps that write outside their Electron profile.
   */
  readonly sandbox?: boolean;
  /**
   * Start every launch from a saved state (a logged-in profile, say). Apps that store absolute paths
   * need the same location each time, so `root` is a fixed sandbox directory, restored from `from`
   * before each launch (launches run one at a time). Paths in `shared` (large, read-only downloads) are
   * linked from the seed instead of copied.
   */
  readonly seed?: { readonly from: string; readonly root: string; readonly shared?: readonly string[] };
}

/** Remove a restored sandbox without following the links it holds into the seed. */
function clearSandbox(root: string, shared: readonly string[]): void {
  for (const path of shared) {
    const linked = join(root, path);
    try {
      if (lstatSync(linked).isSymbolicLink()) unlinkSync(linked);
    } catch {
      // Not there.
    }
  }
  rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
}

/** Put the seed's state at its fixed root: copy it, linking the shared paths. */
function restoreSeed(seed: NonNullable<AppSpec['seed']>): void {
  const shared = seed.shared ?? [];
  clearSandbox(seed.root, shared);
  const skipped = new Set(shared.map((path) => join(seed.from, path)));
  cpSync(seed.from, seed.root, { recursive: true, filter: (source) => !skipped.has(source) });
  for (const path of shared) {
    const target = join(seed.from, path);
    if (!existsSync(target)) continue;
    mkdirSync(dirname(join(seed.root, path)), { recursive: true });
    symlinkSync(target, join(seed.root, path), 'junction');
  }
}

const apps = new Map<string, AppSpec>([
  // Prepared by `node e2e/oss/prepare.mjs`; run as app.asar by the e2e Electron.
  [
    'zettlr',
    {
      executable: '',
      args: [
        join(
          repo,
          '.oss',
          'zettlr',
          'out',
          `Zettlr-${process.platform}-${process.arch}`,
          'resources',
          'app.asar',
        ),
      ],
    },
  ],
]);

/** Add apps from a task pack. */
export function registerApps(specs: Readonly<Record<string, AppSpec>>): void {
  for (const [name, spec] of Object.entries(specs)) apps.set(name, spec);
}

function specOf(task: Task): AppSpec | undefined {
  return apps.get(task.app);
}

/** Fixtures load the bridge themselves; every other app starts unmodified. */
export function isFixture(task: Task): boolean {
  return specOf(task) === undefined;
}

function executableOf(spec: AppSpec): string {
  return spec.executable === '' ? electronBinary(ELECTRON) : spec.executable;
}

/** Whether a task needs an app that is not on this machine (not prepared, or the path is wrong). */
export function missingApp(task: Task): boolean {
  const spec = specOf(task);
  if (!spec) return false;
  const target = spec.args.at(-1);
  return !existsSync(executableOf(spec)) || (target !== undefined && !existsSync(target));
}

/** Everything needed to start the task's app with its own profile, on any driver. */
export interface LaunchPlan {
  readonly executable: string;
  /** Profile flag and app arguments; drivers that want a debugging port add it. */
  readonly args: readonly string[];
  readonly cwd?: string;
  readonly env: Readonly<Record<string, string>>;
  /** The Chromium profile (where DevToolsActivePort appears). */
  readonly profile: string;
}

const SANDBOX_PRELOAD = join(here, 'sandbox.cjs').replace(/\\/g, '/');

/** How to start the task's app with `dir` as its throwaway profile (and sandbox, when it needs one). */
export function launchPlan(task: Task, dir: string): LaunchPlan {
  const spec = specOf(task);
  if (!spec) {
    const fixture = dirname(requireFromHere.resolve(`@eab-fixtures/${task.app}/package.json`));
    return {
      executable: electronBinary(ELECTRON),
      args: [`--user-data-dir=${dir}`, fixture],
      env: {},
      profile: dir,
    };
  }
  if (spec.seed) restoreSeed(spec.seed);
  const root = spec.seed?.root ?? dir;
  const profile = spec.sandbox ? join(root, 'Roaming', 'userData') : root;
  mkdirSync(profile, { recursive: true });
  // A port file left in a profile (a seed, a crashed run) would point at a dead port.
  rmSync(join(profile, 'DevToolsActivePort'), { force: true });
  const env: Record<string, string> = spec.sandbox
    ? {
        BENCH_SANDBOX_DIR: root,
        APPDATA: join(root, 'Roaming'),
        LOCALAPPDATA: join(root, 'Local'),
        NODE_OPTIONS: `--require "${SANDBOX_PRELOAD}"`,
      }
    : {};
  return {
    executable: executableOf(spec),
    args: [`--user-data-dir=${profile}`, ...spec.args],
    ...(spec.cwd === undefined ? {} : { cwd: spec.cwd }),
    env,
    profile,
  };
}

export interface LaunchedApp {
  readonly pid: number;
  /** The app's remote debugging port (for the probe and the CDP driver). */
  readonly port: number;
  /** The Chromium profile it runs with (a sandbox or seed has its own): where its settings are. */
  readonly profile: string;
  dispose(): Promise<void>;
}

/** The debugging port Chromium writes into the profile, once the app has started. */
export async function debuggingPort(profile: string): Promise<number> {
  const portFile = join(profile, 'DevToolsActivePort');
  await waitFor(() => existsSync(portFile), { what: 'DevToolsActivePort', timeoutMs: 90_000 });
  return Number(readFileSync(portFile, 'utf8').split('\n')[0]);
}

/** Wait until the app's main page shows the task's ready text (real apps take a while to start). */
export async function whenReady(task: Task, port: number): Promise<void> {
  if (task.readyText === undefined) return;
  const deadline = Date.now() + 90_000;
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
 * fixtures (the bridge driver passes it); without it the bridge stays off. Other apps start unmodified.
 */
export async function launchApp(
  task: Task,
  dir: string,
  env: Readonly<Record<string, string>> = {},
): Promise<LaunchedApp> {
  const plan = launchPlan(task, dir);
  if (specOf(task) === undefined) {
    const app = await launchFixture({
      fixture: task.app as Parameters<typeof launchFixture>[0]['fixture'],
      electron: ELECTRON,
      env,
      args: [`--user-data-dir=${dir}`, '--remote-debugging-port=0'],
    });
    try {
      return { pid: app.pid, port: await debuggingPort(dir), profile: dir, dispose: app.dispose };
    } catch (error) {
      await app.dispose();
      throw error;
    }
  }
  const child = spawn(
    plan.executable,
    [...plan.args.slice(0, 1), '--remote-debugging-port=0', ...plan.args.slice(1)],
    {
      env: { ...process.env, ...env, ...plan.env, ELECTRON_ENABLE_LOGGING: '0' },
      ...(plan.cwd === undefined ? {} : { cwd: plan.cwd }),
      stdio: 'ignore',
      detached: process.platform !== 'win32',
    },
  );
  const pid = child.pid;
  if (pid === undefined) throw new Error(`failed to start ${task.app}`);
  const dispose = async (): Promise<void> => {
    killProcessTree(pid);
    await waitFor(() => !isAlive(pid), { what: `${task.app} exit`, timeoutMs: 10_000 });
  };
  try {
    const port = await debuggingPort(plan.profile);
    await whenReady(task, port);
    return { pid, port, profile: plan.profile, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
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
