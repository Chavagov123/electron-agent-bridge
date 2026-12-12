import { cdpProbe, launchApp, pageUrl } from '../apps.js';
import { CdpPage, listTargets } from '../cdp.js';
import { asText, scriptFor, type AgentTools, type Driver, type DriverSession, type Meter } from '../types.js';

/**
 * Raw Chrome DevTools Protocol, as an agent with only a CDP socket would work: read the page's HTML,
 * act with JavaScript in the page (synthetic events, not trusted input), subscribe to console events.
 */
export const cdpDriver: Driver = {
  name: 'cdp',
  async open(task, userDataDir) {
    const app = await launchApp(task, userDataDir);
    const { port } = app;
    let page: CdpPage | undefined;
    let agent: AgentTools;
    try {
      page = await CdpPage.connect(await pageUrl(port, task.app));
      agent = await cdpTools(port, page);
    } catch (error) {
      // Do not leave the app running (it would hold its files against the next attempt).
      page?.close();
      await app.dispose();
      throw error;
    }
    const main = page;
    const session: DriverSession = {
      probe: cdpProbe(port, task.app, app.profile),
      agent,
      run: (current, meter) => scriptFor(SCRIPTS, current.id, 'cdp')({ page: main, port, meter }),
      async dispose() {
        main.close();
        await app.dispose();
      },
    };
    return session;
  },
};

/**
 * LLM mode: what a raw CDP connection offers an agent. List the pages, evaluate JavaScript in one
 * (to read the DOM or act on it), and read the console messages of the main page.
 */
async function cdpTools(port: number, main: CdpPage): Promise<AgentTools> {
  const consoleLines: string[] = [];
  main.on('Runtime.consoleAPICalled', (params) => {
    const event = params as { type: string; args: { value?: unknown; description?: string }[] };
    consoleLines.push(
      `[${event.type}] ${event.args.map((arg) => asText(arg.value ?? arg.description)).join(' ')}`,
    );
  });
  await main.send('Runtime.enable');
  const pages = new Map<string, CdpPage>();
  const pageFor = async (title: unknown): Promise<CdpPage> => {
    if (typeof title !== 'string') return main;
    const open = pages.get(title);
    if (open) return open;
    const target = (await listTargets(port)).targets.find((candidate) => candidate.title === title);
    if (!target) throw new Error(`no page titled "${title}"`);
    const page = await CdpPage.connect(target.webSocketDebuggerUrl);
    pages.set(title, page);
    return page;
  };
  return {
    tools: [
      {
        name: 'list_pages',
        description: 'List the page targets (title, url) of the app.',
        input_schema: { type: 'object', properties: {} },
      },
      {
        name: 'evaluate',
        description:
          'Runtime.evaluate a JavaScript expression in a page (promises are awaited) and return its JSON value. ' +
          'Use it to read the DOM and to act (set values, dispatch events, click).',
        input_schema: {
          type: 'object',
          properties: {
            expression: { type: 'string' },
            page: { type: 'string', description: 'Page title; default: the main page.' },
          },
          required: ['expression'],
        },
      },
      {
        name: 'console',
        description: 'Console messages of the main page so far.',
        input_schema: { type: 'object', properties: {} },
      },
    ],
    async call(name, input) {
      try {
        if (name === 'list_pages') {
          const { targets } = await listTargets(port);
          return JSON.stringify(targets.map(({ title, url }) => ({ title, url })));
        }
        if (name === 'evaluate') {
          const { value } = await (await pageFor(input['page'])).evaluate(asText(input['expression']));
          return value === undefined ? 'undefined' : asText(value);
        }
        if (name === 'console') return consoleLines.join('\n') || '(no messages)';
        return `Error: unknown tool ${name}`;
      } catch (error) {
        return `Error: ${error instanceof Error ? error.message : String(error)}`;
      }
    },
  };
}

/** What a raw-CDP script gets: the main page, the debugging port, and the meter. */
export interface Context {
  readonly page: CdpPage;
  readonly port: number;
  readonly meter: Meter;
}

/** One metered Runtime.evaluate: the agent reads the raw reply. */
async function evaluate(page: CdpPage, meter: Meter, expression: string): Promise<unknown> {
  const { value, raw } = await page.evaluate(expression);
  meter.read(raw);
  return value;
}

const LOOK = 'document.documentElement.outerHTML';

/** A raw-CDP script. */
export type CdpScript = (context: Context) => Promise<string | undefined>;

const SCRIPTS: Record<string, CdpScript> = {
  async form({ page, meter }) {
    await evaluate(page, meter, LOOK);
    await evaluate(
      page,
      meter,
      `(() => {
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
      })()`,
    );
    return undefined;
  },
  async lookup({ page, meter }) {
    const html = String(await evaluate(page, meter, LOOK));
    return /Item 437<\/span><\/td><td>([\d.]+)</.exec(html)?.[1];
  },
  async async({ page, meter }) {
    await evaluate(page, meter, LOOK);
    await evaluate(
      page,
      meter,
      `(async () => {
        const add = [...document.querySelectorAll('button')].find((b) => b.textContent === 'Add to cart');
        add.click();
        add.click();
        const deadline = Date.now() + 5000;
        while (document.getElementById('count').textContent !== '2') {
          if (Date.now() > deadline) throw new Error('count never reached 2');
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
      })()`,
    );
    return undefined;
  },
  async console({ page, meter }) {
    const error = new Promise<string>((resolve) => {
      page.on('Runtime.consoleAPICalled', (params, raw) => {
        const event = params as { type: string; args: { value?: unknown }[] };
        if (event.type !== 'error') return;
        meter.read(raw);
        const value = event.args[0]?.value;
        resolve(typeof value === 'string' ? value : JSON.stringify(value));
      });
    });
    meter.read((await page.send('Runtime.enable')).raw);
    await evaluate(page, meter, LOOK);
    await evaluate(page, meter, `document.getElementById('break').click()`);
    return error;
  },
  async zettlr({ page, meter }) {
    await evaluate(page, meter, LOOK);
    await evaluate(
      page,
      meter,
      `(async () => {
        const until = async (text) => {
          const deadline = Date.now() + 5000;
          while (!document.body.innerText.includes(text)) {
            if (Date.now() > deadline) throw new Error('never showed ' + text);
            await new Promise((resolve) => setTimeout(resolve, 50));
          }
        };
        const press = (label) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === label).click();
        press('Start setup');
        await until('Which Language');
        press('Next');
        await until('Staying Up To Date');
        press('Next');
        await until('Look and Feel');
        document.querySelector('input[name="dark-mode"]').click();
      })()`,
    );
    return undefined;
  },
  async window({ port, meter }) {
    const { targets, raw } = await listTargets(port);
    meter.read(raw);
    const target = targets.find((candidate) => candidate.title === 'Settings');
    if (!target) throw new Error('no Settings page');
    const settings = await CdpPage.connect(target.webSocketDebuggerUrl);
    try {
      await evaluate(settings, meter, LOOK);
      await evaluate(settings, meter, `document.querySelector('input[type=checkbox]').click()`);
    } finally {
      settings.close();
    }
    return undefined;
  },
};
