---
'@electron-agent-bridge/page-agent': patch
'@electron-agent-bridge/mcp': patch
---

`find` shows the table row a match is in: `cell "Item 437" [e2689] in row "437 Item 437 59.00 Edit 437"
[e2688]`. A cell found by its text now answers a question about its row (its price, its status) in the
same call, and the row's ref zooms into it with snapshot `root`. Before, an agent had to read the whole
table to find the row's other cells, and on large tables it misread columns.
