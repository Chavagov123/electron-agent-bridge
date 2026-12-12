import type { FixtureName } from '../harness/launch-fixture.js';

/**
 * What an agent pays for each tool call: one call, and the bytes it has to read back.
 * Bytes are the text (or raw JSON) handed back to the caller; tokens are estimated as bytes / 4.
 */
export class Meter {
  calls = 0;
  bytes = 0;

  /** Count one call whose reply the agent reads. Returns the reply for chaining. */
  read<T extends string | undefined>(reply: T): T {
    this.calls++;
    this.bytes += reply === undefined ? 0 : Buffer.byteLength(reply);
    if (process.env['EAB_BENCH_DEBUG'] === '1') {
      process.stderr.write(`--- reply ${this.calls}\n${reply ?? ''}\n`);
    }
    return reply;
  }

  /** Count one call whose reply carries nothing to read (an action that returns void). */
  act(): void {
    this.calls++;
  }
}

/** A tool argument or page value as text: strings as they are, anything else as JSON. */
export function asText(value: unknown): string {
  if (typeof value === 'string') return value;
  return value === undefined ? '' : JSON.stringify(value);
}

/** Scripts a task pack adds, per driver and task id. */
const packScripts = new Map<string, unknown>();

/** Register a task pack's scripts for one driver. */
export function registerScripts(driver: string, scripts: Readonly<Record<string, unknown>>): void {
  for (const [task, script] of Object.entries(scripts)) packScripts.set(`${driver}:${task}`, script);
}

/** The script for a task (built in, or from a task pack), or an error naming the missing one. */
export function scriptFor<S>(scripts: Readonly<Record<string, S>>, task: string, driver: string): S {
  const script = scripts[task] ?? (packScripts.get(`${driver}:${task}`) as S | undefined);
  if (script === undefined) throw new Error(`${driver} has no script for task "${task}"`);
  return script;
}

/** Reads app state for the success check, outside any driver's metered calls. */
export interface Probe {
  /** The app's throwaway profile directory (real apps keep their settings there). */
  readonly userDataDir: string;
  /** Evaluate in the page whose title is `title` (default: the first page) and return the value. */
  evaluate<T>(expression: string, title?: string): Promise<T>;
}

export interface Task {
  readonly id: string;
  /** A fixture, or a real app prepared by e2e/oss (skipped when it has not been prepared). */
  readonly app: FixtureName | 'zettlr';
  /** Text the app's main page shows once it is usable (real apps take a while to start). */
  readonly readyText?: string;
  /** What an agent is asked to do (the LLM mode prompt; scripted drivers follow the same goal). */
  readonly goal: string;
  /** Expected answer for tasks that ask a question (compared case-insensitively, as a substring). */
  readonly answer?: string;
  /** Checks the app's real state after the task; true on success. */
  verify?(probe: Probe): Promise<boolean>;
}

/** The tools a model gets in LLM mode: definitions, and a way to run one (returns the text it reads). */
export interface AgentTools {
  readonly tools: readonly { name: string; description: string; input_schema: Record<string, unknown> }[];
  call(name: string, input: Record<string, unknown>): Promise<string>;
}

/** One driver session on a freshly launched app. */
export interface DriverSession {
  readonly probe: Probe;
  /** What a model drives the app with in LLM mode. */
  readonly agent: AgentTools;
  /** Runs the scripted solution for a task; returns the answer for question tasks. */
  run(task: Task, meter: Meter): Promise<string | undefined>;
  dispose(): Promise<void>;
}

export interface Driver {
  readonly name: 'bridge' | 'playwright' | 'cdp';
  /** Launch the task's app and get ready to drive it (not metered). */
  open(task: Task, userDataDir: string): Promise<DriverSession>;
}

export interface Attempt {
  readonly driver: Driver['name'];
  readonly task: string;
  readonly ok: boolean;
  readonly calls: number;
  readonly bytes: number;
  /** Time from the first call to the end of the task (launch excluded). */
  readonly ms: number;
  /** Time to launch the app and connect (not metered). */
  readonly openMs: number;
  readonly error?: string;
}
