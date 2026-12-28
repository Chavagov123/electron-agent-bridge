---
'@electron-agent-bridge/core': minor
'@electron-agent-bridge/electron': minor
'@electron-agent-bridge/mcp': minor
'@electron-agent-bridge/attach': patch
---

Clipboard: protocol 1.4 adds `clipboard.read` (text, HTML, formats and image size) and `clipboard.write` (text, HTML or both), both at `interact`, since the clipboard holds what the user copied in other programs. Before its first write the bridge keeps what the clipboard held and puts it back on reset, disconnect and stop, unless something else was copied since. Works with both Electron clipboard APIs (the synchronous one up to Electron 39, the `ClipboardItem` one from 40). Through MCP, `app action=clipboard` shows the clipboard and `app action=clipboard text="…"` copies text. Not available in attach mode, which now also names the main-process-only methods it lacks.
