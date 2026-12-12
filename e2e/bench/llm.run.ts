// LLM agent-task benchmark (opt-in): a model drives the same tasks through each driver's tool surface
// (the bridge's MCP tools, a Playwright tool set, or raw CDP) and the result is checked against the
// app's real state. Records success, turns, tool calls, tokens and time.
//
// Any model: Claude by default, or any OpenAI-compatible server, cloud or local (see llm/config.ts).
//   EAB_BENCH_LLM=1 pnpm bench llm                                          # Claude: `ant auth login` or ANTHROPIC_API_KEY
//   EAB_BENCH_LLM=1 EAB_BENCH_PRESET=ollama EAB_BENCH_MODEL=qwen2.5:3b pnpm bench llm   # local, free
//   EAB_BENCH_LLM=1 EAB_BENCH_PRESET=openai EAB_BENCH_MODEL=<model> pnpm bench llm      # OPENAI_API_KEY
//   EAB_BENCH_LLM_REPS=1 EAB_BENCH_TASKS=form EAB_BENCH_DRIVERS=bridge  (narrow a run)
//   EAB_BENCH_TRANSCRIPTS=1 (keep each conversation in results/transcripts)
//   EAB_BENCH_LLM_TIME_LIMIT_S=600 (per attempt; default 300)  EAB_BENCH_MAX_TOKENS=2048 (output cap per reply)
//
// Results: e2e/bench/results/llm-<provider>-<model>-<time>.{json,md}. Cloud models are billed.
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterAll, describe, it } from 'vitest';

import { ELECTRON, missingApp } from './apps.js';
import { bridgeDriver } from './drivers/bridge.js';
import { cdpDriver } from './drivers/cdp.js';
import { playwrightDriver } from './drivers/playwright.js';
import { modelFromEnv } from './llm/config.js';
import { attempt, type Run, TIME_LIMIT_MS } from './llm/loop.js';
import type { ModelClient } from './llm/model.js';
import { loadPack } from './pack.js';
import { TASKS } from './tasks.js';
import type { Driver } from './types.js';

const enabled = process.env['EAB_BENCH_LLM'] === '1';
const reps = Number(process.env['EAB_BENCH_LLM_REPS'] ?? '3');
// Per attempt; a run that hits it is recorded as failed with stop "time", not lost to a test timeout.
const timeLimitMs = Number(process.env['EAB_BENCH_LLM_TIME_LIMIT_S'] ?? TIME_LIMIT_MS / 1000) * 1000;
if (!(timeLimitMs > 0)) throw new Error('EAB_BENCH_LLM_TIME_LIMIT_S must be a positive number of seconds');
const here = fileURLToPath(new URL('.', import.meta.url));
// EAB_BENCH_TRANSCRIPTS=1 keeps each attempt's conversation in results/transcripts (they hold page text).
const transcriptsOption =
  process.env['EAB_BENCH_TRANSCRIPTS'] === '1' ? { transcripts: join(here, 'results', 'transcripts') } : {};
const scratch = join(here, '..', '..', '.eab-bench');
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

const runs: Run[] = [];

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length;

/** Mean tokens, or n/a when any run's server did not report usage. */
function tokens(values: readonly (number | undefined)[]): string {
  if (values.some((value) => value === undefined)) return 'n/a';
  return Math.round(mean(values as number[])).toLocaleString('en-US');
}

function markdown(meta: string): string {
  const lines = [
    '# Agent task benchmark (LLM)',
    '',
    meta,
    '',
    '| Task | Driver | Success | Turns | Tool calls | Invalid calls | Input tokens | of which cached | Output tokens | Seconds |',
    '|---|---|---|---|---|---|---|---|---|---|',
  ];
  for (const task of tasks) {
    for (const driver of drivers) {
      const mine = runs.filter((run) => run.task === task.id && run.driver === driver.name);
      if (mine.length === 0) continue;
      const ok = mine.filter((run) => run.ok).length;
      lines.push(
        `| ${task.id} | ${driver.name} | ${ok}/${mine.length} | ${mean(mine.map((r) => r.turns)).toFixed(1)} | ` +
          `${mean(mine.map((r) => r.toolCalls)).toFixed(1)} | ${mean(mine.map((r) => r.invalidCalls)).toFixed(1)} | ` +
          `${tokens(mine.map((r) => r.inputTokens))} | ${tokens(mine.map((r) => r.cachedTokens))} | ` +
          `${tokens(mine.map((r) => r.outputTokens))} | ` +
          `${(mean(mine.map((r) => r.ms)) / 1000).toFixed(1)} |`,
      );
    }
  }
  const failed = runs.filter((run) => !run.ok);
  if (failed.length > 0) {
    lines.push('', '## Failed runs', '');
    for (const run of failed) {
      lines.push(
        `- ${run.task} / ${run.driver}: stop=${run.stop}${run.error ? `, ${run.error}` : ''}, answer: ${JSON.stringify(run.answer.slice(0, 160))}`,
      );
    }
  }
  return `${lines.join('\n')}\n`;
}

/** A file-name-safe label: provider and model. */
function slug(model: ModelClient): string {
  return `${model.describe.provider}-${model.describe.model}`.replace(/[^\w.-]+/g, '_').slice(0, 80);
}

describe.skipIf(!enabled)('LLM agent tasks', () => {
  // Only built when enabled: a missing key or model fails here, with a clear message.
  const model = enabled ? modelFromEnv(process.env) : undefined;
  for (const task of tasks) {
    for (const driver of drivers) {
      // The limit plus time to launch and close the app, per run.
      it(`${task.id} / ${driver.name}`, { timeout: (timeLimitMs + 120_000) * reps }, async () => {
        if (!model) return;
        for (let rep = 0; rep < reps; rep++)
          runs.push(await attempt(model, driver, task, { scratch, timeLimitMs, ...transcriptsOption }));
      });
    }
  }

  afterAll(() => {
    if (runs.length === 0 || !model) return;
    const { provider, model: id, host, toolMode, schema } = model.describe;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const results = join(here, 'results');
    mkdirSync(results, { recursive: true });
    const meta =
      `${id} (${provider} at ${host}; tools ${toolMode}, schemas ${schema}), Electron ${ELECTRON}, ` +
      `${process.platform}-${process.arch}, ${reps} run(s) per task and driver, ${new Date().toISOString()}. ` +
      'Means; input tokens include cached reads where the provider reports them.';
    const file = join(results, `llm-${slug(model)}-${stamp}`);
    writeFileSync(`${file}.json`, JSON.stringify({ meta, model: model.describe, runs }, null, 2));
    writeFileSync(`${file}.md`, markdown(meta));
    process.stdout.write(`\n${markdown(meta)}`);
  });
});
