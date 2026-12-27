# @electron-agent-bridge/electron


## 1.3.0

### Minor Changes

- 7605815: Context menus: the bridge sees the right-click menu the app pops up (it still shows as before). The new `menu.read` lists its items, or those of the application menu, and `menu.click` with `menu: "context"` closes the native menu and clicks an item. Through MCP, `app action=menu context=true` lists the open context menu, and with `menuPath` or `menuId` clicks an item; `action=menu` without an item now lists the application menu. Not available in attach mode.
- 5fb07ab: Downloads: every download is recorded, and a policy decides what happens to the next ones. `save` saves them without a save dialog into a folder the bridge owns, `cancel` cancels them, and `app` (the default) leaves them to the app. An agent can wait for a download to finish and read the file back. Protocol 1.3 adds `download.policy` (`interact`), `download.list`, `download.wait` and `download.read` (`observe`). The MCP `app` tool gains `action=downloads` (with `policy`) and `action=download` (with `read`). Reset and disconnect go back to `app` and delete the saved files. Not available in attach mode.
- 28b90b4: Network mocking: answer matching page requests with a fake response (status, headers, a text or JSON body) or a network error, optionally after a delay or only a set number of times. The MCP server has a new `mock` tool (add, list, remove, clear), flows have a `mock` step (exported to Playwright as `route`), and protocol 1.3 adds `network.mock.add`, `network.mock.list` and `network.mock.remove` at the `interact` capability. It works in every mode, attach included. Rules cover every page, or one, until removed, until the session resets or until the controlling client disconnects; requests they answered show as `mocked` in `network`. Cross-origin answers get CORS headers for the page's origin. Only data and asset requests (XHR, fetch, images, media, fonts, stylesheets and the like) get fake responses; pages, scripts and workers reach the network unchanged, since a fake one would run code in the app, though a `fail` rule can still block them. Requests of the main process, workers and cross-origin iframes are not mocked.

### Patch Changes

- 593a79a: State reading no longer misses stores that a page creates while it loads: the state hook now also runs from a session preload, before page scripts, so the Redux DevTools and Zustand devtools shims see stores created at page load.
- Updated dependencies [7605815]
- Updated dependencies [5fb07ab]
- Updated dependencies [28b90b4]
  - @electron-agent-bridge/core@1.3.0
  - @electron-agent-bridge/engine@1.3.0
  - @electron-agent-bridge/page-agent@1.3.0

## 1.2.0

### Patch Changes

- Updated dependencies [c5974d2]
- Updated dependencies [119bae7]
- Updated dependencies [8aea8d5]
- Updated dependencies [842d8e3]
- Updated dependencies [1be2cdf]
- Updated dependencies [7ed80f1]
  - @electron-agent-bridge/core@1.2.0
  - @electron-agent-bridge/engine@1.2.0
  - @electron-agent-bridge/page-agent@1.2.0

## 1.1.2

### Patch Changes

- Updated dependencies [e537ec5]
  - @electron-agent-bridge/core@1.1.2
  - @electron-agent-bridge/engine@1.1.2
  - @electron-agent-bridge/page-agent@1.1.2

## 1.1.1

### Patch Changes

- 97590f3: Accuracy, privacy and efficiency fixes, each measured against the previous release:
  
  - IPC shapes and inferred schemas no longer write out object keys that are data (file paths, URLs, emails,
    UUIDs, hashes): they are counted and typed (`[path ×12]: {size: number}`), and never run through an
    unbounded regex. Any key with a backslash is a path; single-slash field names such as `text/plain` stay
    names. Plain objects and arrays skip the builtin checks, so recording a message is as fast as before or
    faster.
  - When `NODE_OPTIONS=--require …/inject` is set by hand (not by `eab launch`), the inject now removes its
    own `--require` too, so the app's child processes no longer load the bridge. Both paths remove the entry
    as a whole option and keep every other option as written. An app that restarts itself with
    `app.relaunch()` now comes back without the bridge.
  - IPC pairing keys include the renderer process, as frame routing ids are unique only per process: an
    out-of-process iframe can no longer pair with, or clear, another frame's messages. A frame that loads a
    new document forgets the ids still waiting for its old document (a new main document, for every frame),
    so they can no longer pair as `exact` with the new document's messages. Only ids queued before the
    navigation started are forgotten, so what the new document's preload sends at load always pairs.
  - IPC error text is clipped to 500 characters on the main side too, never splitting a surrogate pair.
  - Snapshot deltas: the latest cursor of each scope survives snapshots of other scopes (same memory).
  - The IPC feed behind act observations and `wait_for ipc` no longer builds the channel catalogue it never
    reads (2–60× faster per call).
- Updated dependencies [97590f3]
  - @electron-agent-bridge/core@1.1.1
  - @electron-agent-bridge/page-agent@1.1.1
  - @electron-agent-bridge/engine@1.1.1

