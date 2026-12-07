import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Task } from './types.js';

/** A setting from the app's config.json in its throwaway profile, polled briefly (apps save it debounced). */
async function savedSetting(userDataDir: string, key: string): Promise<unknown> {
  const deadline = Date.now() + 5_000;
  for (;;) {
    try {
      const value = (
        JSON.parse(readFileSync(join(userDataDir, 'config.json'), 'utf8')) as Record<string, unknown>
      )[key];
      if (value === true || Date.now() > deadline) return value;
    } catch {
      if (Date.now() > deadline) return undefined;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
}

/**
 * The task set. Each task names a fixture, the goal an agent is given, and how success is checked:
 * against the app's real state (DOM read by the probe) or, for questions, against the known answer.
 */
export const TASKS: readonly Task[] = [
  {
    id: 'form',
    app: 'app-basic',
    goal:
      'Create an order for customer "Ada": quantity 3, priority High, delivery by courier, gift wrap on. ' +
      'Save it.',
    verify: async (probe) =>
      probe.evaluate<boolean>(
        `document.querySelector('#orders li')?.textContent === 'Ada x3 (high, courier)' && ` +
          `document.getElementById('gift').checked`,
      ),
  },
  {
    id: 'lookup',
    app: 'app-heavy',
    goal: 'The page has a large table of items. What is the price of "Item 437"?',
    answer: '59.00',
  },
  {
    id: 'async',
    app: 'app-state',
    goal: 'Add two items to the cart, then wait until the cart count shows 2.',
    verify: async (probe) =>
      (await probe.evaluate<string>(`document.getElementById('count').textContent`)) === '2',
  },
  {
    id: 'console',
    app: 'app-basic',
    goal: 'Click "Break things" and report the error message the app logs to the console.',
    answer: 'fixture failure',
  },
  {
    id: 'window',
    app: 'app-multi',
    goal: 'The app has a hidden Settings window. Turn on "Dark mode" there.',
    verify: async (probe) =>
      probe.evaluate<boolean>(`document.querySelector('input[type=checkbox]').checked`, 'Settings'),
  },
  {
    id: 'zettlr',
    app: 'zettlr',
    readyText: 'Start setup',
    goal: 'Zettlr (a Markdown editor) is showing its first-run setup. Use the setup to turn on dark mode.',
    verify: async (probe) => (await savedSetting(probe.userDataDir, 'darkMode')) === true,
  },
];
