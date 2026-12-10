/**
 * Which model the LLM benchmark uses, from the environment. Claude (Anthropic) by default; any
 * OpenAI-compatible server with EAB_BENCH_PROVIDER=openai-compatible, most easily through a preset:
 *
 *   EAB_BENCH_PRESET=ollama EAB_BENCH_MODEL=qwen2.5:3b          # local, free
 *   EAB_BENCH_PRESET=openai EAB_BENCH_MODEL=<model>              # key in OPENAI_API_KEY
 *   EAB_BENCH_PROVIDER=openai-compatible EAB_BENCH_BASE_URL=http://host:port/v1 EAB_BENCH_MODEL=<model>
 *
 * Keys are read from the environment only, and never written to results.
 */
import { anthropicClient } from './anthropic.js';
import type { ModelClient } from './model.js';
import { openAiCompatibleClient, type OpenAiCompatibleOptions } from './openai-compatible.js';
import type { SchemaMode } from './schema.js';

export interface Preset {
  /** Empty when the endpoint is the user's own (Azure): EAB_BENCH_BASE_URL is then required. */
  readonly baseURL: string;
  /** The variable holding the key; undefined for local servers that need none. */
  readonly keyEnv?: string;
  readonly authHeader?: string;
  readonly schema: SchemaMode;
  readonly maxTokensField?: 'max_tokens' | 'max_completion_tokens';
  /** Output cap per reply; local presets keep it small, since their context is often only a few thousand tokens. */
  readonly maxTokens?: number;
}

const LOCAL_MAX_TOKENS = 1024;

/** Conveniences only: any setting can be overridden, and any other compatible server works through BASE_URL. */
export const PRESETS: Readonly<Record<string, Preset>> = {
  openai: {
    baseURL: 'https://api.openai.com/v1',
    keyEnv: 'OPENAI_API_KEY',
    schema: 'full',
    maxTokensField: 'max_completion_tokens',
  },
  // e.g. https://<resource>.openai.azure.com/openai/v1
  azure: {
    baseURL: '',
    keyEnv: 'AZURE_OPENAI_API_KEY',
    authHeader: 'api-key',
    schema: 'full',
    maxTokensField: 'max_completion_tokens',
  },
  gemini: {
    baseURL: 'https://generativelanguage.googleapis.com/v1beta/openai',
    keyEnv: 'GEMINI_API_KEY',
    schema: 'basic',
  },
  mistral: { baseURL: 'https://api.mistral.ai/v1', keyEnv: 'MISTRAL_API_KEY', schema: 'full' },
  groq: { baseURL: 'https://api.groq.com/openai/v1', keyEnv: 'GROQ_API_KEY', schema: 'full' },
  together: { baseURL: 'https://api.together.xyz/v1', keyEnv: 'TOGETHER_API_KEY', schema: 'full' },
  deepseek: { baseURL: 'https://api.deepseek.com/v1', keyEnv: 'DEEPSEEK_API_KEY', schema: 'full' },
  openrouter: { baseURL: 'https://openrouter.ai/api/v1', keyEnv: 'OPENROUTER_API_KEY', schema: 'full' },
  ollama: { baseURL: 'http://127.0.0.1:11434/v1', schema: 'basic', maxTokens: LOCAL_MAX_TOKENS },
  vllm: { baseURL: 'http://127.0.0.1:8000/v1', schema: 'basic', maxTokens: LOCAL_MAX_TOKENS },
  lmstudio: { baseURL: 'http://127.0.0.1:1234/v1', schema: 'basic', maxTokens: LOCAL_MAX_TOKENS },
  llamacpp: { baseURL: 'http://127.0.0.1:8080/v1', schema: 'basic', maxTokens: LOCAL_MAX_TOKENS },
};

export const DEFAULT_CLAUDE_MODEL = 'claude-haiku-5-5';

type Env = Readonly<Record<string, string | undefined>>;

/** The model client the environment asks for; throws a clear error for a missing model, URL or key. */
export function modelFromEnv(env: Env, build = { anthropicClient, openAiCompatibleClient }): ModelClient {
  const presetName = env['EAB_BENCH_PRESET'];
  const preset = presetOf(presetName);
  const provider = env['EAB_BENCH_PROVIDER'] ?? (preset ? 'openai-compatible' : 'anthropic');
  if (provider === 'anthropic') return build.anthropicClient(env['EAB_BENCH_MODEL'] ?? DEFAULT_CLAUDE_MODEL);
  if (provider !== 'openai-compatible') {
    throw new Error(`unknown EAB_BENCH_PROVIDER "${provider}"; use anthropic or openai-compatible`);
  }
  return build.openAiCompatibleClient(openAiOptions(env, preset, presetName));
}

