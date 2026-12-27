# @electron-agent-bridge/core


## 1.3.0

### Minor Changes

- 7605815: Context menus: the bridge sees the right-click menu the app pops up (it still shows as before). The new `menu.read` lists its items, or those of the application menu, and `menu.click` with `menu: "context"` closes the native menu and clicks an item. Through MCP, `app action=menu context=true` lists the open context menu, and with `menuPath` or `menuId` clicks an item; `action=menu` without an item now lists the application menu. Not available in attach mode.
- 5fb07ab: Downloads: every download is recorded, and a policy decides what happens to the next ones. `save` saves them without a save dialog into a folder the bridge owns, `cancel` cancels them, and `app` (the default) leaves them to the app. An agent can wait for a download to finish and read the file back. Protocol 1.3 adds `download.policy` (`interact`), `download.list`, `download.wait` and `download.read` (`observe`). The MCP `app` tool gains `action=downloads` (with `policy`) and `action=download` (with `read`). Reset and disconnect go back to `app` and delete the saved files. Not available in attach mode.
- 28b90b4: Network mocking: answer matching page requests with a fake response (status, headers, a text or JSON body) or a network error, optionally after a delay or only a set number of times. The MCP server has a new `mock` tool (add, list, remove, clear), flows have a `mock` step (exported to Playwright as `route`), and protocol 1.3 adds `network.mock.add`, `network.mock.list` and `network.mock.remove` at the `interact` capability. It works in every mode, attach included. Rules cover every page, or one, until removed, until the session resets or until the controlling client disconnects; requests they answered show as `mocked` in `network`. Cross-origin answers get CORS headers for the page's origin. Only data and asset requests (XHR, fetch, images, media, fonts, stylesheets and the like) get fake responses; pages, scripts and workers reach the network unchanged, since a fake one would run code in the app, though a `fail` rule can still block them. Requests of the main process, workers and cross-origin iframes are not mocked.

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

## 1.1.2

### Patch Changes

- e537ec5: - `record.start` waits until each page is actually recording (for up to 2 s a page): a page that had
    only just loaded could miss the user's first actions while recording was reported as started.
  - Inferred IPC schemas treat keys named like `Object.prototype` members (`__proto__`, `toString`) as
    ordinary fields: such a key no longer corrupts the schema.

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

## 1.1.0

First stable release: everything in 1.1.0-rc.0 (below).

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
