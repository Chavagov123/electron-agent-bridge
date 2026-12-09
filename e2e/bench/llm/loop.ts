/**
 * The agent loop, whatever the model: the model sees the task goal and one driver's tools, calls them
 * until it is done (at most `maxTurns` turns), and the result is checked against the app's real state.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';

import type { AgentTools, Driver, Task } from '../types.js';
import type { ModelClient, ToolResult, Turn } from './model.js';

export const SYSTEM =
  'You operate a desktop app (Electron) only through the tools you are given. Complete the task, check ' +
  'that it worked, then reply with one short final sentence. If the task asks a question, state the ' +
  'answer in that sentence.';

export const MAX_TURNS = 25;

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
  maxTurns = MAX_TURNS,
): Promise<LoopResult> {
  const turns: Turn[] = [{ role: 'user', text: goal }];
  let [count, toolCalls, invalidCalls] = [0, 0, 0];
  let input: number | undefined = 0;
  let output: number | undefined = 0;
  let stop = 'max_turns';
  let answer = '';
  while (count < maxTurns) {
    count++;
    const reply = await model.next(SYSTEM, turns, agent.tools);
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
    const results: ToolResult[] = [];
    for (const call of reply.calls) {
      toolCalls++;
      if (call.invalid !== undefined) {
        invalidCalls++;
        results.push({ id: call.id, name: call.name, text: `Error: ${call.invalid}`, isError: true });
        continue;
      }
      const text = await agent.call(call.name, call.input);
      results.push({ id: call.id, name: call.name, text, isError: text.startsWith('Error') });
    }
    turns.push({ role: 'tools', results });
  }
  return { turns: count, toolCalls, invalidCalls, inputTokens: input, outputTokens: output, stop, answer };
}

/** One attempt: launch the task's app on a throwaway profile, run the loop, check, clean up. */
export async function attempt(
  model: ModelClient,
  driver: Driver,
  task: Task,
  { scratch, maxTurns = MAX_TURNS }: { readonly scratch: string; readonly maxTurns?: number },
): Promise<Run> {
  mkdirSync(scratch, { recursive: true });
  const userDataDir = mkdtempSync(join(scratch, `llm-${driver.name}-${task.id}-`));
  const started = performance.now();
  try {
    const session = await driver.open(task, userDataDir);
    try {
      const loop = await agentLoop(model, session.agent, task.goal, maxTurns);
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
