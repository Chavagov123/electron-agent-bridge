---
'@electron-agent-bridge/core': minor
'@electron-agent-bridge/engine': minor
'@electron-agent-bridge/electron': minor
'@electron-agent-bridge/attach': minor
'@electron-agent-bridge/client': minor
'@electron-agent-bridge/mcp': minor
---

Network mocking: answer matching page requests with a fake response (status, headers, a text or JSON body) or a network error, optionally after a delay or only a set number of times. The MCP server has a new `mock` tool (add, list, remove, clear), flows have a `mock` step (exported to Playwright as `route`), and protocol 1.3 adds `network.mock.add`, `network.mock.list` and `network.mock.remove` at the `interact` capability. It works in every mode, attach included. Rules cover every page, or one, until removed, until the session resets or until the controlling client disconnects; requests they answered show as `mocked` in `network`. Cross-origin answers get CORS headers for the page's origin. Requests of the main process, workers and cross-origin iframes are not mocked.
