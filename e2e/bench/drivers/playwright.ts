import { _electron, type ElectronApplication, type Page } from '@playwright/test';

import { isAlive, killProcessTree } from '../../harness/process-tree.js';
import { waitFor } from '../../harness/wait.js';
import { launchPlan } from '../apps.js';
import {
  asText,
  scriptFor,
  type AgentTools,
  type Driver,
  type DriverSession,
  type Meter,
  type Probe,
} from '../types.js';

/** Plain Playwright `_electron`: the unmodified app, locators, and aria snapshots for looking. */
export const playwrightDriver: Driver = {
  name: 'playwright',
  async open(task, userDataDir) {
    const plan = launchPlan(task, userDataDir);
    const app = await _electron.launch({
      executablePath: plan.executable,
      args: [...plan.args],
      ...(plan.cwd === undefined ? {} : { cwd: plan.cwd }),
      env: { ...(process.env as Record<string, string>), ...plan.env, ELECTRON_ENABLE_LOGGING: '0' },
      timeout: 90_000,
    });
    const end = async (): Promise<void> => {
      // Some apps keep running after a close request (Zettlr does), and an app left running holds its
      // single-instance lock (and its files) against the next launch: give close() a moment, then always
      // end the tree.
      const pid = app.process().pid;
      const closed = app.close().catch(() => undefined);
      await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 5_000))]);
      if (pid !== undefined) {
        killProcessTree(pid);
        await waitFor(() => !isAlive(pid), { what: 'app exit', timeoutMs: 10_000 });
      }
    };
    let page: Page;
    try {
      page = await app.firstWindow();
      // Library-mode Playwright waits forever by default; fail a stuck step instead.
      app.context().setDefaultTimeout(15_000);
      await page.waitForLoadState('load');
      if (task.readyText !== undefined)
        await page.getByText(task.readyText).first().waitFor({ timeout: 90_000 });
    } catch (error) {
      await end();
      throw error;
    }
    const session: DriverSession = {
      probe: playwrightProbe(app, page, plan.profile),
      agent: playwrightTools(app, page),
      run: (current, meter) => scriptFor(SCRIPTS, current.id, 'playwright')(app, page, meter),
      dispose: end,
    };
    return session;
  },
};

function playwrightProbe(app: ElectronApplication, main: Page, userDataDir: string): Probe {
  return {
    userDataDir,
    async evaluate<T>(expression: string, title?: string): Promise<T> {
      const page = title === undefined ? main : await byTitle(app, title);
      const value: T = await page.evaluate(expression);
      return value;
    },
  };
}

async function byTitle(app: ElectronApplication, title: string): Promise<Page> {
  for (const page of app.windows()) if ((await page.title()) === title) return page;
  throw new Error(`no window titled "${title}"`);
}

/**
 * LLM mode: a small Playwright tool set in the style of Playwright's own MCP server (look with an aria
 * snapshot, act through role and label locators, read console messages), one tool per kind of step.
 */
