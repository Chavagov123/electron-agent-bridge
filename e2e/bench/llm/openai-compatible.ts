/**
 * Any server speaking the OpenAI-compatible Chat Completions protocol: OpenAI, Azure OpenAI, Gemini,
 * Mistral, Groq, Together, DeepSeek, OpenRouter, and local servers (Ollama, vLLM, LM Studio, llama.cpp).
 * Plain fetch: no SDK, so no dependency per provider.
 */
import type { ModelClient, Reply, Stop, ToolCall, ToolSpec, Turn } from './model.js';
import { parsePrompted, promptedSystem, renderPromptedCall, renderPromptedResult } from './prompted.js';
import { normaliseSchema, type SchemaMode } from './schema.js';

export interface OpenAiCompatibleOptions {
  readonly baseURL: string;
  readonly model: string;
  /** Sent as `Authorization: Bearer <key>`, or in `authHeader` (Azure uses `api-key`). None for local servers. */
  readonly apiKey?: string;
  readonly authHeader?: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly schema: SchemaMode;
  readonly toolMode: 'native' | 'prompted';
  /** Cap on output tokens per reply, so a model that rambles cannot fill its whole context. Default 8192. */
  readonly maxTokens?: number;
  /** OpenAI and Azure take `max_completion_tokens`; other servers take `max_tokens` (the default). */
  readonly maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  /** Extra request fields, e.g. `{"reasoning_effort":"none"}` or `{"temperature":0}`. */
  readonly body?: Readonly<Record<string, unknown>>;
  /** Name for results (the preset, or "openai-compatible"). */
  readonly provider?: string;
  /** Retries on 408, 429 and 5xx, with backoff. */
  readonly retries?: number;
  readonly fetch?: typeof fetch;
  readonly sleep?: (ms: number) => Promise<void>;
}

interface WireCall {
  id?: string;
  type?: string;
  function?: { name?: string; arguments?: unknown };
}

interface WireMessage {
  content?: string | null;
  tool_calls?: WireCall[];
}

interface WireReply {
  choices?: { message?: WireMessage; finish_reason?: string }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
  /** Some gateways (OpenRouter) report provider failures in a 200 reply. */
  error?: { message?: string };
}

const DEFAULT_MAX_TOKENS = 8192;

const RETRIED = new Set([408, 429, 500, 502, 503, 504]);

