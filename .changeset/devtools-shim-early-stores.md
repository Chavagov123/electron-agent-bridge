---
'@electron-agent-bridge/electron': patch
---

State reading no longer misses stores that a page creates while it loads: the state hook now also runs from a session preload, before page scripts, so the Redux DevTools and Zustand devtools shims see stores created at page load.
