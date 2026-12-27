/**
 * Session frame preload for the main-world state hook. A preload runs before the page's own scripts,
 * so stores built while the page loads (the Redux DevTools enhancer, Zustand's `devtools` middleware)
 * meet the devtools shim. The CDP route (`Page.addScriptToEvaluateOnNewDocument`) is posted without
 * waiting and can land after them on a slow first load, which is what made the shim miss them.
 *
 * Main decides per frame (top-level app pages only, never `<webview>` guests) and answers with the
 * configured hook or null. Bundled by scripts/build-preload.mjs; it may only require `electron`.
 */
import { ipcRenderer, webFrame } from 'electron';

const CHANNEL = '__eab:state-hook';
const INSTALLED = Symbol.for('electron-agent-bridge.v1.state-hook-preload');

const scope = globalThis as Record<symbol, unknown>;
if (scope[INSTALLED] !== true) {
  scope[INSTALLED] = true;
  try {
    const source: unknown = ipcRenderer.sendSync(CHANNEL);
    // Runs in the main world before the page's scripts. The hook is idempotent: the CDP route that
    // still follows (and covers attach mode and pages loaded before the bridge) finds it in place.
    if (typeof source === 'string') void webFrame.executeJavaScript(source).catch(() => undefined);
  } catch {
    // No answer from main: the CDP route installs the hook, possibly late, as before.
  }
}
