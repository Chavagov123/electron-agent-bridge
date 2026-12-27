---
'@electron-agent-bridge/core': minor
'@electron-agent-bridge/electron': minor
'@electron-agent-bridge/mcp': minor
---

Downloads: every download is recorded, and a policy decides what happens to the next ones. `save` saves them without a save dialog into a folder the bridge owns, `cancel` cancels them, and `app` (the default) leaves them to the app. An agent can wait for a download to finish and read the file back. Protocol 1.3 adds `download.policy` (`interact`), `download.list`, `download.wait` and `download.read` (`observe`). The MCP `app` tool gains `action=downloads` (with `policy`) and `action=download` (with `read`). Reset and disconnect go back to `app` and delete the saved files. Not available in attach mode.
