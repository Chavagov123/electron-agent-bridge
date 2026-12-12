/** Claude through Anthropic's API (the official SDK). Credentials: `ant auth login` or ANTHROPIC_API_KEY. */
import Anthropic from '@anthropic-ai/sdk';

import type { ModelClient, Reply, Stop, Turn } from './model.js';

/** The part of the SDK client used here (a fake in tests). */
export interface MessagesApi {
  messages: {
    create(
      params: Anthropic.MessageCreateParamsNonStreaming,
      options?: { signal?: AbortSignal },
    ): Promise<Anthropic.Message>;
  };
}

const MAX_TOKENS = 16_000;

export function anthropicClient(model: string, api: MessagesApi = new Anthropic()): ModelClient {
  return {
    describe: { provider: 'anthropic', model, host: 'api.anthropic.com', toolMode: 'native', schema: 'full' },
    async next(system, turns, tools, signal): Promise<Reply> {
      const response = await api.messages.create(
        {
          model,
          max_tokens: MAX_TOKENS,
          system,
          // Cache the tool list and system prompt, as agent hosts do: they are the same on every turn.
          tools: tools.map((tool, index) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.input_schema as Anthropic.Tool.InputSchema,
            ...(index === tools.length - 1 ? { cache_control: { type: 'ephemeral' as const } } : {}),
          })),
          messages: turns.map(toMessage),
        },
        signal === undefined ? undefined : { signal },
      );
      const text = response.content
        .filter((block): block is Anthropic.TextBlock => block.type === 'text')
        .map((block) => block.text)
        .join('\n');
      const calls = response.content
        .filter((block): block is Anthropic.ToolUseBlock => block.type === 'tool_use')
        .map((block) => ({ id: block.id, name: block.name, input: block.input as Record<string, unknown> }));
      const usage = response.usage;
      return {
        text,
        calls,
        stop: stopOf(response.stop_reason),
        usage: {
          input:
            usage.input_tokens +
            (usage.cache_read_input_tokens ?? 0) +
            (usage.cache_creation_input_tokens ?? 0),
          output: usage.output_tokens,
          cached: usage.cache_read_input_tokens ?? 0,
        },
        // Sent back unchanged in the next request, so no block of the reply is lost.
        raw: response.content,
      };
    },
  };
}

function toMessage(turn: Turn): Anthropic.MessageParam {
  switch (turn.role) {
    case 'user':
      return { role: 'user', content: turn.text };
    case 'assistant':
      return {
        role: 'assistant',
        content: (turn.raw as Anthropic.ContentBlockParam[] | undefined) ?? [
          ...(turn.text === '' ? [] : [{ type: 'text' as const, text: turn.text }]),
          ...turn.calls.map((call) => ({
            type: 'tool_use' as const,
            id: call.id,
            name: call.name,
            input: call.input,
          })),
        ],
      };
    case 'tools':
      return {
        role: 'user',
        content: turn.results.map((result) => ({
          type: 'tool_result' as const,
          tool_use_id: result.id,
          content: result.text,
          ...(result.isError ? { is_error: true } : {}),
        })),
      };
  }
}

function stopOf(reason: Anthropic.Message['stop_reason']): Stop {
  if (reason === 'tool_use') return 'tools';
  if (reason === 'end_turn' || reason === 'stop_sequence') return 'end';
  if (reason === 'max_tokens') return 'length';
  return 'other';
}