function presetOf(name: string | undefined): Preset | undefined {
  if (name === undefined) return undefined;
  const preset = PRESETS[name];
  if (preset === undefined) {
    throw new Error(`unknown EAB_BENCH_PRESET "${name}"; one of: ${Object.keys(PRESETS).join(', ')}`);
  }
  return preset;
}

function openAiOptions(
  env: Env,
  preset: Preset | undefined,
  presetName: string | undefined,
): OpenAiCompatibleOptions {
  const model = required(env['EAB_BENCH_MODEL'], 'EAB_BENCH_MODEL is required for this provider');
  const baseURL = required(
    env['EAB_BENCH_BASE_URL'] ?? preset?.baseURL,
    'EAB_BENCH_BASE_URL is required (e.g. http://127.0.0.1:11434/v1)',
  );
  const keyEnv = env['EAB_BENCH_API_KEY_ENV'] ?? preset?.keyEnv;
  const apiKey =
    keyEnv === undefined
      ? undefined
      : required(env[keyEnv], `${keyEnv} is not set (the API key for ${presetName ?? baseURL})`);
  return {
    baseURL,
    model,
    ...(apiKey === undefined ? {} : { apiKey }),
    ...(preset?.authHeader === undefined ? {} : { authHeader: preset.authHeader }),
    headers: headersFrom(env['EAB_BENCH_HEADERS']),
    body: bodyFrom(env['EAB_BENCH_BODY']),
    schema: oneOf(env['EAB_BENCH_SCHEMA'] ?? preset?.schema ?? 'full', ['full', 'basic'], 'EAB_BENCH_SCHEMA'),
    toolMode: oneOf(env['EAB_BENCH_TOOL_MODE'] ?? 'native', ['native', 'prompted'], 'EAB_BENCH_TOOL_MODE'),
    provider: presetName ?? 'openai-compatible',
    ...maxTokensOf(env['EAB_BENCH_MAX_TOKENS'], preset),
  };
}

function maxTokensOf(
  value: string | undefined,
  preset: Preset | undefined,
): Pick<OpenAiCompatibleOptions, 'maxTokens' | 'maxTokensField'> {
  const maxTokens = value === undefined || value === '' ? preset?.maxTokens : Number(value);
  if (maxTokens !== undefined && !(Number.isInteger(maxTokens) && maxTokens > 0)) {
    throw new Error(`EAB_BENCH_MAX_TOKENS must be a positive whole number, not "${value ?? ''}"`);
  }
  return {
    ...(maxTokens === undefined ? {} : { maxTokens }),
    ...(preset?.maxTokensField === undefined ? {} : { maxTokensField: preset.maxTokensField }),
  };
}

function required(value: string | undefined, message: string): string {
  if (value === undefined || value === '') throw new Error(message);
  return value;
}

function oneOf<T extends string>(value: string, allowed: readonly T[], name: string): T {
  if (!(allowed as readonly string[]).includes(value)) {
    throw new Error(`${name} must be one of ${allowed.join(', ')}, not "${value}"`);
  }
  return value as T;
}

/** Extra request fields; the conversation and tools stay the benchmark's own. */
function bodyFrom(json: string | undefined): Record<string, unknown> {
  const body = jsonObject(json, 'EAB_BENCH_BODY must be a JSON object of request fields');
  for (const reserved of ['model', 'messages', 'tools']) {
    if (reserved in body) throw new Error(`EAB_BENCH_BODY cannot set "${reserved}"`);
  }
  return body;
}

function jsonObject(json: string | undefined, message: string): Record<string, unknown> {
  if (json === undefined || json === '') return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new Error(message);
  }
  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error(message);
  return parsed as Record<string, unknown>;
}

function headersFrom(json: string | undefined): Record<string, string> {
  const parsed = jsonObject(json, 'EAB_BENCH_HEADERS must be a JSON object of header names to values');
  return Object.fromEntries(Object.entries(parsed).map(([name, value]) => [name, String(value)]));
}
