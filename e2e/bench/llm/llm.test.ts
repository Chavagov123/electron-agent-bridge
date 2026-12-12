import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describeTools } from '@electron-agent-bridge/mcp';
import { describe, expect, it, vi } from 'vitest';

import type { AgentTools, Driver, Task } from '../types.js';
import { anthropicClient, type MessagesApi } from './anthropic.js';
import { modelFromEnv, PRESETS } from './config.js';
import { agentLoop, attempt } from './loop.js';
import type { ModelClient, Reply, ToolSpec, Turn } from './model.js';
import { openAiCompatibleClient, type OpenAiCompatibleOptions } from './openai-compatible.js';
import { parsePrompted } from './prompted.js';
import { replayModel } from './replay.js';
import { normaliseSchema } from './schema.js';

const TOOLS: ToolSpec[] = [
  {
    name: 'act',
    description: 'Act on the page.',
    input_schema: {
      $schema: 'http://json-schema.org/draft-07/schema#',
      type: 'object',
      properties: { target: { type: 'string', format: 'uri' } },
      additionalProperties: false,
    },
  },
];

/** An error reply from the fake server. */
interface Failure {
  readonly status: number;
  readonly body?: string;
  readonly retryAfter?: string;
}

/** A fake Chat Completions server: records requests, answers from a queue. */
function server(...replies: (Record<string, unknown> | Failure)[]) {
  const requests: { url: string; headers: Record<string, string>; body: Record<string, unknown> }[] = [];
  const fake = vi.fn((url: string, init: RequestInit) => {
    requests.push({
      url,
      headers: init.headers as Record<string, string>,
      body: JSON.parse(init.body as string) as Record<string, unknown>,
    });
    const next = replies.shift() ?? {};
    if (typeof next.status === 'number') {
      const failure = next as Failure;
      return Promise.resolve(
        new Response(failure.body ?? '', {
          status: failure.status,
          headers: failure.retryAfter === undefined ? {} : { 'retry-after': failure.retryAfter },
        }),
      );
    }
    return Promise.resolve(Response.json(next));
  });
  return { fetch: fake as unknown as typeof fetch, requests };
}

const choice = (message: Record<string, unknown>, finish = 'stop', usage?: Record<string, number>) => ({
  choices: [{ message, finish_reason: finish }],
  ...(usage ? { usage } : {}),
});

function client(fake: typeof fetch, options: Partial<OpenAiCompatibleOptions> = {}): ModelClient {
  return openAiCompatibleClient({
    baseURL: 'http://127.0.0.1:11434/v1/',
    model: 'qwen2.5:3b',
    schema: 'full',
    toolMode: 'native',
    fetch: fake,
    sleep: () => Promise.resolve(),
    ...options,
  });
}

const goal: Turn[] = [{ role: 'user', text: 'Save the order.' }];

