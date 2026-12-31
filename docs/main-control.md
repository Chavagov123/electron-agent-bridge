# Main-process control

The `app` tool (`app.info`, `window.control`, `menu.click`, `menu.read`, downloads, clipboard, permissions), and, only where the app grants the `eval`
capability, the `dialogs` and `eval` tools (`dialog.stub`, `main.eval`).

## App, windows, menus (capabilities `observe` / `interact`)

- **`app.info`**: name, version, Electron/Chrome/Node versions, platform, packaged or not, pid, and every
  window (id, page target, title, visible, focused, minimized, bounds).
- **`window.control`**: `focus`, `show`, `hide`, `minimize`, `maximize`, `restore`, `close` (the app's
  `close` handlers still run and may prevent it), `setBounds` (any of x, y, width, height).
- **`menu.click`**: an application-menu item by `id` or by label path (`["File", "Open…"]`; mnemonics
  `&`, trailing `…`/`...` and case are ignored). The item's own click handler runs with the focused
  window, as for a user. Disabled or hidden items (or menus on the way) fail with `DISABLED` / `HIDDEN`;
  a missing one with `NOT_FOUND` listing the items that exist there.
- **`menu.read`** (1.3): every item of the application menu, depth first, with its label path, `id`,
  type, enabled, visible, checked (checkboxes and radios) and accelerator. Separators are left out; at
  most 500 items.

### Context menus (1.3)

Apps build right-click menus in the main process (`webContents.on('context-menu')`, then
`menu.popup()`), so they are not in the page and `snapshot` cannot see them. The bridge wraps
`Menu.prototype.popup` and delegates: the menu still shows as before, and the bridge remembers the one
open until it closes.

1. Right-click the element with `action.run` (`click` with `button: "right"`), or `act` through MCP.
2. `menu.read` with `menu: "context"` lists its items (`open: false` when none is open).
3. `menu.click` with `menu: "context"` and an `id` or label path closes the native menu, then runs the
   item's click handler with the menu's window, as for a user. The same `DISABLED`, `HIDDEN` and
   `NOT_FOUND` rules apply; with no menu open it fails with `NOT_FOUND`.