function playwrightTools(app: ElectronApplication, main: Page): AgentTools {
  const consoleLines: string[] = [];
  const listen = (page: Page): void => {
    page.on('console', (message) => consoleLines.push(`[${message.type()}] ${message.text()}`));
  };
  app.windows().forEach(listen);
  app.on('window', listen);
  const windowParam = { window: { type: 'string', description: 'Window title; default: the main window.' } };
  const pageFor = (input: Record<string, unknown>): Promise<Page> =>
    typeof input['window'] === 'string' ? byTitle(app, input['window']) : Promise.resolve(main);
  const text = (input: Record<string, unknown>, key: string): string => asText(input[key]);
  const handlers: Record<string, (input: Record<string, unknown>) => Promise<string>> = {
    async windows() {
      const titles = await Promise.all(app.windows().map((page) => page.title()));
      return titles.map((title, index) => `${index}: ${title}`).join('\n');
    },
    snapshot: async (input) => (await pageFor(input)).locator('body').ariaSnapshot(),
    async click(input) {
      const page = await pageFor(input);
      await page
        .getByRole(text(input, 'role') as 'button', { name: text(input, 'name') })
        .first()
        .click();
      return 'clicked';
    },
    async fill(input) {
      await (await pageFor(input)).getByLabel(text(input, 'label')).first().fill(text(input, 'value'));
      return 'filled';
    },
    async select(input) {
      await (
        await pageFor(input)
      )
        .getByLabel(text(input, 'label'))
        .first()
        .selectOption(text(input, 'value'));
      return 'selected';
    },
    async check(input) {
      await (await pageFor(input)).getByLabel(text(input, 'label')).first().check();
      return 'checked';
    },
    async wait_for_text(input) {
      await (
        await pageFor(input)
      )
        .getByText(text(input, 'text'), { exact: true })
        .first()
        .waitFor({ timeout: 10_000 });
      return 'visible';
    },
    console: () => Promise.resolve(consoleLines.join('\n') || '(no messages)'),
  };
  const object = (properties: Record<string, unknown>, required: string[]): Record<string, unknown> => ({
    type: 'object',
    properties: { ...properties, ...windowParam },
    required,
  });
  const str = { type: 'string' };
  return {
    tools: [
      {
        name: 'windows',
        description: 'List the app windows by title.',
        input_schema: { type: 'object', properties: {} },
      },
      {
        name: 'snapshot',
        description: 'Aria snapshot (YAML) of a window: roles, names, values.',
        input_schema: object({}, []),
      },
      {
        name: 'click',
        description: 'Click the first element with this ARIA role and accessible name.',
        input_schema: object({ role: str, name: str }, ['role', 'name']),
      },
      {
        name: 'fill',
        description: 'Fill the form field with this label.',
        input_schema: object({ label: str, value: str }, ['label', 'value']),
      },
      {
        name: 'select',
        description: 'Choose an option (by value or label) in the select with this label.',
        input_schema: object({ label: str, value: str }, ['label', 'value']),
      },
      {
        name: 'check',
        description: 'Check the checkbox or radio with this label.',
        input_schema: object({ label: str }, ['label']),
      },
      {
        name: 'wait_for_text',
        description: 'Wait (up to 10 s) until this exact text is visible.',
        input_schema: object({ text: str }, ['text']),
      },
      {
        name: 'console',
        description: 'Console messages logged by the app windows so far.',
        input_schema: { type: 'object', properties: {} },
      },
    ],
    async call(name, input) {
      const handler = handlers[name];
      if (!handler) return `Error: unknown tool ${name}`;
      try {
        return await handler(input);
      } catch (error) {
        return `Error: ${error instanceof Error ? (error.message.split('\n')[0] ?? '') : String(error)}`;
      }
    },
  };
}

/** What the agent reads to look at a page: Playwright's aria snapshot of the body. */
async function look(page: Page, meter: Meter): Promise<string> {
  return meter.read(await page.locator('body').ariaSnapshot());
}

/** A Playwright script: the app, its first window, and the meter for every call. */
export type PlaywrightScript = (
  app: ElectronApplication,
  page: Page,
  meter: Meter,
) => Promise<string | undefined>;

const SCRIPTS: Record<string, PlaywrightScript> = {
  async form(_app, page, meter) {
    await look(page, meter);
    const steps = [
      () => page.getByLabel('Customer').fill('Ada'),
      () => page.getByLabel('Quantity').fill('3'),
      () => page.getByLabel('Priority').selectOption('high'),
      () => page.getByLabel('Courier').check(),
      () => page.getByLabel('Gift wrap').check(),
      () => page.getByRole('button', { name: 'Save order' }).click(),
    ];
    for (const step of steps) {
      await step();
      meter.act();
    }
    return undefined;
  },
  async lookup(_app, page, meter) {
    const outline = await look(page, meter);
    return /Item 437\D[^\n]*?(\d+\.\d\d)/.exec(outline)?.[1];
  },
  async async(_app, page, meter) {
    await look(page, meter);
    const add = page.getByRole('button', { name: 'Add to cart' });
    await add.click();
    meter.act();
    await add.click();
    meter.act();
    await page.getByText('2', { exact: true }).waitFor();
    meter.act();
    return undefined;
  },
  async console(_app, page, meter) {
    await look(page, meter);
    const message = page.waitForEvent('console', { predicate: (entry) => entry.type() === 'error' });
    await page.getByRole('button', { name: 'Break things' }).click();
    meter.act();
    return meter.read((await message).text());
  },
  async zettlr(_app, page, meter) {
    await look(page, meter);
    for (const name of ['Start setup', 'Next', 'Next']) {
      await page.getByRole('button', { name, exact: true }).click();
      meter.act();
    }
    await look(page, meter);
    // The switch's checkbox is display:none; its label is what can be clicked.
    await page.getByText('Activate dark mode', { exact: true }).click();
    meter.act();
    return undefined;
  },
  async window(app, _page, meter) {
    // Windows attach one by one after launch: look, and wait for the next one if Settings is not there yet.
    let settings: Page | undefined;
    const seen = new Set<Page>();
    for (let round = 0; round < 5 && !settings; round++) {
      for (const page of app.windows()) {
        if (seen.has(page)) continue;
        seen.add(page);
        if (meter.read(await page.title()) === 'Settings') settings = page;
      }
      if (!settings) await app.waitForEvent('window', { timeout: 5_000 }).catch(() => undefined);
    }
    if (!settings) throw new Error('no Settings window');
    await look(settings, meter);
    await settings.getByLabel('Dark mode').check();
    meter.act();
    return undefined;
  },
};
