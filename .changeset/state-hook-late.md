---
'@electron-agent-bridge/electron': patch
'@electron-agent-bridge/engine': patch
'@electron-agent-bridge/page-agent': patch
---

`state.read` says when the devtools shim reached a page after its scripts had started, instead of silently
listing fewer stores: a `partial` limitation names the cause and asks for a reload, which brings the
stores built with devtools support. This could happen, rarely, on a page's first load (issue #9).
Registered stores were never affected.

If the bridge cannot attach to a new page's debugger, it now tries again as soon as the page starts
navigating, before the document commits, so scripts for new documents still reach it. With
`EAB_DEBUG=1`, the runtime prints why the first attach failed.
