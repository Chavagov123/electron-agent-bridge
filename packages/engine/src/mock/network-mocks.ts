import {
  BridgeError,
  MAX_MOCK_RULES,
  globMatcher,
  type MockAddParams,
  type MockRule,
} from '@electron-agent-bridge/core';
import { z } from 'zod';

import type { CdpTransport, Disposable } from '../ports/cdp-transport.js';
import type { Clock } from '../ports/clock.js';
import {
  ANSWERABLE_TYPES,
  answerable,
  answerOf,
  byteLength,
  capitalised,
  headerOf,
  headerValue,
  preflightHeaders,
  withCors,
  type Answer,
  type Header,
} from './mock-answer.js';

/** How long `add` waits for pages to confirm the new interception (a page before its first load may never). */
const ENABLE_WAIT_MS = 1_000;

const RequestPaused = z.object({
  requestId: z.string(),
  request: z.object({
    url: z.string(),
    method: z.string(),
    headers: z.record(z.string(), z.unknown()).optional(),
  }),
  resourceType: z.string().optional(),
  networkId: z.string().optional(),
});
type Paused = z.infer<typeof RequestPaused>;

interface Rule {
  readonly info: Omit<MockRule, 'hits'>;
  hits: number;
  readonly url: (text: string) => boolean;
  readonly answer: Answer;
}

interface Page {
  readonly targetId: string;
  readonly transport: CdpTransport;
  readonly subscriptions: Disposable[];
  /** The interception last asked of this page's session (JSON of its patterns; `[]` = off). */
  applied: string;
}

export interface NetworkMocksOptions {
  readonly clock: Clock;
  /** Marks the requests rules answered (`requestId`: the CDP `Network` id). */
  readonly network?: { markMocked(targetId: string, requestId: string, ruleId: string): void };
}

/**
 * Network mocking (protocol 1.3): rules that answer matching page requests with a fake response or a
 * network error. Interception (CDP `Fetch`, request stage) is on only for the URL patterns of live rules,
 * and only on pages they apply to; with no rules, no page pauses any request. New pages and re-attached
 * sessions get the current rules. Newest rule first; a request no rule answers continues unchanged.
 * Cross-origin answers get CORS headers for the page's origin, and preflights for mocked requests are
 * answered too, so a page's `fetch` accepts the fake response as it would the server's.
 */
export class NetworkMocks {
  readonly #options: NetworkMocksOptions;
  readonly #pages = new Map<string, Page>();
  #rules: Rule[] = [];
  #next = 1;

  constructor(options: NetworkMocksOptions) {
    this.#options = options;
  }

