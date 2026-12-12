/**
 * What the LLM benchmark's agent loop needs from a model, whatever serves it: Claude through Anthropic's
 * API, or any server speaking the OpenAI-compatible Chat Completions protocol (OpenAI, Azure, Gemini,
 * Mistral, Groq, OpenRouter, and local servers such as Ollama, vLLM, LM Studio or llama.cpp).
 */

/** A tool the model may call: the drivers' own definitions (JSON Schema input). */
export interface ToolSpec {
  readonly name: string;
  readonly description: string;
  readonly input_schema: Record<string, unknown>;
}

/** A tool call the model asked for. `invalid` explains arguments that could not be parsed. */
export interface ToolCall {
  readonly id: string;
  readonly name: string;
  readonly input: Record<string, unknown>;
  readonly invalid?: string;
}

export interface ToolResult {
  readonly id: string;
  readonly name: string;
  readonly text: string;
  readonly isError: boolean;
}

/** One turn of the conversation, in a form every adapter can translate. */
export type Turn =
  | { readonly role: 'user'; readonly text: string }
  | {
      readonly role: 'assistant';
      readonly text: string;
      readonly calls: readonly ToolCall[];
      /** The provider's own reply, sent back as is by the adapter that produced it. */
      readonly raw?: unknown;
    }
  | { readonly role: 'tools'; readonly results: readonly ToolResult[] };

/** Why the model stopped: it called tools, finished, ran out of output tokens, or something else. */
export type Stop = 'tools' | 'end' | 'length' | 'other';

export interface Reply {
  readonly text: string;
  readonly calls: readonly ToolCall[];
  readonly stop: Stop;
  /** Token counts, when the server reports them (some local servers do not). */
  readonly usage?: {
    readonly input: number;
    readonly output: number;
    /** Input tokens served from the provider's prompt cache (billed far lower); unset when not reported. */
    readonly cached?: number;
  };
  readonly raw?: unknown;
}

export interface ModelClient {
  /** For results: provider, model, where it runs (host only), how tools are offered. */
  readonly describe: {
    readonly provider: string;
    readonly model: string;
    readonly host: string;
    readonly toolMode: 'native' | 'prompted';
    readonly schema: 'full' | 'basic';
  };
  /** `signal` aborts the request when the attempt's time limit runs out. */
  next(
    system: string,
    turns: readonly Turn[],
    tools: readonly ToolSpec[],
    signal?: AbortSignal,
  ): Promise<Reply>;
}
