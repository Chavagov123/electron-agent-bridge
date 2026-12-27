# @electron-agent-bridge/mcp


## 1.3.0

### Minor Changes

- 7605815: Context menus: the bridge sees the right-click menu the app pops up (it still shows as before). The new `menu.read` lists its items, or those of the application menu, and `menu.click` with `menu: "context"` closes the native menu and clicks an item. Through MCP, `app action=menu context=true` lists the open context menu, and with `menuPath` or `menuId` clicks an item; `action=menu` without an item now lists the application menu. Not available in attach mode.
- 5fb07ab: Downloads: every download is recorded, and a policy decides what happens to the next ones. `save` saves them without a save dialog into a folder the bridge owns, `cancel` cancels them, and `app` (the default) leaves them to the app. An agent can wait for a download to finish and read the file back. Protocol 1.3 adds `download.policy` (`interact`), `download.list`, `download.wait` and `download.read` (`observe`). The MCP `app` tool gains `action=downloads` (with `policy`) and `action=download` (with `read`). Reset and disconnect go back to `app` and delete the saved files. Not available in attach mode.
- 28b90b4: Network mocking: answer matching page requests with a fake response (status, headers, a text or JSON body) or a network error, optionally after a delay or only a set number of times. The MCP server has a new `mock` tool (add, list, remove, clear), flows have a `mock` step (exported to Playwright as `route`), and protocol 1.3 adds `network.mock.add`, `network.mock.list` and `network.mock.remove` at the `interact` capability. It works in every mode, attach included. Rules cover every page, or one, until removed, until the session resets or until the controlling client disconnects; requests they answered show as `mocked` in `network`. Cross-origin answers get CORS headers for the page's origin. Only data and asset requests (XHR, fetch, images, media, fonts, stylesheets and the like) get fake responses; pages, scripts and workers reach the network unchanged, since a fake one would run code in the app, though a `fail` rule can still block them. Requests of the main process, workers and cross-origin iframes are not mocked.

### Patch Changes

- Updated dependencies [7605815]
- Updated dependencies [5fb07ab]
- Updated dependencies [28b90b4]
  - @electron-agent-bridge/core@1.3.0
  - @electron-agent-bridge/attach@1.3.0
  - @electron-agent-bridge/client@1.3.0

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
- b3c2af1: Better tool definitions for agents. Every MCP tool now has a `title` and annotations (`readOnlyHint`,
  `destructiveHint`, `openWorldHint`). Each description says when to use a sibling tool instead, whether
  the tool changes the app, and what it returns. `session` documents `attach`. The compact profile adds
  short notes to common parameters, gives `session`, `app` and `dialogs` their own compact schemas, and
  drops the repeated `$schema` URL. The compact tool list grows from about 11.7k to 13.5k characters.
  `describeTools(profile)` lists every tool as `tools/list` would advertise it, for tooling. Measured with
  TDQS (see docs/tool-quality.md), the compact profile's overall score goes from 3.4 to 4.0.
- 842d8e3: Tools join the app on their own when no session is open and exactly one bridge-enabled app is running,
  as `session connect` would; with several apps, or after `session close`, they still ask for a connect.
  An agent no longer spends its first two turns on `session list` and `session connect`. Joining asks for
  control like `session connect`: it never takes control from a client that has it (the server then joins as
  an observer), but while the server holds control, a client that connects later (such as the `eab` CLI)
  observes. `eab-mcp --no-auto-connect` turns joining off.
  
  Behaviour change: MCP tools now join the only running app on their own. Before, every tool but `session`
  failed with "not connected to an app" until the agent connected. Code that relied on that error, to connect on its own terms first, should start the server with
  `--no-auto-connect`.
  
  A `session connect` that overlaps a `session close` no longer leaves a connection open after the close.
  
  `app action=window` also takes `target`, a page id or name from `targets`, and controls the window that
  shows it. Before, an agent had to map a page (`wc4`) to its window id (`2`) through `app action=info`.

### Patch Changes

- 842d8e3: `find` shows the table row a match is in: `cell "Item 437" [e2689] in row "437 Item 437 59.00 Edit 437"
  [e2688]`. A cell found by its text now answers a question about its row (its price, its status) in the
  same call, and the row's ref zooms into it with snapshot `root`. Before, an agent had to read the whole
  table to find the row's other cells, and on large tables it misread columns.
- Updated dependencies [c5974d2]
  - @electron-agent-bridge/core@1.2.0
  - @electron-agent-bridge/client@1.2.0
  - @electron-agent-bridge/attach@1.2.0

## 1.1.2

### Patch Changes

- Dependencies: `@modelcontextprotocol/sdk` 1.32.2 and `yaml` 2.9.1.
- Updated dependencies
- Updated dependencies [e537ec5]
  - @electron-agent-bridge/client@1.1.2
  - @electron-agent-bridge/core@1.1.2
  - @electron-agent-bridge/attach@1.1.2

## 1.1.1

### Patch Changes

- Updated dependencies [97590f3]
  - @electron-agent-bridge/core@1.1.1
  - @electron-agent-bridge/attach@1.1.1
  - @electron-agent-bridge/client@1.1.1

## 1.1.0

First stable release: everything in 1.1.0-rc.0 (below), plus:

### Patch Changes

- `npx -y @electron-agent-bridge/mcp` starts the MCP server directly (the package also installs it as
  `mcp`, next to `eab-mcp` and `eab`), and the package declares its MCP registry name.

## 1.1.0-rc.0

### Minor Changes

- First public release of electron-agent-bridge: Integrated and Launch modes; targets, snapshots and
  deltas, actions and waits, IPC capture, logs and network, application state, main-process control,
  MCP server and `eab` CLI, YAML flows with `eab run`.
- Component state and faster actions. `state.component` (MCP `state action=component ref=…`) reads the
  React or Vue 3 component behind an element: props, state hooks or setup state, and the components around
  it. Actions take fewer round trips: settling and sampling the page are one call, all but the last input
  event of a gesture are posted, and locator lookups are reused while the DOM is unchanged.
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
- Main-process observability. IPC capture also records `utilityProcess` messages (`utility:<name>`),
  `MessagePortMain` messages (`port:p<n>`) and calls into preload APIs exposed through `contextBridge`
  (`bridge:<key>.<fn>`). `ipc.query { schemas: true }` (MCP `ipc schemas=true`) infers each channel's
  argument and result types. `network.query` records the main process's own requests (Node `http`/`https`,
  global `fetch`, Electron `net`) as target `main`, and marks responses served by a service worker. Log
  stacks are mapped to original sources through source maps when read (`logs.sourceMaps`, default on).

### Patch Changes

- Updated dependencies
- Updated dependencies [c4fa0ec]
- Updated dependencies [0d1055e]
- Updated dependencies [22096cf]
- Updated dependencies [c4fa0ec]
- Updated dependencies [c4fa0ec]
- Updated dependencies [1dda16c]
- Updated dependencies [2ee5a5c]
- Updated dependencies [f77c7a9]
- Updated dependencies [b85cb50]
  - @electron-agent-bridge/core@1.1.0-rc.0
  - @electron-agent-bridge/client@1.1.0-rc.0
  - @electron-agent-bridge/attach@1.1.0-rc.0
