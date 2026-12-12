---
'@electron-agent-bridge/page-agent': patch
---

Locators and `find` match table rows by their content, as ARIA allows and other role locators do:
`{ role: 'row', name: 'Item 437' }` now finds the row whose cells read "437 Item 437 59.00". The match is
described by that content, so the answer is in the `find` result. Rows in snapshots stay unnamed, so
outlines of large tables do not grow.
