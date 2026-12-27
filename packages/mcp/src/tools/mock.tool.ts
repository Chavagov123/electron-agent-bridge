import {
  BridgeError,
  MAX_MOCK_DELAY_MS,
  MockFailureSchema,
  MockResponseSchema,
  type MockRule,
} from '@electron-agent-bridge/core';
import { z } from 'zod';

import { renderLimitations } from '../render/text.js';
import { CompactTarget } from './compact.js';
import { defineTool } from './tool.js';

const invalid = (message: string): BridgeError => new BridgeError('INVALID_PARAMS', message);

export const mockTool = defineTool({
  name: 'mock',
  title: 'Network mocks',
  annotations: { readOnlyHint: false, destructiveHint: false, openWorldHint: false },
  description:
    'Fake the server for page requests: requests matching a URL glob get a fake response or a network error, ' +
    'optionally delayed or only `times` times (test empty, error, slow, offline states). action: add (default), ' +
    'list, remove {id}, clear. Rules cover every page (or target), new ones too, until removed or the session ' +
    'resets; network marks the requests mocked. Main-process and worker requests are not mocked. Returns the rules.',
  inputSchema: {
    action: z.enum(['add', 'list', 'remove', 'clear']).optional(),
    url: z.string().min(1).max(2_000).optional().describe('URL glob, e.g. *api/orders* (whole URL).'),
    method: z.string().min(1).max(16).optional().describe('HTTP method; default any.'),
    resourceType: z
      .string()
      .min(1)
      .max(32)
      .optional()
      .describe('Fetch, XHR, Document, Script, Image…; default any.'),
    target: z.string().optional().describe('Only this page; default every page.'),
    respond: MockResponseSchema.optional().describe(
      'Fake response: {status?: 200, json?: any, body?: text, contentType?, headers?}.',
    ),
    fail: MockFailureSchema.optional().describe('Fail with this network error instead.'),
    delayMs: z.number().int().min(0).max(MAX_MOCK_DELAY_MS).optional(),
    times: z.number().int().min(1).max(10_000).optional().describe('Answer this many requests; default all.'),
    id: z.string().optional().describe('Rule to remove, e.g. m1.'),
  },
  compactSchema: {
    action: z.enum(['add', 'list', 'remove', 'clear']).optional(),
    url: z.string().optional().describe('URL glob.'),
    method: z.string().optional(),
    resourceType: z.string().optional(),
    target: CompactTarget,
    respond: z
      .looseObject({})
      .optional()
      .describe('{status?: 200, json?: any, body?: text, contentType?, headers?}.'),
    fail: z.string().optional().describe('Network error, e.g. connectionRefused, timedOut.'),
    delayMs: z.number().optional(),
    times: z.number().optional(),
    id: z.string().optional().describe('For remove.'),
  },
  async handle(input, context) {
    const client = await context.sessions.current();
    const action = input.action ?? 'add';
    if (action === 'list') {
      const { data, limitations } = await client.call('network.mock.list', {});
      return `${renderRules(data.rules)}${renderLimitations(limitations)}`;
    }
    if (action === 'clear') {
      const { data } = await client.call('network.mock.remove', { all: true });
      return `Removed ${data.removed} mock rule(s); requests reach the network again.`;
    }
    if (action === 'remove') {
      if (input.id === undefined) throw invalid('remove needs id (see action list)');
      await client.call('network.mock.remove', { id: input.id });
      return `Removed mock rule ${input.id}.`;
    }
    if (input.url === undefined) throw invalid('add needs url, a glob such as *api/orders*');
    if ((input.respond === undefined) === (input.fail === undefined)) {
      throw invalid('add needs exactly one of respond (a fake response) or fail (a network error)');
    }
    const { data, limitations } = await client.call('network.mock.add', {
      url: input.url,
      ...(input.method === undefined ? {} : { method: input.method }),
      ...(input.resourceType === undefined ? {} : { resourceType: input.resourceType }),
      ...(input.target === undefined ? {} : { target: input.target }),
      ...(input.respond === undefined ? {} : { respond: input.respond }),
      ...(input.fail === undefined ? {} : { fail: input.fail }),
      ...(input.delayMs === undefined ? {} : { delayMs: input.delayMs }),
      ...(input.times === undefined ? {} : { times: input.times }),
    });
    return `Added ${renderRule(data.rule)}${renderLimitations(limitations)}`;
  },
});

function renderRules(rules: readonly MockRule[]): string {
  if (rules.length === 0) return 'No mock rules: every request reaches the network.';
  return `${rules.length} mock rule(s), newest first (the first that matches answers):\n${rules.map(renderRule).join('\n')}`;
}

/** One line per rule, e.g. `m1: GET *api/orders* → 200 application/json (26 B), delay 500 ms, used 1 of 3`. */
export function renderRule(rule: MockRule): string {
  const answer =
    rule.respond === undefined
      ? `fail ${rule.fail ?? 'failed'}`
      : `${rule.respond.status}${rule.respond.contentType === '' ? '' : ` ${rule.respond.contentType.split(';')[0] ?? ''}`} (${rule.respond.bytes} B)`;
  const details = [
    rule.resourceType === undefined ? undefined : `type ${rule.resourceType}`,
    rule.delayMs === undefined ? undefined : `delay ${rule.delayMs} ms`,
    rule.times === undefined ? `used ${rule.hits}` : `used ${rule.hits} of ${rule.times}`,
    rule.target === undefined ? undefined : `page ${rule.target}`,
  ].filter((detail) => detail !== undefined);
  return `${rule.id}: ${rule.method ?? 'any'} ${rule.url} → ${answer}, ${details.join(', ')}`;
}