Through MCP: `app action=menu context=true` lists the open menu, and adding `menuPath` or `menuId`
clicks an item. Without `context`, the same works for the application menu. A menu shown other ways
(a tray icon's `popUpContextMenu`) is not seen. The runtime in the app must be 1.3 or later: the MCP server refuses a context-menu click against an older one, which would ignore `menu` and click the application-menu item instead. Attach mode has no context menus, because it has no
code in the main process.

## Downloads (1.3)

Every download of every session is recorded as it starts, progresses and ends. `download.list` returns
them, oldest first, with id (`d1`…), URL (secret-looking query values redacted), file name, MIME type,
bytes, state (`progressing`, `completed`, `cancelled`, `interrupted`), the page that started it and
the policy it met. The policy (`download.policy`, capability `interact`) decides what happens to the
next downloads:

| Policy | What happens |
|---|---|
| `app` (default) | Nothing changes: the app's own `will-download` handler decides; without one, Electron shows a save dialog, which blocks the agent until someone answers it. |
| `save` | Saved without a dialog, each into its own folder under a temporary directory the bridge owns. |
| `cancel` | Cancelled at once. |

`download.wait` (default 10 s, at most 60 s) returns once a download is over: the one with `id`, or else
the oldest one no earlier wait returned, optionally only those whose URL matches a `url` glob. So
"click Export, then wait" works even when the download finished before the wait began. On a timeout
under policy `app`, the hint says a save dialog may be open.

`download.read` returns the content of a completed download the bridge saved (text by default, or
`base64`; 64 KB by default, at most 1 MB, with `truncated` and the file size). It reads nothing outside
the bridge's own folder, so files the app saved elsewhere cannot be read. If the app sets its own save
path in its `will-download` handler after the bridge did, the app's choice wins and the download is not
readable. `session.reset`, the controlling client disconnecting and the bridge stopping put the policy
back to `app`, forget the downloads and delete the files the bridge saved.

Through MCP, `app action=downloads policy=save` sets the policy and lists downloads, and
`app action=download read=true` waits for the next download and shows its text. Downloads need the
runtime in the main process, so attach mode does not have them.

## Clipboard (1.4)

The bridge reads and writes the system clipboard from the main process, so an agent can check what a
Copy button copied and paste test data into the app. The clipboard is shared with every other program
of the user, so both methods need `interact`: an observer never sees what the user copied elsewhere.

- **`clipboard.read`** returns the text, the HTML when there is some, the formats on the clipboard
  (`text/plain`, `text/html`, `image/png`…) and the size of an image (not its pixels). Text and HTML
  are clipped to `maxChars` (64 KB by default, at most 1 MB), with `truncated`. Reading changes nothing.
- **`clipboard.write`** replaces the clipboard with `text`, `html` or both.

Before its first write the bridge keeps everything the clipboard held: text, HTML, RTF and images.
`session.reset`, the controlling client disconnecting and the bridge stopping put that back, but only
while the clipboard still holds the bridge's last write. If the app or the user copied something since,
that is kept: the bridge never overwrites a newer copy. Operations run one at a time, so a read right
after a reset sees the clipboard put back. When the app quits, the clipboard is put back too: at once
with the older API (Electron 35 to 39); with the newer one (40 and later) the quit waits for it (at most
2 s) and then starts again, so the app's quit handlers run a second time. An app that holds its own
quit (to save data first) is left to finish it. A write the clipboard does not take
(on Windows, while another program holds it open) fails instead of reporting success, so an agent never
pastes what the user had copied by mistake.

To test pasting, write the text, click the field and press the paste shortcut with `act`
(`Control+V`, or `Meta+V` on macOS). On macOS the bridge adds the editing command a real keystroke runs
(`copy`, `cut`, `paste`, `selectAll`, `undo`, `redo`) to `Meta+` shortcuts, which key events alone do
not trigger there.

Through MCP, `app action=clipboard` shows the clipboard (as untrusted text) and
`app action=clipboard text="…"` copies text. The clipboard needs the runtime in the main process, so
attach mode does not have it. Electron 40 and later have a newer, promise-based clipboard API; the
bridge uses whichever one the app's Electron has.

## Permissions (1.4)

When a page asks for the camera or microphone (`media`), location (`geolocation`), notifications, MIDI
and so on, Electron asks the session's permission handler. The bridge sees every such request and can
answer it, so a run neither stalls on the app's own "Allow?" prompt nor depends on what it answers.

- **`permission.list`** (`observe`): the rules, and the requests since the session started (or the
  last reset), oldest first: id (`p1`…), permission, media types for `media`, the page's URL (secret-
  looking query values redacted) and target, the outcome (`allowed`, `denied`, or `pending` while the
  app's handler decides) and who answered (`bridge` or `app`).
- **`permission.policy`** (`interact`): answer one permission from now on, or with `*` every permission
  without a rule of its own: `allow`, `deny`, or `app` (the default: the app's own handler answers, or
  Electron's default, which grants). Rules answer permission checks too (`navigator.permissions.query`,
  and the checks Chromium makes before asking).
- **`permission.wait`** (`observe`, default 10 s, at most 60 s): the oldest request no earlier wait
  returned, optionally of one permission. A permission a check already grants needs no request, so
  only requests show up.

The app keeps its own handlers, and an idle bridge changes nothing. The bridge hooks each session when it
is created, before the app can set handlers. While no rule applies, Electron gets the app's own handlers
(or none, so Electron's default answers): the app's request handler is only wrapped to record what it
answers. Requests are therefore recorded while a rule applies, or when the app has its own request
handler. `*` does not cover `openExternal` (opening other programs) or device access (`hid`, `serial`,
`usb`): they need a rule that names them. `session.reset` and the controlling client disconnecting drop
the rules and forget the requests; the bridge stopping gives every session the app's handlers back.

If the bridge starts after the app is ready (it was enabled late, not through `register`), it did not see
the default session created and cannot know the app's handlers there, so it leaves them alone and
`permission.policy` answers `UNSUPPORTED`.

Through MCP, `app action=permissions` lists rules and requests, and with `permission` and `policy`
(`allow`, `deny` or `app`) sets a rule first. Device pickers (USB, serial, HID, Bluetooth) are not
covered. Attach mode has no permissions: it has no code in the main process.

## Dialog stubs and evaluation (capability `eval`)

Both change how the app behaves or run arbitrary code, so they need `eval`, which no client gets unless
the app (or its launcher) grants it:

```js
// Integrated mode: the app raises its own ceiling.
require('@electron-agent-bridge/electron').enableAgentBridge({ capabilities: ['observe', 'interact', 'eval'] });
```

```sh
# Launch mode: only an explicit launcher option grants it.
eab launch ./node_modules/.bin/electron --allow-eval -- ./my-app
```

From the API: `launch({ executable, allowEval: true })`. Through MCP, `session action=launch allowEval`
works only if the operator started the server with `eab-mcp --allow-eval`; without it, app arguments that
open a debugger (`--inspect*`, `--remote-debugging-*`, `--js-flags`) are refused too. MCP `launch` still
runs the program the agent names: grant that tool only as far as you would let the agent run programs.
The `eval` and `dialogs` tools are listed only while the session has `eval`.

**`dialog.stub`** queues answers for `showOpenDialog`, `showSaveDialog` and `showMessageBox` (the `Sync`
variants too: they get `filePaths`, `filePath` or `response`). While answers are queued, the next dialog
of that kind returns the next answer without showing; then the real dialogs show again. Missing fields
get defaults (`canceled: false`, `filePaths: []`, `response: 0`). `session.reset`, the controlling
client disconnecting, and the bridge stopping all drop the queues and restore Electron's functions.
Code that kept its own reference to a dialog function (`const { showOpenDialog } = dialog`) is not
stubbed.

**Dialogs that are windows.** Many apps draw their own confirm and message boxes in a small modal
`BrowserWindow` (often loaded from a `data:` URL) rather than through `dialog`. `dialog.stub` cannot
answer those; they are ordinary targets: `targets` lists them (named by their title), and `snapshot` and
`act` read and click them like any page. When the page that asked waits for the answer with
`ipcRenderer.sendSync`, it runs nothing until the dialog closes. Page calls to it (snapshot, find, act,
wait, screenshot, state) then fail fast with `TIMEOUT` instead of hanging: the error names the
`sendSync` channel and how long it has waited, says whether the call ran, and lists the other targets
so the agent can answer the dialog first (1.1). A page counts as blocked when its `sendSync` has been
unanswered for over 1 s while a new window opened (its dialog), or for over 5 s otherwise (a slow sync
handler finishes sooner and its calls just wait), and it then fails to run a trivial evaluation within
300 ms. A page that does answer was not blocked: the bridge forgets its waits.

**`main.eval`** runs an expression (`app.getName()`, `await win.webContents.getURL()`) or a function
body (`const w = …; return w.id`) in the main process, with `require` (resolving from the app),
`electron` and `app` in scope. Code without `await` runs under a `vm` timeout (default 5 s, `timeoutMs`
up to 60 s), so an endless loop is interrupted; a returned promise is awaited within the same limit.
Code after an `await` runs on the main event loop and cannot be interrupted: an endless loop there
freezes the app. The result is JSON-safe, bounded and redacted; a throw comes back as `type: "error"`
with its name, message and stack. Expressions are never written to the audit log.
