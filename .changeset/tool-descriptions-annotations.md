---
'@electron-agent-bridge/mcp': minor
---

Better tool definitions for agents. Every MCP tool now has a `title` and annotations (`readOnlyHint`,
`destructiveHint`, `openWorldHint`). Each description says when to use a sibling tool instead, whether
the tool changes the app, and what it returns. `session` documents `attach`. The compact profile adds
short notes to common parameters, gives `session`, `app` and `dialogs` their own compact schemas, and
drops the repeated `$schema` URL. The compact tool list grows from about 11.7k to 13.5k characters.
`describeTools(profile)` lists every tool as `tools/list` would advertise it, for tooling. Measured with
TDQS (see docs/tool-quality.md), the compact profile's overall score goes from 3.4 to 4.0.
