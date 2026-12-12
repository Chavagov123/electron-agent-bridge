// LLM agent-task benchmark (opt-in, billed): a Claude model drives the same tasks through each driver's
// tool surface — the bridge's MCP tools, a Playwright tool set, or raw CDP — and the result is checked
// against the app's real state. Records success, turns, tool calls, input/output tokens and time.
//
//   EAB_BENCH_LLM=1 pnpm bench llm      # only this file; needs `ant auth login` or ANTHROPIC_API_KEY
//   EAB_BENCH_LLM=1 EAB_BENCH_LLM_REPS=1 EAB_BENCH_TASKS=form EAB_BENCH_DRIVERS=bridge pnpm bench llm
//
// Model: EAB_BENCH_MODEL (default claude-haiku-5-5). Results: e2e/bench/results/llm-<time>.{json,md}.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import Anthropic from '@anthropic-ai/sdk';
import { afterAll, describe, it } from 'vitest';

import { ELECTRON, missingApp } from './apps.js';
import { bridgeDriver } from './drivers/bridge.js';
import { cdpDriver } from './drivers/cdp.js';
import { playwrightDriver } from './drivers/playwright.js';
import { loadPack } from './pack.js';
import { TASKS } from './tasks.js';
import type { Driver, DriverSession, Task } from './types.js';

const enabled = process.env['EAB_BENCH_LLM'] === '1';
const model = process.env['EAB_BENCH_MODEL'] ?? 'claude-haiku-5-5';
const reps = Number(process.env['EAB_BENCH_LLM_REPS'] ?? '3');
const MAX_TURNS = 25;
const here = fileURLToPath(new URL('.', import.meta.url));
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

const SYSTEM =
  'You operate a desktop app (Electron) only through the tools you are given. Complete the task, check ' +
  'that it worked, then reply with one short final sentence. If the task asks a question, state the ' +
  'answer in that sentence.';

interface Run {
  readonly driver: Driver['name'];
  readonly task: string;
  readonly ok: boolean;
  readonly turns: number;
  readonly toolCalls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly ms: number;
  readonly stop: string;
  readonly answer: string;
  readonly error?: string;
}

const runs: Run[] = [];

async function agentLoop(
  client: Anthropic,
  session: DriverSession,
  task: Task,
): Promise<Omit<Run, 'driver' | 'task' | 'ok' | 'ms' | 'error'>> {
  const tools: Anthropic.Tool[] = session.agent.tools.map((tool) => ({
    name: tool.name,
    description: tool.description,
    input_schema: tool.input_schema as Anthropic.Tool.InputSchema,
  }));
  const messages: Anthropic.MessageParam[] = [{ role: 'user', content: task.goal }];
  let [turns, toolCalls, inputTokens, outputTokens] = [0, 0, 0, 0];
  let stop = 'max_turns';
  let answer = '';
  while (turns < MAX_TURNS) {
    turns++;
    const response = await client.messages.create({
      model,
      max_tokens: 16_000,
      system: SYSTEM,
      tools,
      messages,
    });
    inputTokens +=
      response.usage.input_tokens +
      (response.usage.cache_read_input_tokens ?? 0) +
      (response.usage.cache_creation_input_tokens ?? 0);
    outputTokens += response.usage.output_tokens;
    messages.push({ role: 'assistant', content: response.content });
    answer = response.content
      .filter((block): block is Anthropic.TextBlock => block.type === 'text')
      .map((block) => block.text)
      .join('\n');
    if (response.stop_reason !== 'tool_use') {
      stop = response.stop_reason ?? 'unknown';
      break;
    }
    const results: Anthropic.ToolResultBlockParam[] = [];
    for (const block of response.content) {
      if (block.type !== 'tool_use') continue;
      toolCalls++;
      const text = await session.agent.call(block.name, block.input as Record<string, unknown>);
      results.push({
        type: 'tool_result',
        tool_use_id: block.id,
        content: text,
        ...(text.startsWith('Error') ? { is_error: true } : {}),
      });
    }
    messages.push({ role: 'user', content: results });
  }
  return { turns, toolCalls, inputTokens, outputTokens, stop, answer };
}

async function attempt(client: Anthropic, driver: Driver, task: Task): Promise<Run> {
  mkdirSync(scratch, { recursive: true });
  const userDataDir = mkdtempSync(join(scratch, `llm-${driver.name}-${task.id}-`));
  const started = performance.now();
  try {
    const session = await driver.open(task, userDataDir);
    try {
      const loop = await agentLoop(client, session, task);
      const answered = task.answer === undefined || loop.answer.toLowerCase().includes(task.answer);
      const verified = task.verify ? await task.verify(session.probe) : true;
      return {
        driver: driver.name,
        task: task.id,
        ok: answered && verified,
        ms: performance.now() - started,
        ...loop,
      };
    } finally {
      await session.dispose();
    }
  } catch (error) {
    return {
      driver: driver.name,
      task: task.id,
      ok: false,
      turns: 0,
      toolCalls: 0,
      inputTokens: 0,
      outputTokens: 0,
      ms: performance.now() - started,
      stop: 'error',
      answer: '',
      error: error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error),
    };
  } finally {
    rmSync(userDataDir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

const mean = (values: readonly number[]): number =>
  values.length === 0 ? 0 : values.reduce((total, value) => total + value, 0) / values.length;

function markdown(meta: string): string {
  const lines = [
    '# Agent task benchmark (LLM)',
    '',
    meta,
    '',
    '| Task | Driver | Success | Turns | Tool calls | Input tokens | Output tokens | Seconds |',
    '|---|---|---|---|---|---|---|---|',
  ];
  for (const task of tasks) {
    for (const driver of drivers) {
      const mine = runs.filter((run) => run.task === task.id && run.driver === driver.name);
      if (mine.length === 0) continue;
      const ok = mine.filter((run) => run.ok).length;
      lines.push(
        `| ${task.id} | ${driver.name} | ${ok}/${mine.length} | ${mean(mine.map((r) => r.turns)).toFixed(1)} | ` +
          `${mean(mine.map((r) => r.toolCalls)).toFixed(1)} | ${Math.round(mean(mine.map((r) => r.inputTokens))).toLocaleString('en-US')} | ` +
          `${Math.round(mean(mine.map((r) => r.outputTokens))).toLocaleString('en-US')} | ${(mean(mine.map((r) => r.ms)) / 1000).toFixed(1)} |`,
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

describe.skipIf(!enabled)('LLM agent tasks', () => {
  const client = new Anthropic();
  for (const task of tasks) {
    for (const driver of drivers) {
      it(`${task.id} / ${driver.name}`, { timeout: 300_000 * reps }, async () => {
        for (let rep = 0; rep < reps; rep++) runs.push(await attempt(client, driver, task));
      });
    }
  }

  afterAll(() => {
    if (runs.length === 0) return;
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const results = join(here, 'results');
    mkdirSync(results, { recursive: true });
    const meta =
      `${model}, Electron ${ELECTRON}, ${process.platform}-${process.arch}, ${reps} run(s) per task and driver, ` +
      `${new Date().toISOString()}. Means; input tokens include cached reads.`;
    writeFileSync(join(results, `llm-${stamp}.json`), JSON.stringify({ meta, runs }, null, 2));
    writeFileSync(join(results, `llm-${stamp}.md`), markdown(meta));
    process.stdout.write(`\n${markdown(meta)}`);
  });
});
