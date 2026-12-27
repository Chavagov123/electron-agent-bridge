import { z } from 'zod';

import { TargetSelectorSchema } from '../../model/locator.js';
import type { MethodDef } from '../method-def.js';

/** Largest fake response body, in characters (a JSON body counts once serialised). */
export const MOCK_BODY_CHARS = 1024 * 1024;
/** Rules alive at once. */
export const MAX_MOCK_RULES = 100;
/** Longest delay before a rule answers. */
export const MAX_MOCK_DELAY_MS = 30_000;

/** Network errors a rule can fail a request with (CDP `Network.ErrorReason`). */
export const MOCK_FAILURES = [
  'failed',
  'aborted',
  'timedOut',
  'accessDenied',
  'connectionClosed',
  'connectionReset',
  'connectionRefused',
  'connectionAborted',
  'connectionFailed',
  'nameNotResolved',
  'internetDisconnected',
  'addressUnreachable',
  'blockedByClient',
] as const;
export const MockFailureSchema = z.enum(MOCK_FAILURES);
export type MockFailure = z.infer<typeof MockFailureSchema>;

/** A fake response: status, headers and a text or JSON body. */
export const MockResponseSchema = z
  .strictObject({
    /** Default 200. */
    status: z.number().int().min(100).max(599).optional(),
    headers: z
      .record(z.string().min(1).max(256), z.string().max(8_000))
      .refine((headers) => Object.keys(headers).length <= 50, { error: 'at most 50 headers' })
      .optional(),
    /** Default: application/json for `json`, text/plain for `body`. */
    contentType: z.string().max(256).optional(),
    body: z.string().max(MOCK_BODY_CHARS).optional(),
    /** Any JSON value, sent serialised. */
    json: z.unknown().optional(),
  })
  .refine((response) => response.body === undefined || response.json === undefined, {
    error: 'pass body or json, not both',
  });
export type MockResponse = z.infer<typeof MockResponseSchema>;

/** What a rule matches and does, without the page it is limited to (flows reuse it). */
export const MOCK_RULE_SHAPE = {
  /** URL glob (`*` any run, `?` one character), matched against the whole URL. */
  url: z.string().min(1).max(2_000),
  /** HTTP method, any case; default any. */
  method: z.string().min(1).max(16).optional(),
  /** CDP resource type (Fetch, XHR, Document, Script, Image…), any case; default any. */
  resourceType: z.string().min(1).max(32).optional(),
  respond: MockResponseSchema.optional(),
  fail: MockFailureSchema.optional(),
  delayMs: z.number().int().min(0).max(MAX_MOCK_DELAY_MS).optional(),
  /** Answer this many requests, then stop matching; default every request. */
  times: z.number().int().min(1).max(10_000).optional(),
};

/** A rule either responds or fails. */
export function hasOneAnswer(rule: { respond?: unknown; fail?: unknown }): boolean {
  return (rule.respond === undefined) !== (rule.fail === undefined);
}

export const MockAddParamsSchema = z
  .object({
    ...MOCK_RULE_SHAPE,
    /** Only this page; default every page, new ones included. */
    target: TargetSelectorSchema,
  })
  .refine(hasOneAnswer, { error: 'pass exactly one of respond or fail' });
export type MockAddParams = z.infer<typeof MockAddParamsSchema>;

/** A rule as listed: what it matches, what it does and how often it fired. */
export const MockRuleSchema = z.object({
  id: z.string(),
  url: z.string(),
  method: z.string().optional(),
  resourceType: z.string().optional(),
  /** Target id the rule is limited to. */
  target: z.string().optional(),
  respond: z
    .object({ status: z.number().int(), contentType: z.string(), bytes: z.number().int() })
    .optional(),
  fail: MockFailureSchema.optional(),
  delayMs: z.number().int().optional(),
  times: z.number().int().optional(),
  /** Requests answered so far. */
  hits: z.number().int(),
});
export type MockRule = z.infer<typeof MockRuleSchema>;

/**
 * Network mocking (protocol 1.3): answer matching page requests with a fake response or a network
 * error, through CDP `Fetch` on each page. Rules live until removed, the session resets or the
 * controller disconnects; requests they answer are marked `mocked` in `network.query`.
 */
export const mockMethods = {
  'network.mock.add': {
    params: MockAddParamsSchema,
    data: z.object({ rule: MockRuleSchema }),
    capability: 'interact',
  },
  'network.mock.list': {
    params: z.object({}),
    data: z.object({ rules: z.array(MockRuleSchema) }),
    capability: 'interact',
  },
  /** Remove one rule by id, or every rule with `all`. */
  'network.mock.remove': {
    params: z
      .object({ id: z.string().min(1).max(32).optional(), all: z.literal(true).optional() })
      .refine((params) => (params.id === undefined) !== (params.all === undefined), {
        error: 'pass exactly one of id or all',
      }),
    data: z.object({ removed: z.number().int() }),
    capability: 'interact',
  },
} as const satisfies Record<string, MethodDef>;
