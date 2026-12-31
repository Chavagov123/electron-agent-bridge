---
'@electron-agent-bridge/core': minor
'@electron-agent-bridge/electron': minor
'@electron-agent-bridge/mcp': minor
'@electron-agent-bridge/attach': patch
---

Permissions: the bridge sees every permission request a page makes (camera and microphone, location, notifications, MIDI…) and can answer it by rule. Protocol 1.4 adds `permission.policy` (`interact`: per permission, or `*` for the rest, `allow`, `deny` or `app`), `permission.list` and `permission.wait` (`observe`). Under `app` (the default) the app's own handler still answers, or Electron's default; the app's handlers are kept even though the bridge installs its own, and given back when the bridge stops. Rules answer permission checks too; `*` leaves `openExternal` and device access to the app unless a rule names them. While no rule applies the bridge changes nothing (requests are recorded only when the app has its own handler). Reset and disconnect drop the rules. Through MCP, `app action=permissions` lists requests, and with `permission` and `policy` sets a rule. Not available in attach mode.