describe('OpenAI-compatible client', () => {
  it('sends tools as functions and reads tool calls, usage and the stop reason', async () => {
    const { fetch, requests } = server(
      choice(
        {
          content: null,
          tool_calls: [
            { id: 'c1', type: 'function', function: { name: 'act', arguments: '{"target":"x"}' } },
          ],
        },
        'tool_calls',
        { prompt_tokens: 120, completion_tokens: 8 },
      ),
    );
    const reply = await client(fetch).next('system', goal, TOOLS);
    expect(reply).toMatchObject({
      text: '',
      calls: [{ id: 'c1', name: 'act', input: { target: 'x' } }],
      stop: 'tools',
      usage: { input: 120, output: 8 },
    });
    const [request] = requests;
    expect(request?.url).toBe('http://127.0.0.1:11434/v1/chat/completions');
    expect(request?.headers['authorization']).toBeUndefined();
    expect(request?.body['messages']).toEqual([
      { role: 'system', content: 'system' },
      { role: 'user', content: 'Save the order.' },
    ]);
    const [tool] = request?.body['tools'] as { function: { parameters: Record<string, unknown> } }[];
    expect(tool?.function.parameters).not.toHaveProperty('$schema');
    expect(request?.body['max_tokens']).toBe(8192);
  });

  it('reads cached input tokens when the server reports them', async () => {
    const { fetch } = server({
      choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 3000, completion_tokens: 5, prompt_tokens_details: { cached_tokens: 2816 } },
    });
    expect((await client(fetch).next('system', goal, TOOLS)).usage).toEqual({
      input: 3000,
      output: 5,
      cached: 2816,
    });
  });

  it('caps output in the field the provider takes, and passes the abort signal to fetch', async () => {
    const { fetch, requests } = server(choice({ content: 'ok' }), choice({ content: 'ok' }));
    const signal = new AbortController().signal;
    await client(fetch, { maxTokens: 512, maxTokensField: 'max_completion_tokens' }).next(
      'system',
      goal,
      TOOLS,
      signal,
    );
    expect(requests[0]?.body).toMatchObject({ max_completion_tokens: 512 });
    expect(requests[0]?.body).not.toHaveProperty('max_tokens');
    await client(fetch, { body: { reasoning_effort: 'none' } }).next('system', goal, TOOLS);
    expect(requests[1]?.body).toMatchObject({ reasoning_effort: 'none', model: 'qwen2.5:3b' });
    expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ signal });
  });

  it('sends earlier calls and results back in the protocol', async () => {
    const { fetch, requests } = server(choice({ content: 'Saved.' }));
    const turns: Turn[] = [
      ...goal,
      { role: 'assistant', text: '', calls: [{ id: 'c1', name: 'act', input: { target: 'x' } }] },
      { role: 'tools', results: [{ id: 'c1', name: 'act', text: 'ok', isError: false }] },
    ];
    const reply = await client(fetch).next('system', turns, TOOLS);
    expect(reply).toMatchObject({ text: 'Saved.', calls: [], stop: 'end' });
    expect(reply.usage).toBeUndefined();
    expect((requests[0]?.body['messages'] as unknown[]).slice(2)).toEqual([
      {
        role: 'assistant',
        content: null,
        tool_calls: [{ id: 'c1', type: 'function', function: { name: 'act', arguments: '{"target":"x"}' } }],
      },
      { role: 'tool', tool_call_id: 'c1', content: 'ok' },
    ]);
  });

  it('reports bad arguments instead of throwing, and takes calls over a "stop" finish (Ollama)', async () => {
    const { fetch } = server(
      choice(
        {
          content: '',
          tool_calls: [
            { function: { name: 'act', arguments: '{not json' } },
            { function: { name: 'act', arguments: { target: 'y' } } },
          ],
        },
        'stop',
      ),
    );
    const reply = await client(fetch).next('system', goal, TOOLS);
    expect(reply.stop).toBe('tools');
    expect(reply.calls[0]).toMatchObject({
      name: 'act',
      input: {},
      invalid: expect.stringContaining('{not json') as unknown,
    });
    expect(reply.calls[1]).toMatchObject({ name: 'act', input: { target: 'y' } });
    expect(reply.calls[0]?.id).not.toBe(reply.calls[1]?.id);
  });

  it('maps a length stop', async () => {
    const { fetch } = server(choice({ content: 'Partial' }, 'length'));
    expect((await client(fetch).next('system', goal, TOOLS)).stop).toBe('length');
  });

  it('sends a reply back as received, provider fields included, with the ids its results use', async () => {
    const signed = {
      content: null,
      reasoning_content: 'thinking',
      tool_calls: [
        {
          type: 'function',
          function: { name: 'act', arguments: '{"target":"x"}' },
          extra_content: { google: { thought_signature: 'sig' } },
        },
      ],
    };
    const { fetch, requests } = server(choice(signed, 'tool_calls'), choice({ content: 'Done.' }));
    const model = client(fetch);
    const reply = await model.next('system', goal, TOOLS);
    const [call] = reply.calls;
    await model.next(
      'system',
      [
        ...goal,
        { role: 'assistant', text: reply.text, calls: reply.calls, raw: reply.raw },
        { role: 'tools', results: [{ id: call?.id ?? '', name: 'act', text: 'ok', isError: false }] },
      ],
      TOOLS,
    );
    const messages = requests[1]?.body['messages'] as Record<string, unknown>[];
    expect(messages[2]).toEqual({
      role: 'assistant',
      content: null,
      reasoning_content: 'thinking',
      tool_calls: [{ ...signed.tool_calls[0], id: call?.id }],
    });
    expect(messages[3]).toEqual({ role: 'tool', tool_call_id: call?.id, content: 'ok' });
  });

  it('fails on a reply without choices, with the error a gateway put in it', async () => {
    const { fetch } = server({ error: { message: 'upstream provider error' } });
    await expect(client(fetch).next('system', goal, TOOLS)).rejects.toThrow(
      'the server returned no choices: upstream provider error',
    );
  });

  it('retries rate limits and server errors, then fails with the status and no key', async () => {
    const retried = server({ status: 429, retryAfter: '1' }, { status: 503 }, choice({ content: 'ok' }));
    const sleep = vi.fn(() => Promise.resolve());
    expect((await client(retried.fetch, { sleep }).next('s', goal, TOOLS)).text).toBe('ok');
    expect(sleep.mock.calls).toEqual([[1000], [2000]]);

    const key = 'sk-secret-123';
    const failing = server({ status: 401, body: `bad key ${key}` });
    const error = await client(failing.fetch, { apiKey: key, baseURL: 'https://api.openai.com/v1' })
      .next('s', goal, TOOLS)
      .catch((caught: unknown) => (caught instanceof Error ? caught.message : 'not an Error'));
    expect(failing.requests[0]?.headers['authorization']).toBe(`Bearer ${key}`);
    expect(error).toContain('HTTP 401');
    expect(error).not.toContain(key);
  });

  it('sends an Azure-style key header and extra headers', async () => {
    const { fetch, requests } = server(choice({ content: 'ok' }));
    await client(fetch, { apiKey: 'k', authHeader: 'api-key', headers: { 'x-title': 'bench' } }).next(
      's',
      goal,
      TOOLS,
    );
    expect(requests[0]?.headers).toMatchObject({ 'api-key': 'k', 'x-title': 'bench' });
    expect(requests[0]?.headers['authorization']).toBeUndefined();
  });

  it('offers tools in the prompt in prompted mode, and reads the JSON reply', async () => {
    const { fetch, requests } = server(
      choice({ content: 'Sure:\n```json\n{"tool": "act", "input": {"target": "x"}}\n```' }),
    );
    const turns: Turn[] = [
      ...goal,
      { role: 'assistant', text: '', calls: [{ id: 'c0', name: 'act', input: {} }] },
      { role: 'tools', results: [{ id: 'c0', name: 'act', text: 'ok', isError: false }] },
    ];
    const reply = await client(fetch, { toolMode: 'prompted' }).next('system', turns, TOOLS);
    expect(reply).toMatchObject({ stop: 'tools', calls: [{ name: 'act', input: { target: 'x' } }] });
    const body = requests[0]?.body;
    expect(body).not.toHaveProperty('tools');
    const messages = body?.['messages'] as { role: string; content: string }[];
    expect(messages[0]?.content).toContain('"name":"act"');
    expect(messages.slice(2)).toEqual([
      { role: 'assistant', content: '{"tool":"act","input":{}}' },
      { role: 'user', content: 'Result of act:\nok' },
    ]);
  });
});

