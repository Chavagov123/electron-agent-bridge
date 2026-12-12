---
'@electron-agent-bridge/mcp': minor
---

Tools join the app on their own when no session is open and exactly one bridge-enabled app is running,
as `session connect` would; with several apps, or after `session close`, they still ask for a connect.
An agent no longer spends its first two turns on `session list` and `session connect`. A tool that only
reads (`snapshot`, `find`, `wait_for`, `screenshot`, `targets`, `logs`, `network`, `ipc`) joins as an
observer, so it never takes control from another client such as the `eab` CLI; the first tool that acts
reconnects as controller. `eab-mcp --no-auto-connect` turns joining off.

Behaviour change: before, every tool but `session` failed with "not connected to an app" until the agent
connected. Code that relied on that error, to connect on its own terms first, should start the server with
`--no-auto-connect`.

A `session connect` that overlaps a `session close` no longer leaves a connection open after the close.

`app action=window` also takes `target`, a page id or name from `targets`, and controls the window that
shows it. Before, an agent had to map a page (`wc4`) to its window id (`2`) through `app action=info`.
