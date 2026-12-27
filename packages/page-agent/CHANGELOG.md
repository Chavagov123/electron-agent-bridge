# @electron-agent-bridge/page-agent


## 1.3.0

No changes in this release.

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

- 8aea8d5: Locators and `find` match table rows by their content, as ARIA allows and other role locators do:
  `{ role: 'row', name: 'Item 437' }` now finds the row whose cells read "437 Item 437 59.00". The match is
  described by that content, so the answer is in the `find` result. Rows in snapshots stay unnamed, so
  outlines of large tables do not grow.
- 842d8e3: `find` shows the table row a match is in: `cell "Item 437" [e2689] in row "437 Item 437 59.00 Edit 437"
  [e2688]`. A cell found by its text now answers a question about its row (its price, its status) in the
  same call, and the row's ref zooms into it with snapshot `root`. Before, an agent had to read the whole
  table to find the row's other cells, and on large tables it misread columns.
- 1be2cdf: A field whose only name is a `title` repeating its own value is treated as unnamed. Some apps set `title`
  to whatever was typed, so a grid's quantity field used to show as `textbox "3": "3"` after typing, and a
  locator by its column (`{ role: 'textbox', name: 'Qty' }`) stopped matching. It now keeps its guessed
  name, `textbox "Qty" (guessed): "3"`, before and after typing. A `title` that differs from the value still
  names the field.
- 7ed80f1: Steps settle sooner on pages with script-driven animations. After each step the bridge waits for the
  DOM to be quiet, and an element whose `style` is rewritten every frame (a toast's progress bar, a
  carousel) kept the page from ever being quiet, so every step waited the full 500 ms cap. Now an
  element's first few `style` changes still count (a dialog shown through `style` is waited for), and
  its further `style` changes do not, unless they show or hide it (display, visibility or opacity: a
  fade is still waited for; or whether it has a size in view). A dialog or fixed-position element (a
  drawer sliding in) counts while its box still moves. The check reads the rendered element and writes to
  no element, so a strict Content-Security-Policy does not affect it. Other changes during the animation still count. On a real app,
  the step after Save went from 519 ms to about 240 ms.

## 1.1.2

No changes in this release.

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
- Flow recorder and Playwright export. `record.start` / `record.events` / `record.stop` capture what
  users do in the app's pages (clicks, field values, checkbox/select changes, command keys) and what
  agents run with `act`, each with a locator that outlives refs; password values are never recorded.
  `eab record --out flow.yaml` and the MCP `session` actions `recordStart`/`recordStop` turn that into a
  flow. `eab export <flow> --playwright` (or `toPlaywright(flow)`) writes the flow as a Playwright test
  for Electron. `stringifyFlow` and `flowFromRecording` are new in `@electron-agent-bridge/client`.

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
