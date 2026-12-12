---
'@electron-agent-bridge/core': minor
'@electron-agent-bridge/engine': minor
'@electron-agent-bridge/page-agent': minor
'@electron-agent-bridge/mcp': minor
---

`act` takes `dismiss`: locators of popups to click away when they block a step (protocol 1.2). While a
step waits for its element and finds it covered or hidden, a `dismiss` locator is clicked with trusted
input only if it belongs to what blocks the element: the popup covering it (they share a container the
element is not in) or an open modal the element is not in. A matching button elsewhere on the page, or
in the dialog the element is in, is never clicked; when a `dismiss` locator matches several elements, the
first that qualifies is clicked. The step
then waits until the popup has gone (it may fade out) and goes on at once, instead of waiting out its
timeout and reporting `OCCLUDED`. Each step reports what it clicked away (`dismissed`). In `act` output,
the step line says how many popups it clicked away, on failures too, and their names are listed as
untrusted page text. A popup that keeps coming back is clicked away at most three times per step.
Runtimes older than protocol 1.2 ignore the field.