describe('prompted replies', () => {
  it('parses the first JSON object, minding braces in strings, and ignores plain answers', () => {
    expect(parsePrompted('{"tool":"act","input":{"text":"a } b"}} trailing', 'c')).toMatchObject({
      name: 'act',
      input: { text: 'a } b' },
    });
    expect(parsePrompted('The order is saved.', 'c')).toBeUndefined();
    // Braces in prose or a thinking block before the call do not hide it.
    expect(
      parsePrompted('<think>fill {customer}, then {save}</think> {"tool":"act","input":{"n":1}}', 'c'),
    ).toMatchObject({ name: 'act', input: { n: 1 } });
    expect(parsePrompted('{"answer": 3}', 'c')).toBeUndefined();
    expect(parsePrompted('{"tool":"act","input":[1]}', 'c')).toMatchObject({
      invalid: expect.any(String) as unknown,
    });
  });
});

describe('Anthropic client', () => {
  it('maps tools, calls, usage and stop, and sends its own reply back unchanged', async () => {
    const content = [
      { type: 'text', text: 'Saving.', citations: null },
      { type: 'tool_use', id: 'tu1', name: 'act', input: { target: 'x' } },
    ];
    const create = vi.fn(() =>
      Promise.resolve({
        content,
        stop_reason: 'tool_use',
        usage: {
          input_tokens: 100,
          output_tokens: 9,
          cache_read_input_tokens: 50,
          cache_creation_input_tokens: null,
        },
      }),
    );
    const model = anthropicClient('claude-haiku-5-5', { messages: { create } } as unknown as MessagesApi);
    const reply = await model.next('system', goal, TOOLS);
    expect(reply).toMatchObject({
      text: 'Saving.',
      calls: [{ id: 'tu1', name: 'act', input: { target: 'x' } }],
      stop: 'tools',
      usage: { input: 150, output: 9, cached: 50 },
    });
    await model.next(
      'system',
      [
        ...goal,
        { role: 'assistant', text: reply.text, calls: reply.calls, raw: reply.raw },
        { role: 'tools', results: [{ id: 'tu1', name: 'act', text: 'Error: nope', isError: true }] },
      ],
      TOOLS,
    );
    const second = (create.mock.calls[1] as unknown as [{ messages: unknown[]; tools: unknown[] }])[0];
    expect(second.messages[1]).toEqual({ role: 'assistant', content });
    expect(second.tools.at(-1)).toMatchObject({ name: 'act', cache_control: { type: 'ephemeral' } });
    expect(second.messages[2]).toEqual({
      role: 'user',
      content: [{ type: 'tool_result', tool_use_id: 'tu1', content: 'Error: nope', is_error: true }],
    });
  });
});

