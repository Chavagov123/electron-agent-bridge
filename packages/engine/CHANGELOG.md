# @electron-agent-bridge/engine


## 1.3.0

### Minor Changes

- 28b90b4: Network mocking: answer matching page requests with a fake response (status, headers, a text or JSON body) or a network error, optionally after a delay or only a set number of times. The MCP server has a new `mock` tool (add, list, remove, clear), flows have a `mock` step (exported to Playwright as `route`), and protocol 1.3 adds `network.mock.add`, `network.mock.list` and `network.mock.remove` at the `interact` capability. It works in every mode, attach included. Rules cover every page, or one, until removed, until the session resets or until the controlling client disconnects; requests they answered show as `mocked` in `network`. Cross-origin answers get CORS headers for the page's origin. Only data and asset requests (XHR, fetch, images, media, fonts, stylesheets and the like) get fake responses; pages, scripts and workers reach the network unchanged, since a fake one would run code in the app, though a `fail` rule can still block them. Requests of the main process, workers and cross-origin iframes are not mocked.

### Patch Changes

- Updated dependencies [7605815]
- Updated dependencies [5fb07ab]
- Updated dependencies [28b90b4]
  - @electron-agent-bridge/core@1.3.0
  - @electron-agent-bridge/page-agent@1.3.0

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

- 119bae7: `fill` no longer reports success for a value the field does not hold. A field that formats what was typed
  keeps its own formatting, and the step notes it: a phone or card mask ("+919876543210" shown as
  "+91 98765-43210"), a country code or currency symbol added in front ("+1 555-1234", "$12.50"), or a
  change of case. A field that rejected typing still gets the value set directly, but the value is now read
  back.
  
  Behaviour change: `fill` now fails when the value did not stay (a controlled field reverted it, or it shows different
  characters, such as a lost decimal point or sign), with a hint to type the value as the
  field shows it. Before, it succeeded with an "approximate" note.
- Updated dependencies [c5974d2]
- Updated dependencies [8aea8d5]
- Updated dependencies [842d8e3]
- Updated dependencies [1be2cdf]
- Updated dependencies [7ed80f1]
  - @electron-agent-bridge/core@1.2.0
  - @electron-agent-bridge/page-agent@1.2.0

## 1.1.2

### Patch Changes

- e537ec5: - `record.start` waits until each page is actually recording (for up to 2 s a page): a page that had
    only just loaded could miss the user's first actions while recording was reported as started.
  - Inferred IPC schemas treat keys named like `Object.prototype` members (`__proto__`, `toString`) as
    ordinary fields: such a key no longer corrupts the schema.
- Updated dependencies [e537ec5]
  - @electron-agent-bridge/core@1.1.2
  - @electron-agent-bridge/page-agent@1.1.2

## 1.1.1

### Patch Changes

- Updated dependencies [97590f3]
  - @electron-agent-bridge/core@1.1.1
  - @electron-agent-bridge/page-agent@1.1.1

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

### Patch Changes

- More fixes found driving a large bundled React app:
  
  - An Electron `<webview>` shows in its host page's snapshot as `webview "…" [eN] separate target (see
    targets)`, no longer as a cross-origin iframe left out of the snapshot.
  - A combobox that is a `<button>` (Radix and shadcn selects) shows its choice as its value.
  - Recording: a click that opens an overlay (a select's menu, which lands the click on the page and
    hides the page behind it) is recorded on the control that was pressed, with the locator it had
    before the overlay opened; a click on the page itself is not recorded; a `generic` clickable is
    recorded by its text, which other tools (Playwright) can find.
  - An agent left in a page by an older bridge is replaced by the current one (Attach mode to an app
    that kept running); agents that cannot be replaced keep working as before.
  - A page whose title is still its file name (`Index.html`) is named after the file, not that title.
  - Hints: NOT_FOUND mentions that a dialog hides the page behind it; a delta that falls back to a full
    snapshot because `maxLines` changed says so.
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
- Updated dependencies
- Updated dependencies [c4fa0ec]
- Updated dependencies [22096cf]
- Updated dependencies [c4fa0ec]
- Updated dependencies [1dda16c]
- Updated dependencies [2ee5a5c]
- Updated dependencies [f77c7a9]
- Updated dependencies [5a0e340]
- Updated dependencies [b85cb50]
  - @electron-agent-bridge/core@1.1.0-rc.0
  - @electron-agent-bridge/page-agent@1.1.0-rc.0
