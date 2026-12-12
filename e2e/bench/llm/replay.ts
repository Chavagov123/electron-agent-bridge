/**
 * A model that replays fixed tool calls, then a final answer: tests the agent loop, the drivers and the
 * state checks end to end without any real model (free, deterministic).
 */
import type { ModelClient, Reply } from './model.js';

export function replayModel(
  steps: readonly { readonly name: string; readonly input: Record<string, unknown> }[],
  answer = 'Done.',
): ModelClient {
  let index = 0;
  return {
    describe: { provider: 'replay', model: 'replay', host: 'local', toolMode: 'native', schema: 'full' },
    next(): Promise<Reply> {
      const step = steps[index];
      if (step === undefined) {
        return Promise.resolve({
          text: answer,
          calls: [],
          stop: 'end',
          usage: { input: 10, output: 2, cached: 0 },
        });
      }
      const call = { id: `call_${index}`, ...step };
      index++;
      return Promise.resolve({
        text: '',
        calls: [call],
        stop: 'tools',
        usage: { input: 10, output: 2, cached: 0 },
      });
    },
  };
}