describe('schemas', () => {
  it('inlines references, stops on recursion, and drops strict keywords in basic mode', () => {
    const schema = {
      $schema: 'x',
      type: 'object',
      properties: { locator: { $ref: '#/$defs/Locator' }, mode: { const: 'fast' } },
      $defs: {
        Locator: {
          type: 'object',
          properties: { within: { $ref: '#/$defs/Locator' }, css: { type: 'string', pattern: '.+' } },
          additionalProperties: false,
        },
      },
    };
    const full = normaliseSchema(schema, 'full');
    expect(JSON.stringify(full)).not.toMatch(/\$ref|\$defs|\$schema/);
    expect(full).toMatchObject({
      properties: { mode: { const: 'fast' }, locator: { additionalProperties: false } },
    });
    const basic = normaliseSchema(schema, 'basic');
    expect(JSON.stringify(basic)).not.toMatch(/additionalProperties|pattern|const/);
    expect(basic).toMatchObject({ properties: { mode: { enum: ['fast'] } } });
    expect(normaliseSchema({}, 'basic')).toEqual({ type: 'object', properties: {} });
  });

  it('keeps the bridge tool list valid in both modes', () => {
    for (const profile of ['compact', 'full'] as const) {
      for (const tool of describeTools(profile)) {
        for (const mode of ['full', 'basic'] as const) {
          const schema = normaliseSchema(tool.inputSchema, mode);
          expect(schema['type'], tool.name).toBe('object');
          expect(JSON.stringify(schema)).not.toContain('$schema');
          if (mode === 'basic') expect(JSON.stringify(schema)).not.toContain('additionalProperties');
        }
      }
    }
  });
});

