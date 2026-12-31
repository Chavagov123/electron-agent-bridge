'use strict';
// First import: the bridge must hook in before the app registers IPC or creates windows (off unless EAB_ENABLE=1).
// In Launch-mode tests the app stays unmodified: the launcher injects the bridge instead.
// The compatibility test swaps in an older runtime build (EAB_FIXTURE_RUNTIME: its dist/ directory).
if (process.env.EAB_FIXTURE_MODE !== 'launch') {
  const runtime = process.env.EAB_FIXTURE_RUNTIME;
  require(
    runtime ? require('node:path').join(runtime, 'register.cjs') : '@electron-agent-bridge/electron/register',
  );
}
const path = require('node:path');
const { createFixtureWindow, handleCommands, runFixture } = require('@eab-fixtures/fixture-kit');

runFixture(async () => {
  // An app with its own permission handler: it refuses notifications and grants the rest.
  if (process.env.FIXTURE_PERMISSION_HANDLER === '1') {
    require('electron').session.defaultSession.setPermissionRequestHandler(
      (_contents, permission, callback) => callback(permission !== 'notifications'),
    );
  }
  const window = await createFixtureWindow({ file: path.join(__dirname, 'index.html'), name: 'app-basic' });
  const page = (script) => window.webContents.executeJavaScript(script);
  handleCommands({
    // What the app (and any child process it spawns) can see of the session token.
    'env-token': () => process.env.EAB_TOKEN ?? null,
    // Quit the way a user does (app.quit, so will-quit runs), after replying.
    // An app that holds its own quit to save data first, then quits again.
    'quit-after-saving': () => {
      const { app } = require('electron');
      app.once('will-quit', (event) => {
        event.preventDefault();
        setTimeout(() => {
          process.stdout.write('EAB_FIXTURE_SAVED\n');
          app.quit();
        }, 300);
      });
      setTimeout(() => app.quit(), 50);
      return true;
    },
    quit: () => {
      setTimeout(() => require('electron').app.quit(), 50);
      return true;
    },
    // What a child process would inherit after a Launch-mode start, and whether a debug port is open.
    'launch-env': () => ({
      nodeOptions: process.env.NODE_OPTIONS ?? null,
      bridgeVariables: Object.keys(process.env).filter(
        (key) => key.startsWith('EAB_') && !key.startsWith('EAB_FIXTURE_'),
      ),
      inspectorUrl: require('node:inspector').url() ?? null,
      isPackaged: require('electron').app.isPackaged,
    }),
    // Typing changes a value without any DOM mutation.
    'type-customer': () => page("document.querySelector('#customer').value = 'Ann'"),
    'show-toast': () => page("document.querySelector('#toast').textContent = 'Saved'"),
    'rerender-save': () =>
      page("const save = document.querySelector('#save'); save.replaceWith(save.cloneNode(true)); true"),
    'show-toast-later': () =>
      page("setTimeout(() => { document.querySelector('#toast').textContent = 'Later' }, 300); true"),
    reload: () =>
      new Promise((resolve) => {
        window.webContents.once('did-finish-load', () => resolve(true));
        window.webContents.reload();
      }),
    // A user fills in and saves the order form with real (trusted) input from the OS side.
    'user-order': async () => {
      const centre = (selector) =>
        page(
          `(() => { const r = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: Math.round(r.x + r.width / 2), y: Math.round(r.y + r.height / 2) }; })()`,
        );
      const click = async (selector) => {
        const { x, y } = await centre(selector);
        for (const type of ['mouseDown', 'mouseUp']) {
          window.webContents.sendInputEvent({ type, x, y, button: 'left', clickCount: 1 });
        }
        await new Promise((resolve) => setTimeout(resolve, 50));
      };
      // Each input is checked before the next: on a slow machine a click can land before the page has
      // focus, and keys typed then go nowhere (the test then sees fewer recorded actions).
      const holds = async (script, ms) => {
        for (let waited = 0; waited < ms; waited += 50) {
          if (await page(script)) return true;
          await new Promise((resolve) => setTimeout(resolve, 50));
        }
        return false;
      };
      const until = async (script, what) => {
        if (!(await holds(script, 3000))) throw new Error(`user-order: ${what} did not happen`);
      };
      // A click can land before the window has OS focus (X11 hands it over late, seen on Electron 35):
      // the field then never takes focus. Click again, after asking for focus again, a few times.
      const focusOn = async (selector, what) => {
        const focused = `document.activeElement === document.querySelector(${JSON.stringify(selector)})`;
        for (let attempt = 1; attempt <= 5; attempt++) {
          await click(selector);
          if (await holds(focused, 1000)) return;
          window.webContents.focus();
        }
        throw new Error(`user-order: focus in ${what} did not happen`);
      };
      const typed = "document.querySelector('#customer').value === 'Grace'";
      // In the background the OS window stays where it is; the page still gets keyboard focus.
      if (process.env.FIXTURE_BACKGROUND !== '1') window.focus();
      window.webContents.focus();
      // Keys sent before the field has focus are lost: click, wait for focus, type, and if the text did
      // not arrive, clear the field and try again.
      for (let attempt = 1; attempt <= 3; attempt++) {
        await focusOn('#customer', 'Customer');
        for (const keyCode of 'Grace') window.webContents.sendInputEvent({ type: 'char', keyCode });
        if (await holds(typed, 1000)) break;
        await page("document.querySelector('#customer').value = ''");
      }
      await until(typed, 'typing Grace');
      await click('#gift');
      await until("document.querySelector('#gift').checked", 'checking Gift wrap');
      await click('#save');
      await until("document.querySelector('#orders').textContent.includes('Grace')", 'saving the order');
      await new Promise((resolve) => setTimeout(resolve, 300));
      return page("document.querySelector('#orders').textContent");
    },
    // Page scripts run in the main world; the bridge's agent lives in an isolated world.
    'main-world-sees-agent': () => page("typeof globalThis.__eab !== 'undefined'"),
  });
});
