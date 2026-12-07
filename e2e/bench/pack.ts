import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { registerApps, type AppSpec } from './apps.js';
import { registerScripts, type Task } from './types.js';

/**
 * A task pack: extra apps, tasks and per-driver scripts, kept outside the repository (for an app
 * installed on this machine, say). `EAB_BENCH_PACK=<file.mjs>` loads one; its default export is a
 * TaskPack. Script signatures: BridgeScript, PlaywrightScript and CdpScript in ./drivers.
 */
export interface TaskPack {
  readonly apps?: Readonly<Record<string, AppSpec>>;
  readonly tasks: readonly Task[];
  readonly scripts?: Readonly<
    Partial<Record<'bridge' | 'playwright' | 'cdp', Readonly<Record<string, unknown>>>>
  >;
}

/** Load the task pack named by EAB_BENCH_PACK, registering its apps and scripts; returns its tasks. */
export async function loadPack(): Promise<readonly Task[]> {
  const file = process.env['EAB_BENCH_PACK'];
  if (file === undefined || file === '') return [];
  const loaded = (await import(pathToFileURL(resolve(file)).href)) as { default?: TaskPack };
  const pack = loaded.default;
  if (!pack || !isList(pack.tasks)) throw new Error(`${file}: the default export is not a task pack`);
  if (pack.apps) registerApps(pack.apps);
  for (const [driver, scripts] of Object.entries(pack.scripts ?? {})) registerScripts(driver, scripts);
  return pack.tasks;
}

/** Array check without narrowing (a pack is untyped JavaScript: check its shape, keep its declared type). */
function isList(value: unknown): boolean {
  return Array.isArray(value);
}