describe('model from the environment', () => {
  const build = {
    anthropicClient: vi.fn((model: string) => ({ model }) as unknown as ModelClient),
    openAiCompatibleClient: vi.fn((options: OpenAiCompatibleOptions) => options as unknown as ModelClient),
  };

  it('defaults to Claude, and uses presets with keys from their own variable', () => {
    expect(modelFromEnv({}, build)).toEqual({ model: 'claude-haiku-5-5' });
    expect(modelFromEnv({ EAB_BENCH_PRESET: 'ollama', EAB_BENCH_MODEL: 'qwen2.5:3b' }, build)).toMatchObject({
      baseURL: PRESETS['ollama']?.baseURL,
      model: 'qwen2.5:3b',
      schema: 'basic',
      toolMode: 'native',
      provider: 'ollama',
      maxTokens: 1024,
    });
    const openai = modelFromEnv(
      {
        EAB_BENCH_PRESET: 'openai',
        EAB_BENCH_MODEL: 'm',
        OPENAI_API_KEY: 'k',
        EAB_BENCH_TOOL_MODE: 'prompted',
      },
      build,
    ) as unknown as OpenAiCompatibleOptions;
    expect(openai).toMatchObject({
      apiKey: 'k',
      toolMode: 'prompted',
      schema: 'full',
      maxTokensField: 'max_completion_tokens',
    });
    expect(openai).not.toHaveProperty('maxTokens');
  });

  it('lets explicit settings override a preset, and works with no preset at all', () => {
    expect(
      modelFromEnv(
        {
          EAB_BENCH_PROVIDER: 'openai-compatible',
          EAB_BENCH_BASE_URL: 'http://gpu-box:9000/v1',
          EAB_BENCH_MODEL: 'llama',
          EAB_BENCH_SCHEMA: 'basic',
          EAB_BENCH_HEADERS: '{"x-team":"qa"}',
        },
        build,
      ),
    ).toMatchObject({ baseURL: 'http://gpu-box:9000/v1', schema: 'basic', headers: { 'x-team': 'qa' } });
    expect(
      modelFromEnv({ EAB_BENCH_PRESET: 'ollama', EAB_BENCH_MODEL: 'm', EAB_BENCH_MAX_TOKENS: '2048' }, build),
    ).toMatchObject({ maxTokens: 2048 });
    expect(
      modelFromEnv(
        { EAB_BENCH_PRESET: 'ollama', EAB_BENCH_MODEL: 'm', EAB_BENCH_BODY: '{"reasoning_effort":"none"}' },
        build,
      ),
    ).toMatchObject({ body: { reasoning_effort: 'none' } });
  });

  it('fails clearly on a missing model, URL or key, or an unknown setting', () => {
    expect(() => modelFromEnv({ EAB_BENCH_PRESET: 'ollama' }, build)).toThrow('EAB_BENCH_MODEL');
    expect(() => modelFromEnv({ EAB_BENCH_PRESET: 'openai', EAB_BENCH_MODEL: 'm' }, build)).toThrow(
      'OPENAI_API_KEY',
    );
    expect(() =>
      modelFromEnv({ EAB_BENCH_PRESET: 'azure', EAB_BENCH_MODEL: 'm', AZURE_OPENAI_API_KEY: 'k' }, build),
    ).toThrow('EAB_BENCH_BASE_URL');
    expect(() => modelFromEnv({ EAB_BENCH_PRESET: 'nope' }, build)).toThrow('unknown EAB_BENCH_PRESET');
    expect(() =>
      modelFromEnv({ EAB_BENCH_PRESET: 'ollama', EAB_BENCH_MODEL: 'm', EAB_BENCH_MAX_TOKENS: '1.5' }, build),
    ).toThrow('EAB_BENCH_MAX_TOKENS');
    expect(() =>
      modelFromEnv(
        { EAB_BENCH_PRESET: 'ollama', EAB_BENCH_MODEL: 'm', EAB_BENCH_BODY: '{"tools":[]}' },
        build,
      ),
    ).toThrow('cannot set "tools"');
    expect(() => modelFromEnv({ EAB_BENCH_PROVIDER: 'x' }, build)).toThrow('unknown EAB_BENCH_PROVIDER');
    expect(() =>
      modelFromEnv({ EAB_BENCH_PRESET: 'ollama', EAB_BENCH_MODEL: 'm', EAB_BENCH_TOOL_MODE: 'json' }, build),
    ).toThrow('EAB_BENCH_TOOL_MODE');
    expect(() =>
      modelFromEnv({ EAB_BENCH_PRESET: 'ollama', EAB_BENCH_MODEL: 'm', EAB_BENCH_HEADERS: '[1]' }, build),
    ).toThrow('EAB_BENCH_HEADERS');
  });
});

