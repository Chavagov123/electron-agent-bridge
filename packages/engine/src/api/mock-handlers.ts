import {
  BridgeError,
  ok,
  type Envelope,
  type MethodData,
  type MethodInput,
} from '@electron-agent-bridge/core';

import type { NetworkMocks } from '../mock/network-mocks.js';
import type { TargetRegistry } from '../targets/target-registry.js';

/** The `network.mock.*` handlers, the same in the Electron runtime and in attach mode. */
export function mockHandlers(
  mocks: NetworkMocks,
  targets: TargetRegistry,
): {
  'network.mock.add': (
    input: MethodInput<'network.mock.add'>,
  ) => Promise<Envelope<MethodData<'network.mock.add'>>>;
  'network.mock.list': () => Envelope<MethodData<'network.mock.list'>>;
  'network.mock.remove': (
    input: MethodInput<'network.mock.remove'>,
  ) => Promise<Envelope<MethodData<'network.mock.remove'>>>;
} {
  return {
    'network.mock.add': async (input) => {
      const { target: selector, ...rule } = input;
      return ok({
        rule: await mocks.add(rule, selector === undefined ? undefined : pageId(targets, selector)),
      });
    },
    'network.mock.list': () => ok({ rules: mocks.list() }),
    'network.mock.remove': async (input) =>
      ok({ removed: input.id === undefined ? await mocks.clear() : await mocks.remove(input.id) }),
  };
}

/** Rules intercept page sessions: a worker's requests are not theirs to answer. */
function pageId(targets: TargetRegistry, selector: string): string {
  const target = targets.resolve(selector);
  if (target.kind === 'worker' || target.kind === 'serviceWorker') {
    throw new BridgeError('UNSUPPORTED', `"${target.name}" is a ${target.kind}: mock rules apply to pages`, {
      hint: 'Leave target out to mock the request on every page, or name a window or view.',
    });
  }
  return target.id;
}
