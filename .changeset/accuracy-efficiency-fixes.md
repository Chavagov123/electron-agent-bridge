---
'@electron-agent-bridge/core': patch
'@electron-agent-bridge/page-agent': patch
'@electron-agent-bridge/electron': patch
---

Accuracy, privacy and efficiency fixes, each measured against the previous release:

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