export function openAiCompatibleClient(options: OpenAiCompatibleOptions): ModelClient {
  const send = options.fetch ?? fetch;
  const sleep = options.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const retries = options.retries ?? 4;
  const url = `${options.baseURL.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = { 'content-type': 'application/json', ...options.headers };
  if (options.apiKey !== undefined && options.apiKey !== '') {
    if (options.authHeader === undefined) headers['authorization'] = `Bearer ${options.apiKey}`;
    else headers[options.authHeader] = options.apiKey;
  }
  const redact = (text: string): string =>
    options.apiKey ? text.split(options.apiKey).join('[redacted]') : text;
  let nextId = 0;

  return {
    describe: {
      provider: options.provider ?? 'openai-compatible',
      model: options.model,
      host: new URL(options.baseURL).host,
      toolMode: options.toolMode,
      schema: options.schema,
    },
    async next(system, turns, tools, signal): Promise<Reply> {
      const prompted = options.toolMode === 'prompted';
      const body = {
        model: options.model,
        [options.maxTokensField ?? 'max_tokens']: options.maxTokens ?? DEFAULT_MAX_TOKENS,
        messages: [
          { role: 'system', content: prompted ? promptedSystem(system, tools) : system },
          ...turns.flatMap((turn) => (prompted ? promptedMessages(turn) : nativeMessages(turn))),
        ],
        ...(prompted || tools.length === 0
          ? {}
          : { tools: tools.map((tool) => wireTool(tool, options.schema)) }),
        ...options.body,
      };
      return readReply(await post(JSON.stringify(body), signal), prompted, () => `call_${nextId++}`);
    },
  };

  async function post(body: string, signal: AbortSignal | undefined): Promise<WireReply> {
    for (let attempt = 0; ; attempt++) {
      const response = await send(url, { method: 'POST', headers, body, ...(signal ? { signal } : {}) });
      if (response.ok) return (await response.json()) as WireReply;
      const detail = redact((await response.text()).slice(0, 500));
      if (!RETRIED.has(response.status) || attempt >= retries) {
        throw new Error(`${options.model} at ${new URL(url).host}: HTTP ${response.status} ${detail}`);
      }
      const after = Number(response.headers.get('retry-after'));
      await sleep(Number.isFinite(after) && after > 0 ? after * 1000 : 1000 * 2 ** attempt);
      signal?.throwIfAborted();
    }
  }
}

function wireTool(tool: ToolSpec, schema: SchemaMode): unknown {
  return {
    type: 'function',
    function: {
      name: tool.name,
      description: tool.description,
      parameters: normaliseSchema(tool.input_schema, schema),
    },
  };
}

function nativeMessages(turn: Turn): unknown[] {
  switch (turn.role) {
    case 'user':
      return [{ role: 'user', content: turn.text }];
    case 'assistant':
      if (isObject(turn.raw)) return [replayed(turn.raw, turn.calls)];
      return [
        {
          role: 'assistant',
          content: turn.text === '' ? null : turn.text,
          // Some servers reject an empty tool_calls array.
          ...(turn.calls.length === 0
            ? {}
            : {
                tool_calls: turn.calls.map((call) => ({
                  id: call.id,
                  type: 'function',
                  function: { name: call.name, arguments: JSON.stringify(call.input) },
                })),
              }),
        },
      ];
    case 'tools':
      return turn.results.map((result) => ({ role: 'tool', tool_call_id: result.id, content: result.text }));
  }
}

function promptedMessages(turn: Turn): unknown[] {
  switch (turn.role) {
    case 'user':
      return [{ role: 'user', content: turn.text }];
    case 'assistant':
      return [{ role: 'assistant', content: turn.calls[0] ? renderPromptedCall(turn.calls[0]) : turn.text }];
    case 'tools':
      return [
        {
          role: 'user',
          content: turn.results.map((result) => renderPromptedResult(result.name, result.text)).join('\n\n'),
        },
      ];
  }
}

/** A reply's text, tool calls (native or prompted), stop reason and usage. */
function readReply(reply: WireReply, prompted: boolean, newId: () => string): Reply {
  const choice = reply.choices?.[0];
  if (choice === undefined) throw new Error(`the server returned no choices${errorOf(reply)}`);
  const message = choice.message ?? {};
  const text = typeof message.content === 'string' ? message.content : '';
  const calls = prompted ? promptedCalls(text, newId) : nativeCalls(message.tool_calls, newId);
  // Some servers (Ollama) finish with "stop" even when they called tools: the calls decide.
  const stop: Stop = calls.length > 0 ? 'tools' : stopOf(choice.finish_reason);
  const usage = usageOf(reply.usage);
  // Native replies go back as received: providers attach fields of their own to tool calls (Gemini's
  // thought signatures, DeepSeek's reasoning) and reject a follow-up without them.
  const raw = prompted ? undefined : choice.message;
  return { text, calls, stop, ...(usage ? { usage } : {}), ...(raw ? { raw } : {}) };
}

function errorOf(reply: WireReply): string {
  const message = reply.error?.message;
  return message === undefined || message === '' ? '' : `: ${message}`;
}

/** The assistant's own message, with the ids the loop's tool results use (servers may omit them). */
function replayed(message: WireMessage, calls: readonly ToolCall[]): unknown {
  const { tool_calls: wire, ...rest } = message;
  return {
    ...rest,
    role: 'assistant',
    ...(wire === undefined || wire.length === 0
      ? {}
      : { tool_calls: wire.map((call, index) => ({ ...call, id: calls[index]?.id ?? call.id })) }),
  };
}

function promptedCalls(text: string, newId: () => string): ToolCall[] {
  const call = parsePrompted(text, newId());
  return call ? [call] : [];
}

function nativeCalls(calls: WireCall[] | undefined, newId: () => string): ToolCall[] {
  return (calls ?? []).map((call) => parseCall(call, newId()));
}

function usageOf(usage: WireReply['usage']): Reply['usage'] {
  const input = usage?.prompt_tokens;
  if (input === undefined) return undefined;
  const cached = usage?.prompt_tokens_details?.cached_tokens;
  return { input, output: usage?.completion_tokens ?? 0, ...(cached === undefined ? {} : { cached }) };
}

/** Arguments arrive as a JSON string (or, from some servers, an object); bad JSON is reported, not thrown. */
function parseCall(call: WireCall, fallbackId: string): ToolCall {
  const id = call.id !== undefined && call.id !== '' ? call.id : fallbackId;
  const name = call.function?.name ?? '';
  const input = argumentsOf(call.function?.arguments);
  if (input !== undefined) return { id, name, input };
  const shown = JSON.stringify(call.function?.arguments);
  return { id, name, input: {}, invalid: `arguments are not a JSON object: ${shown.slice(0, 200)}` };
}

function argumentsOf(raw: unknown): Record<string, unknown> | undefined {
  if (raw === undefined || raw === null || raw === '') return {};
  let value: unknown = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw) as unknown;
    } catch {
      return undefined;
    }
  }
  return isObject(value) ? value : undefined;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function stopOf(reason: string | undefined): Stop {
  if (reason === 'stop' || reason === 'end_turn') return 'end';
  if (reason === 'length') return 'length';
  if (reason === 'tool_calls' || reason === 'function_call') return 'tools';
  return 'other';
}
