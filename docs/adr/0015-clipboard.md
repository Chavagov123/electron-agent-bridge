# ADR-0015: The clipboard through the main process, put back after the bridge writes

- Status: accepted
- Date: 2026-12-28
- Evidence: `e2e/specs/clipboard.e2e.ts` (integrated and launch mode, Electron 35 and 45)

## Context
Apps copy things: order ids, links, tables, rich text. An agent checking a Copy button needs to read the
clipboard; an agent testing paste needs to put data on it. The clipboard is not the app's own: it
belongs to the user's whole desktop session, and may hold something sensitive copied from another
program, such as a password.

Two routes were possible:

- **The page** (`navigator.clipboard`): needs a focused document and permission prompts, and runs in
  page context, where page scripts could watch it.
- **The main process:** Electron's `clipboard` module, with no focus or permission needed.

Electron 40 replaced the synchronous main-process API (`readText`, `readHTML`, `write({ text, html })`)
with a promise-based one built on `ClipboardItem`, after the web's Clipboard API. Apps on Electron 35 to
39 still have the old one.

## Decision
- **Main process, both APIs:** protocol 1.4 adds `clipboard.read` and `clipboard.write`. The bridge
  detects which API the app's Electron has and uses it through one small adapter each.
- **`interact` for reading too:** what is on the clipboard may come from any program, so a reader at
  `observe` (a second, observing agent) never sees it.
- **Put back, but never over something newer:** before its first write the bridge keeps everything the
  clipboard held, reading every format eagerly (items of the newer API fetch their data lazily). Reset,
  disconnect and stop put it back, but only while the clipboard still holds the bridge's last write.
- **Quitting puts it back:** with the older, synchronous API (Electron 35 to 39) the clipboard is put
  back during `will-quit` itself, without holding the quit. With the newer API the bridge holds the quit
  (at most 2 s) until it is put back, then quits again, so the app's quit handlers run twice. The check
  runs after the app's own `will-quit` listeners, and an app that held the quit itself is left to
  finish it; the bridge never forces an exit.
- **The user's latest copy:** until a write has taken, each write saves the clipboard again, so a copy
  made after a failed write is the one put back. A write the platform altered (text cut at a NUL) still
  counts as the bridge's, so the user's clipboard is put back after it too.
- **Checked writes:** a write is read back; if the clipboard does not hold it (another program held it
  open), the call fails, so an agent never pastes the user's own data believing it is test data.
- **Partial restore over none:** if the platform refuses one of the saved formats, the common ones
  (text, HTML, PNG) are put back, then the text alone.
- **One at a time:** clipboard operations are queued, so a read right after a reset sees the clipboard
  put back.
- **Paste on macOS:** key events alone do not run editing commands there, so trusted `Meta+` presses of
  C, X, V, A and Z carry the editing command (`copy`, `paste`, …) a real keystroke would run.

## Consequences
- An agent can check what the app copied and paste test data, and a test run leaves the user's
  clipboard as it found it, as long as nothing else copied in between.
- If the app copies after the bridge wrote (the agent clicked Copy), the bridge keeps the app's copy
  instead of putting back the user's. Writing once more before the reset puts the user's back.
- Formats the platform lists but cannot hand over (some private OS formats) are not put back.
- Attach mode has no clipboard: it has no code in the main process.
- Images are reported by size only; their pixels are not returned (screenshots cover visuals).
