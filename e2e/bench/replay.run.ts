// The LLM mode's loop, end to end, without a model: a replay model sends fixed tool calls through each
// driver's agent tools, and the task is checked against the app's real state. Free and deterministic:
// it proves the loop, the drivers' tool surfaces and the checks work before any real model is used.
//   pnpm bench replay
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describe, expect, it } from 'vitest';

import { bridgeDriver } from './drivers/bridge.js';
import { cdpDriver } from './drivers/cdp.js';
import { playwrightDriver } from './drivers/playwright.js';
import { attempt } from './llm/loop.js';
import { replayModel } from './llm/replay.js';
import { TASKS } from './tasks.js';
import type { Driver } from './types.js';

const here = fileURLToPath(new URL('.', import.meta.url));
const scratch = join(here, '..', '..', '.eab-bench');
const form = TASKS.find((task) => task.id === 'form');

/** How a model would solve the form task with each driver's tools. */
const CALLS: Record<Driver['name'], { name: string; input: Record<string, unknown> }[]> = {
  bridge: [
    { name: 'snapshot', input: {} },
    {
      name: 'act',
      input: {
        actions: [
          { type: 'fill', locator: { role: 'textbox', name: 'Customer' }, value: 'Ada' },
          { type: 'fill', locator: { role: 'spinbutton', name: 'Quantity' }, value: '3' },
          { type: 'select', locator: { role: 'combobox', name: 'Priority' }, values: ['high'] },
          { type: 'check', locator: { role: 'radio', name: 'Courier' } },
          { type: 'check', locator: { role: 'checkbox', name: 'Gift wrap' } },
          { type: 'click', locator: { role: 'button', name: 'Save order' } },
        ],
      },
    },
  ],
  playwright: [
    { name: 'snapshot', input: {} },
    { name: 'fill', input: { label: 'Customer', value: 'Ada' } },
    { name: 'fill', input: { label: 'Quantity', value: '3' } },
    { name: 'select', input: { label: 'Priority', value: 'high' } },
    { name: 'check', input: { label: 'Courier' } },
    { name: 'check', input: { label: 'Gift wrap' } },
    { name: 'click', input: { role: 'button', name: 'Save order' } },
  ],
  cdp: [
    {
      name: 'evaluate',
      input: {
        expression: `(() => {
          const set = (selector, value) => {
            const element = document.querySelector(selector);
            element.value = value;
            element.dispatchEvent(new Event('input', { bubbles: true }));
            element.dispatchEvent(new Event('change', { bubbles: true }));
          };
          set('#customer', 'Ada');
          set('#quantity', '3');
          set('#priority', 'high');
          document.querySelector('input[name=delivery][value=courier]').click();
          document.getElementById('gift').click();
          document.getElementById('save').click();
          return 'done';
        })()`,
      },
    },
  ],
};

describe('LLM loop with a replay model', () => {
  for (const driver of [bridgeDriver, playwrightDriver, cdpDriver]) {
    it(`form / ${driver.name}`, async () => {
      if (!form) throw new Error('no form task');
      const run = await attempt(replayModel(CALLS[driver.name], 'The order is saved.'), driver, form, {
        scratch,
      });
      expect(run).toMatchObject({ ok: true, stop: 'end', invalidCalls: 0, answer: 'The order is saved.' });
      expect(run.toolCalls).toBe(CALLS[driver.name].length);
    });
  }
});
