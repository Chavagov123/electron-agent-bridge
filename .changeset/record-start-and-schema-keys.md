---
'@electron-agent-bridge/core': patch
'@electron-agent-bridge/engine': patch
---

- `record.start` waits until each page is actually recording (for up to 2 s a page): a page that had
  only just loaded could miss the user's first actions while recording was reported as started.
- Inferred IPC schemas treat keys named like `Object.prototype` members (`__proto__`, `toString`) as
  ordinary fields: such a key no longer corrupts the schema.
