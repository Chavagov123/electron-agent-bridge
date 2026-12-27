# ADR-0014: Downloads through the main process, saved only into the bridge's folder

- Status: accepted
- Date: 2026-12-27
- Evidence: `e2e/specs/download.e2e.ts` (integrated and launch mode, Electron 35 and 45)

## Context
Many apps export files: CSV reports, PDFs, backups. An agent checking an export needs to know a download
happened, and what it contained. Without help, a download in Electron opens a native save dialog
(unless the app picks a path itself), which the agent cannot see or answer, and the flow stalls.

Two routes were possible:

- **CDP** (`Browser.setDownloadBehavior` and the `downloadWillBegin` / `downloadProgress` events). This
  would work in attach mode too, but Electron manages downloads itself, so CDP's control over where
  they go is not reliable there.
- **The main process:** each session's `will-download` event gives the `DownloadItem` itself, which can
  be given a save path without a dialog, cancelled, and followed to its end.

## Decision
Downloads are handled in the main process, next to the other main-process control:

- **Recording:** every session (the default one and those created later) is watched, and each download
  is recorded from start to end. Protocol 1.3 adds `download.list`, `download.wait` and `download.read`
  at `observe`, and `download.policy` at `interact`.
- **Policy:** `app` (the default) changes nothing. `save` saves each download without a dialog into its
  own folder under a temporary directory the bridge creates. `cancel` cancels downloads.
- **Waiting:** `download.wait` without an id returns the oldest finished download no earlier wait
  returned. A download that finished before the wait began is still found, and each one is returned
  only once.
- **Reading:** `download.read` reads only files the bridge saved into its own folder, and only when the
  saved path is still the bridge's when the download ends.
- **Lifetime:** reset, the controller disconnecting and the bridge stopping go back to `app`, forget
  the downloads and delete the bridge's folder.

## Consequences
- An agent can export a file and check its content without a dialog and without knowing where the app
  saves files.
- Attach mode has no downloads: it has no code in the main process.
- Reading sits at `observe`, like snapshots and network metadata. It returns only what the app
  downloaded after the agent chose `save`, never other files on disk.
- If the app chooses its own save path in its `will-download` handler, its choice wins over `save`, and
  the file is not readable through the bridge.
- Policy `app` keeps the app's behaviour, so an app without its own handler still shows a save dialog.
  The wait's timeout hint points to policy `save`.
