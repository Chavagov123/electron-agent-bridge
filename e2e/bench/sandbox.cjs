'use strict';
/**
 * Benchmark sandbox for apps that write outside their Electron profile (logs under appData, files under
 * LOCALAPPDATA or Documents). Loaded with NODE_OPTIONS=--require before Electron's own modules exist, so
 * the paths are set the moment the app first loads `electron`, before any of its code can ask for one.
 * BENCH_SANDBOX_DIR is the throwaway root; apps.ts also points APPDATA and LOCALAPPDATA there.
 */
const Module = require('node:module');
const path = require('node:path');

const root = process.env.BENCH_SANDBOX_DIR;
if (root && process.versions.electron) {
  const load = Module._load;
  Module._load = function sandboxedLoad(request, ...rest) {
    const loaded = load.call(this, request, ...rest);
    if (request === 'electron' && loaded && loaded.app && typeof loaded.app.setPath === 'function') {
      Module._load = load;
      const roaming = path.join(root, 'Roaming');
      loaded.app.setPath('appData', roaming);
      loaded.app.setPath('userData', path.join(roaming, 'userData'));
      for (const name of ['documents', 'desktop', 'downloads', 'music', 'pictures', 'videos']) {
        loaded.app.setPath(name, path.join(root, name));
      }
      loaded.app.setPath('logs', path.join(roaming, 'logs'));
    }
    return loaded;
  };
}
