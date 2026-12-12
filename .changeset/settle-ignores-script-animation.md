---
'@electron-agent-bridge/page-agent': patch
---

Steps settle sooner on pages with script-driven animations. After each step the bridge waits for the
DOM to be quiet, and an element whose `style` is rewritten every frame (a toast's progress bar, a
carousel) kept the page from ever being quiet, so every step waited the full 500 ms cap. Now an
element's first few `style` changes still count (a dialog shown through `style` is waited for), and
its further `style` changes do not, unless they show or hide it (display, visibility or opacity: a
fade is still waited for; or whether it has a size in view). A dialog or fixed-position element (a
drawer sliding in) counts while its box still moves. The check reads the rendered element and writes to
no element, so a strict Content-Security-Policy does not affect it. Other changes during the animation still count. On a real app,
the step after Save went from 519 ms to about 240 ms.
