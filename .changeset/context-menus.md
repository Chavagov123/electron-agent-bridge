---
'@electron-agent-bridge/core': minor
'@electron-agent-bridge/electron': minor
'@electron-agent-bridge/mcp': minor
---

Context menus: the bridge sees the right-click menu the app pops up (it still shows as before). The new `menu.read` lists its items, or those of the application menu, and `menu.click` with `menu: "context"` closes the native menu and clicks an item. Through MCP, `app action=menu context=true` lists the open context menu, and with `menuPath` or `menuId` clicks an item; `action=menu` without an item now lists the application menu. Not available in attach mode.
