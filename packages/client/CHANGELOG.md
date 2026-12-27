# @electron-agent-bridge/client


## 1.3.0

### Minor Changes

- 28b90b4: Network mocking: answer matching page requests with a fake response (status, headers, a text or JSON body) or a network error, optionally after a delay or only a set number of times. The MCP server has a new `mock` tool (add, list, remove, clear), flows have a `mock` step (exported to Playwright as `route`), and protocol 1.3 adds `network.mock.add`, `network.mock.list` and `network.mock.remove` at the `interact` capability. It works in every mode, attach included. Rules cover every page, or one, until removed, until the session resets or until the controlling client disconnects; requests they answered show as `mocked` in `network`. Cross-origin answers get CORS headers for the page's origin. Only data and asset requests (XHR, fetch, images, media, fonts, stylesheets and the like) get fake responses; pages, scripts and workers reach the network unchanged, since a fake one would run code in the app, though a `fail` rule can still block them. Requests of the main process, workers and cross-origin iframes are not mocked.

### Patch Changes

- Updated dependencies [7605815]
- Updated dependencies [593a79a]
- Updated dependencies [5fb07ab]
- Updated dependencies [28b90b4]
  - @electron-agent-bridge/core@1.3.0
  - @electron-agent-bridge/electron@1.3.0

## 1.2.0

### Minor Changes

- c5974d2: `act` takes `dismiss`: locators of popups to click away when they block a step (protocol 1.2). While a
  step waits for its element and finds it covered or hidden, a `dismiss` locator is clicked with trusted
  input only if it belongs to what blocks the element: the popup covering it (they share a container the
  element is not in) or an open modal the element is not in. A modal counts when the element is a ref
  (one the agent saw behind it), or once the step has waited half its time for the element (at most a
  second), since the element may still render inside it. A matching button elsewhere on the page, or
  in the dialog the element is in, is never clicked; when a `dismiss` locator matches several elements, the
  first that qualifies is clicked. The step
  then waits until the popup has gone (it may fade out) and goes on at once, instead of waiting out its
  timeout and reporting `OCCLUDED`. Each step reports what it clicked away (`dismissed`). In `act` output,
  the step line says how many popups it clicked away, on failures too, and their names are listed as
  untrusted page text. A popup that keeps coming back is clicked away at most three times per step.
  Runtimes older than protocol 1.2 ignore the field.
  
  Flow `act` steps take `dismiss` too. A recording keeps the agent's `dismiss` locators on the
  steps where one clicked something (recorded events carry them; a popup without a name is left out), so `eab run` clicks them away again only if they show
  up; before, the replay waited on the popup and failed with `OCCLUDED`.

### Patch Changes

- Updated dependencies [c5974d2]
  - @electron-agent-bridge/core@1.2.0
  - @electron-agent-bridge/electron@1.2.0

## 1.1.2

### Patch Changes

- Dependencies: `@modelcontextprotocol/sdk` 1.32.2 and `yaml` 2.9.1.
- Updated dependencies [e537ec5]
  - @electron-agent-bridge/core@1.1.2
  - @electron-agent-bridge/electron@1.1.2

## 1.1.1

### Patch Changes

- Updated dependencies [97590f3]
  - @electron-agent-bridge/core@1.1.1
  - @electron-agent-bridge/electron@1.1.1

## 1.1.0

First stable release: everything in 1.1.0-rc.0 (below).

## 1.1.0-rc.0

### Minor Changes

- First public release of electron-agent-bridge: Integrated and Launch modes; targets, snapshots and
  deltas, actions and waits, IPC capture, logs and network, application state, main-process control,
  MCP server and `eab` CLI, YAML flows with `eab run`.
- Attach mode: new package `@electron-agent-bridge/attach`. `attach({ port })` drives the renderers of a running app over
  its `--remote-debugging-port`, with the engine in the calling process and no runtime inside the app;
  main-process methods answer `UNSUPPORTED`. MCP: `session action=attach port=…` (needs
  `eab-mcp --allow-eval`). `BridgeClient` now takes any `RpcCaller`.
- Flow recorder and Playwright export. `record.start` / `record.events` / `record.stop` capture what
  users do in the app's pages (clicks, field values, checkbox/select changes, command keys) and what
  agents run with `act`, each with a locator that outlives refs; password values are never recorded.
  `eab record --out flow.yaml` and the MCP `session` actions `recordStart`/`recordStop` turn that into a
  flow. `eab export <flow> --playwright` (or `toPlaywright(flow)`) writes the flow as a Playwright test
  for Electron. `stringifyFlow` and `flowFromRecording` are new in `@electron-agent-bridge/client`.
- Launch mode reads the fuses written in the Electron binary before starting it and skips strategies
  they block, failing at once with the exact fuses when none can work. `eab doctor <executable>` reports
  the fuses, asar packaging and which launch strategies can work. New `readFuses` and
  `blockedStrategies` in `@electron-agent-bridge/client`.
- Protocol 1.1.0 groundwork. Action step results report the elements they acted on (`resolved`).
  `session.auth` reports the connection `mode` and the `features` it serves, and MCP hides tools a
  connection cannot serve. `launch({ options })` passes runtime options (IPC value channels, main console,
  click listeners) to a launched app through `EAB_OPTIONS`, so they work in Launch mode too. New limitation
  code `degraded`.

### Patch Changes

- Fixes found driving a large bundled React app:
  
  - Snapshots no longer fold a page's own content at the top level, where there is no ref to expand it:
    only a list of like items (mostly one role) folds there.
  - Log entries point at the app code that wrote them: frames of console wrappers (a DevTools extension's
    hook, an error reporter's console patch, dependencies) are passed over, ten frames are kept, and
    entries carry a `column` (protocol 1.1) so locations without a stack are source-mapped too.
  - Source maps of large bundles are found: only the end of a script is read for its
    `sourceMappingURL`, maps up to 32 MB are read, and the cache is bounded by size as well as count.
  - Exported Playwright tests find windows by the bridge's target names (slugs of file name or title).
  - Attach mode reports the app's name, version and main process id, and says why no store is found
    when the page loaded before attaching.
- Updated dependencies
- Updated dependencies [c4fa0ec]
- Updated dependencies [22096cf]
- Updated dependencies [26ba027]
- Updated dependencies [c4fa0ec]
- Updated dependencies [1dda16c]
- Updated dependencies [2ee5a5c]
- Updated dependencies [f77c7a9]
- Updated dependencies [1c24fab]
- Updated dependencies [b85cb50]
  - @electron-agent-bridge/core@1.1.0-rc.0
  - @electron-agent-bridge/electron@1.1.0-rc.0
