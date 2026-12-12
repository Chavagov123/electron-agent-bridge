---
'@electron-agent-bridge/mcp': minor
---

Tools join the app on their own when no session is open and exactly one bridge-enabled app is running,
as `session connect` would; with several apps, or after `session close`, they still ask for a connect.
An agent no longer spends its first two turns on `session list` and `session connect`.

`app action=window` also takes `target`, a page id or name from `targets`, and controls the window that
shows it. Before, an agent had to map a page (`wc4`) to its window id (`2`) through `app action=info`.
