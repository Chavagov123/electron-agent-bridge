# ADR-0013: Network mocking through CDP `Fetch` on each page

- Status: accepted
- Date: 2026-12-27
- Evidence: `e2e/specs/mock.e2e.ts` (integrated, launch and attach mode), `e2e/specs/playwright-export.e2e.ts`

## Context
Agents and flows need to see how an app handles an empty list, a server error, a slow or a dropped
request without changing the server. Playwright offers `page.route`; the bridge had nothing.

Three routes were possible:

- **CDP `Fetch` on each page session**, the route all page observation already uses. It can answer a
  request with any status, headers and body, or fail it with a network error. It works the same in
  attach mode, because only CDP is needed.
- **`session.protocol.handle` / `session.webRequest` in the main process.** These cover every page of a
  session but need the runtime in the app. `webRequest` can cancel or redirect but not answer, and
  `protocol.handle('https')` takes over every request of the session.
- **Patching `fetch`/`XMLHttpRequest` in the page.** This misses requests the page does not make through
  them (images, scripts, forms) and is visible to the app.

## Decision
Mocking uses CDP `Fetch` at the request stage, managed by `NetworkMocks` in the engine:

- **Protocol 1.3** adds `network.mock.add`, `network.mock.list` and `network.mock.remove`, all at the
  `interact` capability.
- **Matching:** a rule matches a URL glob, and optionally a method, a resource type and one page. It
  answers with a fake response (status, headers, a text or JSON body of at most 1 MB) or a network error,
  optionally after a delay or only `times` times.
- **Order:** the newest matching rule answers; a request no rule matches continues unchanged.
- **Interception is narrow:** `Fetch` is enabled only with the URL patterns of live rules, and only on
  pages they apply to. With no rules, no page pauses any request. New pages and re-attached sessions get
  the current rules.
- **CORS:** a cross-origin answer gets `Access-Control-Allow-Origin` for the page's origin, unless the
  rule sets its own, and the preflight of a mocked request is answered too. Without this, a page's
  `fetch` would reject the fake answer.
- **Visibility:** requests a rule answered carry `mocked: <rule id>` in `network.query`.
- **Lifetime:** rules are cleared on `session.reset` and when the controlling client disconnects.
- **No code:** fake responses go only to data and asset requests (`XHR`, `Fetch`, `Image`, `Media`,
  `Font`, `Stylesheet`, `TextTrack`, `EventSource`, `Ping`, `CSPViolationReport`). A page, script or
  worker request a `respond` rule matches continues to the network. A fake one would run code in the
  app, in a renderer that may have Node or privileged IPC, and running code needs `eval`. `fail` rules
  apply to every type.
- **Never leaves a request paused:** a paused request no rule answers, or one whose answer fails, is
  continued.

The MCP server gets a `mock` tool; flows get a `mock` step, exported to Playwright as `route` on the
app's context or on one page.

## Consequences
- Page requests can be mocked in every mode, attach included, with nothing added to the app.
- Requests of the main process (Node `http`, `fetch`, Electron `net`), of workers and of cross-origin
  iframes (their own CDP sessions) are not mocked. Main-process mocking would mean patching main-process
  functions, which belongs under `eval`; it is left for later.
- A request the page's Content Security Policy blocks never reaches the network, so no rule sees it.
- While rules are live, every matching request makes a round trip to the bridge before it is answered.
- Mocking sits at `interact`, not `eval`: a rule changes only the data and assets a page receives, never
  its documents, scripts or workers, so it runs no code and reads no data. Mocking scripts and pages
  could come later under `eval`.
