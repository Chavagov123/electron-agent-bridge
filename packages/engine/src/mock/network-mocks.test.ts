import {
  BridgeError,
  MAX_MOCK_RULES,
  MOCK_BODY_CHARS,
  type MockAddParams,
} from '@electron-agent-bridge/core';
import { describe, expect, it } from 'vitest';

import { FakeCdpTransport } from '../testing/fake-cdp-transport.js';
import { FakeClock } from '../testing/fake-clock.js';
import { NetworkMocks } from './network-mocks.js';

function page(): FakeCdpTransport {
  return new FakeCdpTransport()
    .handle('Fetch.enable', () => ({}))
    .handle('Fetch.disable', () => ({}))
    .handle('Fetch.continueRequest', () => ({}))
    .handle('Fetch.fulfillRequest', () => ({}))
    .handle('Fetch.failRequest', () => ({}));
}

function setup() {
  const clock = new FakeClock();
  const mocked: [string, string, string][] = [];
  const mocks = new NetworkMocks({
    clock,
    network: { markMocked: (targetId, requestId, ruleId) => mocked.push([targetId, requestId, ruleId]) },
  });
  return { clock, mocked, mocks };
}

let nextRequest = 1;
function pause(
  transport: FakeCdpTransport,
  request: { url: string; method?: string; headers?: Record<string, string> },
  resourceType = 'Fetch',
): string {
  const requestId = `interception-${nextRequest++}`;
  transport.emit({
    method: 'Fetch.requestPaused',
    params: {
      requestId,
      request: { method: 'GET', headers: {}, ...request },
      resourceType,
      networkId: `net-${requestId}`,
    },
  });
  return requestId;
}

/** Let the async answer to a paused request finish. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

const answers = (transport: FakeCdpTransport) =>
  transport.calls.filter((call) => /^Fetch\.(continue|fulfill|fail)/.test(call.method));
const interception = (transport: FakeCdpTransport) =>
  transport.calls.filter((call) => call.method === 'Fetch.enable' || call.method === 'Fetch.disable');
const decoded = (params: object | undefined) =>
  new TextDecoder().decode(Uint8Array.from(atob((params as { body: string }).body), (c) => c.charCodeAt(0)));

const ORDERS: MockAddParams = { url: '*/api/orders*', respond: { json: [{ id: 1, name: 'Grâce' }] } };

