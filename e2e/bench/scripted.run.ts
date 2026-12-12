// Scripted agent-task benchmark: the same tasks driven through the bridge (MCP), plain Playwright
// `_electron` and raw CDP, each written the way an agent would work (look, act, check). Measures
// success (checked against the app's real state), tool calls, bytes the agent reads (≈ tokens) and time.
//
//   pnpm bench scripted         # all tasks, all drivers, 5 runs each
//   EAB_BENCH_REPS=1 EAB_BENCH_TASKS=form,lookup EAB_BENCH_DRIVERS=bridge pnpm bench
//
// Every launch gets a fresh --user-data-dir under .eab-bench/ (deleted afterwards), so no app profile is
// ever touched. Results: e2e/bench/results/scripted-<time>.{json,md}.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, it } from 'vitest';

import { answers } from './answer.js';
import { ELECTRON, missingApp } from './apps.js';
import { bridgeDriver } from './drivers/bridge.js';
import { cdpDriver } from './drivers/cdp.js';
import { playwrightDriver } from './drivers/playwright.js';
import { loadPack } from './pack.js';
import { markdown, summarize } from './report.js';
import { TASKS } from './tasks.js';
import { Meter, type Attempt, type Driver, type Task } from './types.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const scratch = join(here, '..', '..', '.eab-bench');
const reps = Number(process.env['EAB_BENCH_REPS'] ?? '5');
const pick = (name: string): string[] | undefined =>
  process.env[name]
    ?.split(',')
    .map((value) => value.trim())
    .filter(Boolean);
const taskFilter = pick('EAB_BENCH_TASKS');
const driverFilter = pick('EAB_BENCH_DRIVERS');

const drivers: Driver[] = [bridgeDriver, playwrightDriver, cdpDriver].filter(
  (driver) => !driverFilter || driverFilter.includes(driver.name),
);
// Tasks on real apps run only where e2e/oss has prepared them (node e2e/oss/prepare.mjs).
// Plus any task pack named by EAB_BENCH_PACK (apps and tasks kept outside the repository).
const tasks = [...TASKS, ...(await loadPack())].filter(
  (task) => (!taskFilter || taskFilter.includes(task.id)) && !missingApp(task),
);
const attempts: Attempt[] = [];

async function attempt(driver: Driver, task: Task): Promise<Attempt> {
  mkdirSync(scratch, { recursive: true });
  const userDataDir = mkdtempSync(join(scratch, `${driver.name}-${task.id}-`));
  const opening = performance.now();
  let openMs = 0;
  const meter = new Meter();
  let started = 0;
  try {
    const session = await driver.open(task, userDataDir);
    openMs = performance.now() - opening;
    try {
      started = performance.now();
      const answer = await session.run(task, meter);
      const ms = performance.now() - started;
      const answered = task.answer === undefined || answers(answer ?? '', task.answer);
      const verified = task.verify ? await task.verify(session.probe) : true;
      return {
        driver: driver.name,
        task: task.id,
        ok: answered && verified,
        calls: meter.calls,
        bytes: meter.bytes,
        ms,
        openMs,
      };
    } finally {
      await session.dispose();
    }
  } catch (error) {
    return {
      driver: driver.name,
      task: task.id,
      ok: false,
      calls: meter.calls,
      bytes: meter.bytes,
      ms: started === 0 ? 0 : performance.now() - started,
      openMs,
      error: error instanceof Error ? error.message.split('\n')[0]! : String(error),
    };
  } finally {
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

describe('scripted agent tasks', () => {
  for (const task of tasks) {
    for (const driver of drivers) {
      it(`${task.id} / ${driver.name}`, { timeout: 120_000 * reps }, async () => {
        for (let rep = 0; rep < reps; rep++) attempts.push(await attempt(driver, task));
      });
    }
  }

  afterAll(() => {
    const rows = summarize(attempts);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const results = join(here, 'results');
    mkdirSync(results, { recursive: true });
    const meta =
      `Electron ${ELECTRON}, ${process.platform}-${process.arch}, ${reps} run(s) per task and driver, ` +
      `${new Date().toISOString()}. Medians; tokens ≈ bytes / 4.`;
    writeFileSync(join(results, `scripted-${stamp}.json`), JSON.stringify({ meta, attempts, rows }, null, 2));
    writeFileSync(join(results, `scripted-${stamp}.md`), markdown(rows, meta));
    process.stdout.write(`\n${markdown(rows, meta)}`);
  });
});