## 1.1.0

First stable release: everything in 1.1.0-rc.0 (below), plus:

### Patch Changes

- `@electron-agent-bridge/electron/register` loads the runtime of the main entry instead of bundling its
  own copy: the package is about 40% smaller (676 KB packed, from 1.1 MB), and `register` and
  `enableAgentBridge` now share one runtime instance.

## 1.1.0-rc.0

### Minor Changes

- First public release of electron-agent-bridge: Integrated and Launch modes; targets, snapshots and
  deltas, actions and waits, IPC capture, logs and network, application state, main-process control,
  MCP server and `eab` CLI, YAML flows with `eab run`.
- Component state and faster actions. `state.component` (MCP `state action=component ref=…`) reads the
  React or Vue 3 component behind an element: props, state hooks or setup state, and the components around
  it. Actions take fewer round trips: settling and sampling the page are one call, all but the last input
  event of a gesture are posted, and locator lookups are reused while the DOM is unchanged.
- Workers, service workers and cross-site iframes: the runtime auto-attaches to their sessions and records
  their console output and requests (ids like `wc3:w1`). Workers and service workers are listed by
  `targets` as kinds `worker` and `serviceWorker`; page tools refuse them with `UNSUPPORTED`.
- Lighter under floods: log entries are sized without serializing them, URLs with nothing to redact are
  not parsed, and plain console calls skip the schema walk. Each page's console is recorded at up to
  1,000 messages per second (bursts of 2,000); what goes over is counted and reported. Every fixture
  can measure the main event-loop delay; the perf spec now covers IPC and console floods.
- Flow recorder and Playwright export. `record.start` / `record.events` / `record.stop` capture what
  users do in the app's pages (clicks, field values, checkbox/select changes, command keys) and what
  agents run with `act`, each with a locator that outlives refs; password values are never recorded.
  `eab record --out flow.yaml` and the MCP `session` actions `recordStart`/`recordStop` turn that into a
  flow. `eab export <flow> --playwright` (or `toPlaywright(flow)`) writes the flow as a Playwright test
  for Electron. `stringifyFlow` and `flowFromRecording` are new in `@electron-agent-bridge/client`.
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
- Offscreen windows (`webPreferences.offscreen`) are targets of kind `offscreen`: snapshots, actions and
  screenshots work on them; they are never the default target.

### Patch Changes

- Fixes found driving a large bundled app:
  
  - Source maps are read, parsed and resolved in a worker thread, so the app's main process never stops
    for them (before, the first `logs.query` on a large bundle blocked it for seconds). A query waits up
    to 2 s; if maps are still loading it returns entries as recorded with a `partial` limitation. The
    `StackMapper` port is now batched and asynchronous (`mapAll`); `LocationMapper` is the synchronous
    form.
  - Frames in a message's text are mapped too. React's component stack in its warnings is one example.
    When a warning's own stack is all dependencies, the first app component in the text gives its
    location.
  - `sendSync`: the main-side record now carries the value a listener sets on `event.returnValue` as the
    response, so inferred IPC types include the reply. This works on every supported Electron, and the
    reply still reaches the renderer unchanged.
  - `main.eval` errors show the caller's stack, from the error line to the expression's frame, without the
    bridge's wrapper or file paths.
  - The limitation for messages stored before capture started says they carry only their top frame.
  - A page loaded from a `data:` URL (an app's HTML dialog window) is named after its title, not its
    content.
  - A page blocked on an unanswered `ipcRenderer.sendSync` (an app's dialog window is open) no longer
    hangs page calls until the client gives up: they fail with `TIMEOUT`, naming the channel, saying
    whether the call ran, and listing the other targets to answer first. It counts as blocked after 1 s
    when a window opened meanwhile (its dialog), after 5 s otherwise, and only if a probe evaluation fails.
  - Clients on protocol 1.0 get results they can read: new target kinds (workers, service workers,
    offscreen pages) are listed as `other`, and IPC records of the new kinds are left out.
  - A page holding an older agent that cannot be replaced is no longer reinstalled on every call.
  - `session attach` keeps an app this session launched running, and a close while attaching no longer
    brings the session back. MCP paging cursors are per attach, so a new attach does not skip records.
  - Stackless renderer exceptions keep their column, so they are source-mapped again; an inline source
    map followed by another line (a `sourceURL`) is found again.
  - The console-flood and refused-recording `dropped` limitations cover only the page and range a query
    returns, instead of every drop since the app started.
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
- Updated dependencies [5a0e340]
- Updated dependencies [1c24fab]
- Updated dependencies [b85cb50]
  - @electron-agent-bridge/core@1.1.0-rc.0
  - @electron-agent-bridge/page-agent@1.1.0-rc.0
  - @electron-agent-bridge/engine@1.1.0-rc.0