describe('NetworkMocks', () => {
  it('never answers a page, script or worker with a fake response (it would run code), but can fail one', async () => {
    const { mocks, mocked } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    await mocks.add({ url: '*', respond: { body: 'alert(1)' } });
    const script = pause(transport, { url: 'https://app.test/app.js' }, 'Script');
    const document = pause(transport, { url: 'https://app.test/' }, 'Document');
    const worker = pause(transport, { url: 'https://app.test/w.js' }, 'Other');
    const image = pause(transport, { url: 'https://app.test/logo.png' }, 'Image');
    await settle();
    expect(
      answers(transport).map((call) => [call.method, (call.params as { requestId: string }).requestId]),
    ).toEqual([
      ['Fetch.continueRequest', script],
      ['Fetch.continueRequest', document],
      ['Fetch.continueRequest', worker],
      ['Fetch.fulfillRequest', image],
    ]);
    expect(mocked).toHaveLength(1);
    await expect(
      mocks.add({ url: '*', resourceType: 'Script', respond: { body: 'x' } }),
    ).rejects.toMatchObject({
      code: 'INVALID_PARAMS',
    });
    await mocks.add({ url: '*.js', resourceType: 'Script', fail: 'blockedByClient' });
    const blocked = pause(transport, { url: 'https://app.test/app.js' }, 'Script');
    await settle();
    expect(answers(transport).at(-1)).toMatchObject({
      method: 'Fetch.failRequest',
      params: { requestId: blocked, errorReason: 'BlockedByClient' },
    });
  });

  it('pauses nothing while there are no rules', () => {
    const { mocks } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    expect(transport.calls).toEqual([]);
  });

  it('intercepts only the URL patterns of live rules, on every page, new ones included', async () => {
    const { mocks } = setup();
    const first = page();
    mocks.watch('wc1', first);
    const rule = await mocks.add(ORDERS);
    expect(rule).toMatchObject({ id: 'm1', url: '*/api/orders*', hits: 0 });
    expect(rule.respond).toEqual({ status: 200, contentType: 'application/json; charset=utf-8', bytes: 26 });
    expect(interception(first)).toEqual([
      {
        method: 'Fetch.enable',
        params: { patterns: [{ urlPattern: '*/api/orders*', requestStage: 'Request' }] },
        posted: false,
      },
    ]);
    const later = page();
    mocks.watch('wc2', later);
    expect(interception(later)).toEqual([
      { method: 'Fetch.enable', params: expect.anything() as object, posted: true },
    ]);
  });

  it('answers a matching request with the fake response and marks it as mocked', async () => {
    const { mocks, mocked } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    await mocks.add({ ...ORDERS, respond: { ...ORDERS.respond, status: 201, headers: { 'X-Mock': 'yes' } } });
    const id = pause(transport, { url: 'http://127.0.0.1:9/api/orders?page=2' });
    await settle();
    const [answer] = answers(transport);
    expect(answer?.method).toBe('Fetch.fulfillRequest');
    expect(answer?.params).toMatchObject({
      requestId: id,
      responseCode: 201,
      responseHeaders: [
        { name: 'X-Mock', value: 'yes' },
        { name: 'Content-Type', value: 'application/json; charset=utf-8' },
      ],
    });
    expect(decoded(answer?.params)).toBe('[{"id":1,"name":"Grâce"}]');
    expect(mocked).toEqual([['wc1', `net-${id}`, 'm1']]);
    expect(mocks.list()[0]?.hits).toBe(1);
  });

  it('lets requests through that the rule does not match (method, type, URL)', async () => {
    const { mocks } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    await mocks.add({ ...ORDERS, method: 'post', resourceType: 'xhr' });
    pause(transport, { url: 'http://x/api/orders', method: 'GET' }, 'XHR');
    pause(transport, { url: 'http://x/api/orders', method: 'POST' }, 'Fetch');
    pause(transport, { url: 'http://x/api/customers', method: 'POST' }, 'XHR');
    pause(transport, { url: 'http://x/api/orders', method: 'POST' }, 'XHR');
    await settle();
    expect(answers(transport).map((call) => call.method)).toEqual([
      'Fetch.continueRequest',
      'Fetch.continueRequest',
      'Fetch.continueRequest',
      'Fetch.fulfillRequest',
    ]);
    expect(mocks.list()[0]).toMatchObject({ method: 'POST', hits: 1 });
  });

  it('fails a request with the network error asked for', async () => {
    const { mocks } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    const rule = await mocks.add({ url: '*/save', fail: 'connectionRefused' });
    expect(rule.fail).toBe('connectionRefused');
    const id = pause(transport, { url: 'http://x/save', method: 'POST' });
    await settle();
    expect(answers(transport)).toEqual([
      {
        method: 'Fetch.failRequest',
        params: { requestId: id, errorReason: 'ConnectionRefused' },
        posted: false,
      },
    ]);
  });

  it('stops matching after `times` requests and stops intercepting', async () => {
    const { mocks } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    await mocks.add({ ...ORDERS, times: 1 });
    pause(transport, { url: 'http://x/api/orders' });
    await settle();
    pause(transport, { url: 'http://x/api/orders' });
    await settle();
    expect(answers(transport).map((call) => call.method)).toEqual([
      'Fetch.fulfillRequest',
      'Fetch.continueRequest',
    ]);
    expect(interception(transport).map((call) => call.method)).toEqual(['Fetch.enable', 'Fetch.disable']);
    expect(mocks.list()[0]).toMatchObject({ times: 1, hits: 1 });
  });

  it('prefers the newest matching rule', async () => {
    const { mocks } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    await mocks.add({ url: '*', fail: 'failed' });
    await mocks.add({ url: '*/api/*', respond: { body: 'newer' } });
    pause(transport, { url: 'http://x/api/orders' });
    await settle();
    expect(answers(transport)[0]?.method).toBe('Fetch.fulfillRequest');
    expect(interception(transport).at(-1)?.params).toEqual({
      patterns: [
        { urlPattern: '*/api/*', requestStage: 'Request' },
        { urlPattern: '*', requestStage: 'Request' },
      ],
    });
  });

  it('limits a rule to its page', async () => {
    const { mocks } = setup();
    const main = page();
    const other = page();
    mocks.watch('wc1', main);
    mocks.watch('wc2', other);
    const rule = await mocks.add(ORDERS, 'wc1');
    expect(rule.target).toBe('wc1');
    expect(interception(main)).toHaveLength(1);
    expect(interception(other)).toEqual([]);
  });

  it('adds CORS headers for the page origin and answers the preflight of a mocked request', async () => {
    const { mocks } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    await mocks.add({
      url: '*/api/orders',
      method: 'PUT',
      respond: { body: 'ok', headers: { 'X-Total': '3' } },
    });
    pause(
      transport,
      {
        url: 'http://api.test/api/orders',
        method: 'OPTIONS',
        headers: {
          Origin: 'file://',
          'Access-Control-Request-Method': 'PUT',
          'Access-Control-Request-Headers': 'content-type',
        },
      },
      'Preflight',
    );
    pause(transport, { url: 'http://api.test/api/orders', method: 'PUT', headers: { Origin: 'file://' } });
    await settle();
    const [preflight, actual] = answers(transport);
    expect(preflight?.params).toMatchObject({
      responseCode: 204,
      responseHeaders: expect.arrayContaining([
        { name: 'Access-Control-Allow-Origin', value: 'file://' },
        { name: 'Access-Control-Allow-Methods', value: 'PUT' },
        { name: 'Access-Control-Allow-Headers', value: 'content-type' },
      ]) as unknown,
    });
    expect(actual?.params).toMatchObject({
      responseHeaders: expect.arrayContaining([
        { name: 'Access-Control-Allow-Origin', value: 'file://' },
        { name: 'Access-Control-Expose-Headers', value: 'X-Total, Content-Type' },
      ]) as unknown,
    });
    // The preflight is not a hit: only the request it cleared.
    expect(mocks.list()[0]?.hits).toBe(1);
  });

  it('keeps CORS headers the rule set itself', async () => {
    const { mocks } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    await mocks.add({ url: '*', respond: { headers: { 'access-control-allow-origin': '*' } } });
    pause(transport, { url: 'http://x/a', headers: { origin: 'http://app' } });
    await settle();
    const headers = (answers(transport)[0]?.params as { responseHeaders: { name: string }[] })
      .responseHeaders;
    expect(headers.map((header) => header.name)).toEqual(['access-control-allow-origin', 'Content-Type']);
  });

  it('waits the delay before answering', async () => {
    const { mocks, clock } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    await mocks.add({ ...ORDERS, delayMs: 2_000 });
    const before = clock.now();
    pause(transport, { url: 'http://x/api/orders' });
    await settle();
    expect(clock.now() - before).toBe(2_000);
    expect(answers(transport)).toHaveLength(1);
  });

  it('removes rules one by one or all at once, and turns interception off', async () => {
    const { mocks } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    await mocks.add(ORDERS);
    await mocks.add({ url: '*/b', fail: 'failed' });
    expect(await mocks.remove('m1')).toBe(1);
    expect(mocks.list().map((rule) => rule.id)).toEqual(['m2']);
    await expect(mocks.remove('m9')).rejects.toMatchObject({ code: 'NOT_FOUND', hint: 'Rules: m2.' });
    expect(await mocks.clear()).toBe(1);
    expect(interception(transport).at(-1)?.method).toBe('Fetch.disable');
    pause(transport, { url: 'http://x/b' });
    await settle();
    expect(answers(transport).map((call) => call.method)).toEqual(['Fetch.continueRequest']);
  });

  it('asks again after a page failed to set interception up', async () => {
    const { mocks } = setup();
    let failing = true;
    const transport = page().handle('Fetch.enable', () => {
      if (failing) throw new Error('not ready');
      return {};
    });
    mocks.watch('wc1', transport);
    await mocks.add(ORDERS);
    failing = false;
    await mocks.add({ ...ORDERS, method: 'POST' });
    // Same patterns as before, sent again because the first attempt failed.
    expect(interception(transport).map((call) => call.method)).toEqual(['Fetch.enable', 'Fetch.enable']);
  });

  it('sets interception up again on a fresh CDP session', async () => {
    const { mocks } = setup();
    const transport = page();
    mocks.watch('wc1', transport);
    await mocks.add(ORDERS);
    transport.reattach();
    expect(interception(transport).map((call) => [call.method, call.posted])).toEqual([
      ['Fetch.enable', false],
      ['Fetch.enable', true],
    ]);
  });

  it('swallows an answer the page no longer takes (the request is gone)', async () => {
    const { mocks } = setup();
    const transport = page().handle('Fetch.fulfillRequest', () => {
      throw new Error('gone');
    });
    mocks.watch('wc1', transport);
    await mocks.add(ORDERS);
    pause(transport, { url: 'http://x/api/orders' });
    await settle();
    expect(answers(transport).map((call) => call.method)).toEqual(['Fetch.fulfillRequest']);
  });

  it('refuses bodies and rule counts over the budget', async () => {
    const { mocks } = setup();
    await expect(
      mocks.add({ url: '*', respond: { json: 'x'.repeat(MOCK_BODY_CHARS) } }),
    ).rejects.toBeInstanceOf(BridgeError);
    for (let index = 0; index < MAX_MOCK_RULES; index++)
      await mocks.add({ url: `*/${index}`, fail: 'failed' });
    await expect(mocks.add({ url: '*', fail: 'failed' })).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' });
  });

  it('stops following a disposed page', async () => {
    const { mocks } = setup();
    const transport = page();
    mocks.watch('wc1', transport).dispose();
    await mocks.add(ORDERS);
    pause(transport, { url: 'http://x/api/orders' });
    await settle();
    expect(transport.calls).toEqual([]);
  });
});
