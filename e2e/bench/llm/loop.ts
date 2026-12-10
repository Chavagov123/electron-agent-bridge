/**
 * The agent loop, whatever the model: the model sees the task goal and one driver's tools, calls them
 * until it is done (at most `maxTurns` turns), and the result is checked against the app's real state.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import type { AgentTools, Driver, Task } from '../types.js';
import type { ModelClient, Reply, ToolCall, ToolResult, Turn } from './model.js';

export const SYSTEM =
  'You operate a desktop app (Electron) only through the tools you are given. Complete the task, check ' +
  'that it worked, then reply with one short final sentence. If the task asks a question, state the ' +
  'answer in that sentence.';

export const MAX_TURNS = 25;

/** Per attempt, from the app being ready to the final answer. A run that hits it is recorded with stop "time". */
export const TIME_LIMIT_MS = 300_000;

export interface LoopOptions {
  readonly maxTurns?: number;
  /** Aborted when the attempt's time runs out: the request in flight is cancelled and the loop stops. */
  readonly signal?: AbortSignal;
}

export interface LoopResult {
  readonly turns: number;
  readonly toolCalls: number;
  /** Tool calls whose arguments the model got wrong (not JSON, not an object). */
  readonly invalidCalls: number;
  /** Undefined when the server did not report usage. */
  readonly inputTokens: number | undefined;
  readonly outputTokens: number | undefined;
  readonly stop: string;
  readonly answer: string;
}

export interface Run extends LoopResult {
  readonly driver: Driver['name'];
  readonly task: string;
  readonly ok: boolean;
  readonly ms: number;
  readonly error?: string;
}

export async function agentLoop(
  model: ModelClient,
  agent: AgentTools,
  goal: string,
  { maxTurns = MAX_TURNS, signal }: LoopOptions = {},
): Promise<LoopResult> {
  const turns: Turn[] = [{ role: 'user', text: goal }];
  let [count, toolCalls, invalidCalls] = [0, 0, 0];
  let input: number | undefined = 0;
  let output: number | undefined = 0;
  let stop = 'max_turns';
  let answer = '';
  while (count < maxTurns) {
    if (signal?.aborted) {
      stop = 'time';
      break;
    }
    count++;
    const reply = await ask(model, turns, agent, signal);
    if (reply === undefined) {
      stop = 'time';
      break;
    }
    // One reply without usage makes the totals unknown, rather than wrong.
    input = reply.usage && input !== undefined ? input + reply.usage.input : undefined;
    output = reply.usage && output !== undefined ? output + reply.usage.output : undefined;
    turns.push({
      role: 'assistant',
      text: reply.text,
      calls: reply.calls,
      ...(reply.raw === undefined ? {} : { raw: reply.raw }),
    });
    answer = reply.text;
    if (reply.stop !== 'tools' || reply.calls.length === 0) {
      stop = reply.stop;
      break;
    }
    const results = await run(agent, reply.calls);
    toolCalls += results.length;
    invalidCalls += reply.calls.filter((call) => call.invalid !== undefined).length;
    turns.push({ role: 'tools', results });
  }
  return { turns: count, toolCalls, invalidCalls, inputTokens: input, outputTokens: output, stop, answer };
}

/** Runs the calls in order; a call with bad arguments is not run, and gets an error result instead. */
async function run(agent: AgentTools, calls: readonly ToolCall[]): Promise<ToolResult[]> {
  const results: ToolResult[] = [];
  for (const call of calls) {
    if (call.invalid !== undefined) {
      results.push({ id: call.id, name: call.name, text: `Error: ${call.invalid}`, isError: true });
      continue;
    }
    const text = await agent.call(call.name, call.input);
    results.push({ id: call.id, name: call.name, text, isError: text.startsWith('Error') });
  }
  return results;
}

/** The model's next reply, or undefined when the time limit cancelled the request. */
async function ask(
  model: ModelClient,
  turns: readonly Turn[],
  agent: AgentTools,
  signal: AbortSignal | undefined,
): Promise<Reply | undefined> {
  try {
    return await model.next(SYSTEM, turns, agent.tools, signal);
  } catch (error) {
    if (signal?.aborted) return undefined;
    throw error;
  }
}

/** One attempt: launch the task's app on a throwaway profile, run the loop, check, clean up. */
export async function attempt(
  model: ModelClient,
  driver: Driver,
  task: Task,
  {
    scratch,
    maxTurns = MAX_TURNS,
    timeLimitMs = TIME_LIMIT_MS,
  }: { readonly scratch: string; readonly maxTurns?: number; readonly timeLimitMs?: number },
): Promise<Run> {
  mkdirSync(scratch, { recursive: true });
  const userDataDir = mkdtempSync(join(scratch, `llm-${driver.name}-${task.id}-`));
  const started = performance.now();
  try {
    const session = await driver.open(task, userDataDir);
    try {
      const timer = new AbortController();
      const clock = setTimeout(() => {
        timer.abort(new Error('time limit'));
      }, timeLimitMs);
      let loop: LoopResult;
      try {
        loop = await agentLoop(model, session.agent, task.goal, { maxTurns, signal: timer.signal });
      } finally {
        clearTimeout(clock);
      }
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
      invalidCalls: 0,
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
