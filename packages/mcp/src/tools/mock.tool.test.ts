import { afterEach, describe, expect, it } from 'vitest';

import { api, callText, calls, closeClient, connectedClient, fakeClient } from '../testing/mcp-harness.js';

afterEach(closeClient);

const ORDERS_RULE = {
  id: 'm1',
  url: '*api/orders*',
  method: 'GET',
  respond: { status: 200, contentType: 'application/json; charset=utf-8', bytes: 2 },
  times: 3,
  hits: 1,
};
const SAVE_RULE = {
  id: 'm2',
  url: '*/save',
  fail: 'connectionRefused',
  delayMs: 500,
  target: 'wc1',
  hits: 0,
};

async function connected() {
  const client = await connectedClient({
    ...api,
    connect: () =>
      Promise.resolve(
        fakeClient({
          'network.mock.add': { data: { rule: ORDERS_RULE }, limitations: [] },
          'network.mock.list': { data: { rules: [SAVE_RULE, ORDERS_RULE] }, limitations: [] },
          'network.mock.remove': { data: { removed: 2 }, limitations: [] },
        }),
      ),
  });
  await callText(client, 'session', { action: 'connect' });
  calls.length = 0;
  return client;
}

describe('mock tool', () => {
  it('adds a rule and shows what it answers', async () => {
    const client = await connected();
    const added = await callText(client, 'mock', {
      url: '*api/orders*',
      method: 'GET',
      respond: { json: [] },
      times: 3,
    });
    expect(added.text).toBe('Added m1: GET *api/orders* → 200 application/json (2 B), used 1 of 3');
    expect(calls).toEqual([
      {
        method: 'network.mock.add',
        params: { url: '*api/orders*', method: 'GET', respond: { json: [] }, times: 3 },
      },
    ]);
  });

  it('lists, removes and clears rules', async () => {
    const client = await connected();
    expect((await callText(client, 'mock', { action: 'list' })).text).toBe(
      '2 mock rule(s), newest first (the first that matches answers):\n' +
        'm2: any */save → fail connectionRefused, delay 500 ms, used 0, page wc1\n' +
        'm1: GET *api/orders* → 200 application/json (2 B), used 1 of 3',
    );
    expect((await callText(client, 'mock', { action: 'remove', id: 'm2' })).text).toBe(
      'Removed mock rule m2.',
    );
    expect((await callText(client, 'mock', { action: 'clear' })).text).toBe(
      'Removed 2 mock rule(s); requests reach the network again.',
    );
    expect(calls.map((call) => [call.method, call.params])).toEqual([
      ['network.mock.list', {}],
      ['network.mock.remove', { id: 'm2' }],
      ['network.mock.remove', { all: true }],
    ]);
  });

  it('says what an incomplete call is missing, without calling the app', async () => {
    const client = await connected();
    const noUrl = await callText(client, 'mock', { respond: { body: 'x' } });
    expect(noUrl).toMatchObject({ isError: true });
    expect(noUrl.text).toContain('add needs url');
    expect((await callText(client, 'mock', { url: '*' })).text).toContain('exactly one of respond');
    expect((await callText(client, 'mock', { url: '*', respond: {}, fail: 'failed' })).text).toContain(
      'exactly one of respond',
    );
    expect((await callText(client, 'mock', { action: 'remove' })).text).toContain('remove needs id');
    expect(calls).toEqual([]);
  });
});