describe('agent loop', () => {
  function tools(): AgentTools & { calls: string[] } {
    const calls: string[] = [];
    return {
      calls,
      tools: TOOLS,
      call(name, input) {
        calls.push(`${name} ${JSON.stringify(input)}`);
        return Promise.resolve(name === 'act' ? 'ok' : `Error: unknown tool ${name}`);
      },
    };
  }

  it('runs calls until the model answers, and sums usage', async () => {
    const agent = tools();
    const result = await agentLoop(
      replayModel(
        [
          { name: 'act', input: { target: 'a' } },
          { name: 'act', input: {} },
        ],
        'Saved it.',
      ),
      agent,
      'goal',
    );
    expect(agent.calls).toEqual(['act {"target":"a"}', 'act {}']);
    expect(result).toEqual({
      turns: 3,
      toolCalls: 2,
      invalidCalls: 0,
      inputTokens: 30,
      outputTokens: 6,
      cachedTokens: 0,
      stop: 'end',
      answer: 'Saved it.',
    });
  });

  it('does not run calls with bad arguments, reports unknown usage, and stops at the turn limit', async () => {
    const agent = tools();
    const replies: Reply[] = [
      { text: '', calls: [{ id: 'c1', name: 'act', input: {}, invalid: 'bad JSON' }], stop: 'tools' },
    ];
    const seen: Turn[][] = [];
    const model: ModelClient = {
      describe: { provider: 'test', model: 'm', host: 'h', toolMode: 'native', schema: 'full' },
      next: (_system, turns) => {
        seen.push([...turns]);
        return Promise.resolve(replies[0]!);
      },
    };
    const result = await agentLoop(model, agent, 'goal', { maxTurns: 2 });
    expect(agent.calls).toEqual([]);
    expect(result).toMatchObject({
      turns: 2,
      toolCalls: 2,
      invalidCalls: 2,
      inputTokens: undefined,
      stop: 'max_turns',
    });
    expect(seen[1]?.at(-1)).toEqual({
      role: 'tools',
      results: [{ id: 'c1', name: 'act', text: 'Error: bad JSON', isError: true }],
    });
  });

  it('stops with "time" when the signal aborts, cancelling the request in flight', async () => {
    const agent = tools();
    const timer = new AbortController();
    let calls = 0;
    const model: ModelClient = {
      describe: { provider: 'test', model: 'm', host: 'h', toolMode: 'native', schema: 'full' },
      next: (_system, _turns, _tools, signal) => {
        calls++;
        if (calls === 1) {
          return Promise.resolve({ text: '', calls: [{ id: 'c1', name: 'act', input: {} }], stop: 'tools' });
        }
        return new Promise<Reply>((_resolve, reject) => {
          signal?.addEventListener('abort', () => {
            reject(new Error('aborted'));
          });
          timer.abort();
        });
      },
    };
    const result = await agentLoop(model, agent, 'goal', { signal: timer.signal });
    expect(result).toMatchObject({ turns: 2, toolCalls: 1, stop: 'time' });
    expect(agent.calls).toEqual(['act {}']);
  });

  it('ends with "error" on a model error that is not the time limit, keeping what the run did', async () => {
    const replies: Reply[] = [
      {
        text: '',
        calls: [{ id: 'c1', name: 'act', input: {} }],
        stop: 'tools',
        usage: { input: 5, output: 1, cached: 0 },
      },
    ];
    const model: ModelClient = {
      describe: { provider: 'test', model: 'm', host: 'h', toolMode: 'native', schema: 'full' },
      next: () => {
        const reply = replies.shift();
        return reply ? Promise.resolve(reply) : Promise.reject(new Error('HTTP 400: context length\nmore'));
      },
    };
    let seen: readonly Turn[] = [];
    const result = await agentLoop(model, tools(), 'goal', {
      signal: new AbortController().signal,
      transcript: (turns) => {
        seen = turns;
      },
    });
    expect(result).toMatchObject({
      turns: 2,
      toolCalls: 1,
      inputTokens: 5,
      stop: 'error',
      error: 'HTTP 400: context length',
    });
    expect(seen.map((turn) => turn.role)).toEqual(['user', 'assistant', 'tools']);
  });

  it('counts a run cut short by an error as failed, even when the app ended up right', async () => {
    const replies: Reply[] = [{ text: '', calls: [{ id: 'c1', name: 'act', input: {} }], stop: 'tools' }];
    const model: ModelClient = {
      describe: { provider: 'test', model: 'm', host: 'h', toolMode: 'native', schema: 'full' },
      next: () => {
        const reply = replies.shift();
        return reply ? Promise.resolve(reply) : Promise.reject(new Error('HTTP 429'));
      },
    };
    const driver: Driver = {
      name: 'bridge',
      open: () =>
        Promise.resolve({
          probe: {} as never,
          agent: tools(),
          run: () => Promise.resolve(undefined),
          dispose: () => Promise.resolve(),
        }),
    };
    const task: Task = { id: 't', app: 'app-basic', goal: 'g', verify: () => Promise.resolve(true) };
    const scratch = mkdtempSync(join(tmpdir(), 'eab-loop-'));
    try {
      const run = await attempt(model, driver, task, { scratch });
      expect(run).toMatchObject({ ok: false, stop: 'error', error: 'HTTP 429', turns: 2 });
    } finally {
      rmSync(scratch, { recursive: true, force: true });
    }
  });

  it('reports unknown cached tokens when any reply leaves them out, and hands over the transcript', async () => {
    const replies: Reply[] = [
      {
        text: '',
        calls: [{ id: 'c1', name: 'act', input: {} }],
        stop: 'tools',
        usage: { input: 5, output: 1, cached: 4 },
      },
      { text: 'Done.', calls: [], stop: 'end', usage: { input: 6, output: 1 } },
    ];
    const model: ModelClient = {
      describe: { provider: 'test', model: 'm', host: 'h', toolMode: 'native', schema: 'full' },
      next: () => Promise.resolve(replies.shift()!),
    };
    let seen: readonly Turn[] = [];
    const result = await agentLoop(model, tools(), 'goal', {
      transcript: (turns) => {
        seen = turns;
      },
    });
    expect(result).toMatchObject({ inputTokens: 11, cachedTokens: undefined, answer: 'Done.' });
    expect(seen.map((turn) => turn.role)).toEqual(['user', 'assistant', 'tools', 'assistant']);
  });
});
