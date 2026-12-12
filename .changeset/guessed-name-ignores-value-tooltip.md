---
'@electron-agent-bridge/page-agent': patch
---

A field whose only name is a `title` repeating its own value is treated as unnamed. Some apps set `title`
to whatever was typed, so a grid's quantity field used to show as `textbox "3": "3"` after typing, and a
locator by its column (`{ role: 'textbox', name: 'Qty' }`) stopped matching. It now keeps its guessed
name, `textbox "Qty" (guessed): "3"`, before and after typing. A `title` that differs from the value still
names the field.