  /** Follow one page for its whole life; dispose when it is gone. */
  watch(targetId: string, transport: CdpTransport): Disposable {
    this.#pages.get(targetId)?.subscriptions.forEach((subscription) => {
      subscription.dispose();
    });
    const page: Page = { targetId, transport, subscriptions: [], applied: '[]' };
    page.subscriptions.push(
      transport.onEvent((event) => {
        if (event.sessionId !== undefined || event.method !== 'Fetch.requestPaused') return;
        const parsed = RequestPaused.safeParse(event.params);
        if (parsed.success) void this.#paused(page, parsed.data);
      }),
      // A fresh CDP session has no interception: set it up again.
      transport.onAttach(() => {
        page.applied = '[]';
        void this.#apply(page, 'post');
      }),
    );
    this.#pages.set(targetId, page);
    // Before its first navigation a page must not be awaited (ADR-0002): post only.
    if (transport.attached) void this.#apply(page, 'post');
    return {
      dispose: () => {
        for (const subscription of page.subscriptions) subscription.dispose();
        if (this.#pages.get(targetId) === page) this.#pages.delete(targetId);
      },
    };
  }

  /** Add a rule (newest first); `targetId`: the resolved page it is limited to. */
  async add(params: MockAddParams, targetId?: string): Promise<MockRule> {
    if (this.#rules.length >= MAX_MOCK_RULES) {
      throw new BridgeError('BUDGET_EXCEEDED', `at most ${MAX_MOCK_RULES} mock rules at once`, {
        hint: 'Remove rules you no longer need (network.mock.remove).',
      });
    }
    if (
      params.respond !== undefined &&
      params.resourceType !== undefined &&
      !answerable(params.resourceType)
    ) {
      throw new BridgeError(
        'INVALID_PARAMS',
        `a rule cannot answer ${params.resourceType} requests with a response; it can fail them`,
        { hint: `Fake responses are for data and assets: ${[...ANSWERABLE_TYPES].join(', ')}.` },
      );
    }
    const answer = answerOf(params);
    const id = `m${this.#next++}`;
    const info: Omit<MockRule, 'hits'> = {
      id,
      url: params.url,
      ...(params.method === undefined ? {} : { method: params.method.toUpperCase() }),
      ...(params.resourceType === undefined ? {} : { resourceType: params.resourceType }),
      ...(targetId === undefined ? {} : { target: targetId }),
      ...(answer.kind === 'respond'
        ? {
            respond: {
              status: answer.status,
              contentType: headerValue(answer.headers, 'content-type') ?? '',
              bytes: byteLength(answer.body),
            },
          }
        : { fail: answer.reason }),
      ...(params.delayMs === undefined ? {} : { delayMs: params.delayMs }),
      ...(params.times === undefined ? {} : { times: params.times }),
    };
    const rule: Rule = { info, hits: 0, url: globMatcher(params.url), answer };
    this.#rules.unshift(rule);
    await this.#applyAll();
    return listed(rule);
  }

  list(): MockRule[] {
    return this.#rules.map(listed);
  }

  /** Remove one rule; NOT_FOUND for an unknown id. */
  async remove(id: string): Promise<number> {
    const before = this.#rules.length;
    this.#rules = this.#rules.filter((rule) => rule.info.id !== id);
    if (this.#rules.length === before) {
      const ids = this.#rules.map((rule) => rule.info.id).join(', ');
      throw new BridgeError('NOT_FOUND', `no mock rule ${id}`, {
        hint: ids === '' ? 'There are no rules.' : `Rules: ${ids}.`,
      });
    }
    await this.#applyAll();
    return 1;
  }

  /** Remove every rule (session reset, controller gone); returns how many there were. */
  async clear(): Promise<number> {
    const removed = this.#rules.length;
    this.#rules = [];
    await this.#applyAll();
    return removed;
  }

  get size(): number {
    return this.#rules.length;
  }

  /** Ask every attached page for its interception and wait (briefly) until they confirm. */
  async #applyAll(): Promise<void> {
    const pending = [...this.#pages.values()]
      .filter((page) => page.transport.attached)
      .map((page) => this.#apply(page, 'send'));
    await Promise.race([Promise.all(pending), this.#options.clock.sleep(ENABLE_WAIT_MS)]);
  }

  async #apply(page: Page, how: 'post' | 'send'): Promise<void> {
    const urls = [
      ...new Set(
        this.#rules
          .filter((rule) => live(rule) && appliesTo(rule, page.targetId))
          .map((rule) => rule.info.url),
      ),
    ];
    const patterns = urls.map((url) => ({
      urlPattern: url.replaceAll('\\', '\\\\'),
      requestStage: 'Request',
    }));
    const applied = JSON.stringify(patterns);
    if (applied === page.applied) return;
    page.applied = applied;
    const [method, params] = patterns.length === 0 ? ['Fetch.disable', {}] : ['Fetch.enable', { patterns }];
    if (how === 'post') {
      page.transport.post(method, params);
      return;
    }
    await page.transport.send(method, params).catch(() => {
      // Not set up (the page is loading or going away): the next change or re-attach asks again.
      if (page.applied === applied) page.applied = 'unknown';
    });
  }

  /** Answer one paused request; never leaves it paused (that would hang the page's request). */
  async #paused(page: Page, paused: Paused): Promise<void> {
    const { transport, targetId } = page;
    const proceed = (): Promise<unknown> =>
      transport.send('Fetch.continueRequest', { requestId: paused.requestId }).catch(() => undefined);
    try {
      const origin = headerOf(paused.request.headers, 'origin');
      const preflightFor = headerOf(paused.request.headers, 'access-control-request-method');
      if (paused.request.method.toUpperCase() === 'OPTIONS' && preflightFor !== undefined) {
        const rule = this.#match(targetId, paused, preflightFor);
        if (rule === undefined || rule.answer.kind === 'fail') {
          await proceed();
          return;
        }
        const requested = headerOf(paused.request.headers, 'access-control-request-headers');
        await fulfill(transport, paused.requestId, {
          status: 204,
          headers: preflightHeaders(origin, preflightFor, requested),
          body: '',
        });
        return;
      }
      const rule = this.#match(targetId, paused, paused.request.method);
      if (rule === undefined) {
        await proceed();
        return;
      }
      rule.hits++;
      if (paused.networkId !== undefined)
        this.#options.network?.markMocked(targetId, paused.networkId, rule.info.id);
      if (!live(rule)) void this.#applyAll();
      if (rule.info.delayMs !== undefined && rule.info.delayMs > 0)
        await this.#options.clock.sleep(rule.info.delayMs);
      const { answer } = rule;
      if (answer.kind === 'fail') {
        await transport
          .send('Fetch.failRequest', { requestId: paused.requestId, errorReason: capitalised(answer.reason) })
          .catch(() => undefined);
      } else {
        await fulfill(transport, paused.requestId, { ...answer, headers: withCors(answer.headers, origin) });
      }
    } catch {
      await proceed();
    }
  }

  #match(targetId: string, paused: Paused, method: string): Rule | undefined {
    const upper = method.toUpperCase();
    const type = paused.resourceType?.toLowerCase();
    const preflight = paused.request.method.toUpperCase() === 'OPTIONS' && upper !== 'OPTIONS';
    return this.#rules.find(
      (rule) =>
        live(rule) &&
        appliesTo(rule, targetId) &&
        rule.url(paused.request.url) &&
        (rule.info.method === undefined || rule.info.method === upper) &&
        // A preflight's own type is `Preflight`: the rule's type is about the request it clears.
        (preflight ||
          rule.info.resourceType === undefined ||
          rule.info.resourceType.toLowerCase() === type) &&
        // Never a fake page, script or worker: that would run code in the app (docs/adr/0013).
        (preflight || rule.answer.kind === 'fail' || (type !== undefined && answerable(type))),
    );
  }
}

/** Answer a paused request; an answer the page no longer takes (the request is gone) is dropped. */
function fulfill(
  transport: CdpTransport,
  requestId: string,
  response: { readonly status: number; readonly headers: readonly Header[]; readonly body: string },
): Promise<unknown> {
  return transport
    .send('Fetch.fulfillRequest', {
      requestId,
      responseCode: response.status,
      responseHeaders: response.headers,
      ...(response.body === '' ? {} : { body: response.body }),
    })
    .catch(() => undefined);
}

function listed(rule: Rule): MockRule {
  return { ...rule.info, hits: rule.hits };
}

function live(rule: Rule): boolean {
  return rule.info.times === undefined || rule.hits < rule.info.times;
}

function appliesTo(rule: Rule, targetId: string): boolean {
  return rule.info.target === undefined || rule.info.target === targetId;
}
