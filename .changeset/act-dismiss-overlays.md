---
'@electron-agent-bridge/core': minor
'@electron-agent-bridge/engine': minor
'@electron-agent-bridge/mcp': minor
---

`act` takes `dismiss`: locators of popups to click away when they block a step (protocol 1.2). While a
step waits for its element and finds it covered or hidden, the first `dismiss` locator that can be
clicked is clicked with trusted input, and the step goes on at once instead of waiting out its timeout
and reporting `OCCLUDED`. Each step reports what it clicked away (`dismissed`; in `act` output,
`dismissed button "Remind Later" [e88] first`). A popup that keeps coming back is clicked away at most
three times per step. Runtimes older than protocol 1.2 ignore the field.
