# ADR-0016: Permissions through the session's handlers, keeping the app's

- Status: accepted
- Date: 2026-12-31
- Evidence: `e2e/specs/permissions.e2e.ts` (integrated and launch mode, Electron 35 and 45)

## Context
Pages ask for the camera, the microphone, location, notifications and more. Electron passes each request
to the session's permission request handler, and quieter permission checks to its check handler; with
no handler it grants. An app may show its own prompt there, which an agent cannot answer, or grant or
refuse without asking, which an agent cannot change to test the other path.

Electron keeps one handler of each kind per session. Setting one replaces the previous one, and there
is no getter: whoever sets a handler last wins, and nobody can read what was there before.

## Decision
- **Hook at creation:** the bridge hooks each session in `session-created` (the default session
  included; its listener is prepended, so it runs before the app's), before the app can set handlers.
  It replaces the session's two setters with its own, which keep the app's handlers.
- **Idle changes nothing:** while no rule applies, Electron gets the app's handlers, or none, so its
  real default answers; the app's request handler is only wrapped, to record what it answers. The
  bridge's own handlers go in while a rule applies, and come out when the last rule is dropped.
- **Rules:** protocol 1.4 adds `permission.policy` (`interact`): per permission, or `*` for the rest,
  `allow`, `deny` or `app`. Under `app` the app's handler answers, or Electron's default (grant) when it
  has none. Rules answer checks as well as requests, so the page sees one consistent answer.
- **`*` is not everything:** `openExternal` and device access (`hid`, `serial`, `usb`) need a rule
  that names them; `*` leaves them to the app.
- **Record requests, not checks:** `permission.list` and `permission.wait` (`observe`) return requests,
  with who answered and the outcome, `pending` while the app's handler decides. Checks are frequent
  and internal, so they are answered but not recorded.
- **Lifetime:** reset and disconnect drop the rules and requests. Stop restores Electron's setters and
  gives each session the app's handlers.
- **Started late:** a session created before the bridge started may already have the app's handlers,
  which cannot be read. The bridge leaves such sessions alone, and refuses rules when it did not see the
  default session created.

## Consequences
- An agent can test both the granted and the refused path of a feature, and no run stalls on a prompt.
- The app's handlers keep working, and are back in place once the bridge stops.
- Permissions a check grants are never requested, so they do not show up in the list. With no rule and
  no handler of the app's, requests are not recorded either: the bridge stays out of the way.
- Device pickers (USB, serial, HID, Bluetooth) use other handlers and events; they are not covered.
- Attach mode has no permissions: it has no code in the main process.
