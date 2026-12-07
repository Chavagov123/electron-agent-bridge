# Agent task benchmark

What does it cost an agent to get real work done in an Electron app, through the bridge, through plain
Playwright `_electron`, or through raw Chrome DevTools Protocol? `e2e/bench` runs the same tasks all three
ways. It checks every result against the app's real state (DOM, or the app's saved settings) and
records:

- success;
- tool calls;
- bytes the agent reads back (≈ tokens);
- time.

## Tasks

| Task | App | What the agent does | Checked by |
|---|---|---|---|
| form | app-basic | Fill and save an order (text, number, select, radio, checkbox) | The saved order and the gift-wrap box in the DOM |
| lookup | app-heavy (~5,000 elements) | Read the price of one item in a 600-row table | The answer, 59.00 |
| async | app-state | Add two items, wait for an async Redux update | The cart count in the DOM |
| console | app-basic | Trigger an error and report the console message | The answer |
| window | app-multi | Turn on a setting in a hidden second window | The checkbox in that window |
| zettlr | Zettlr (real app, unmodified) | Use the first-run setup to turn on dark mode | `darkMode` in Zettlr's saved config |

Every launch gets a fresh `--user-data-dir`, deleted afterwards, so no app's real profile is read or
written. The Zettlr runs were checked by listing `%APPDATA%\Zettlr` and Documents before and after.

## Drivers

All three drivers follow the same pattern an agent would: look, then act, then check.

- **bridge**: the `eab-mcp` server over stdio. It looks with `snapshot`, `find` or `targets`; it acts with
  `act` (trusted input, with actionability waits); it waits with `wait_for`.
- **playwright**: `_electron.launch` on the unmodified app. It looks with `locator('body').ariaSnapshot()`,
  acts through role and label locators, and reads the console through `page.on('console')`.
- **cdp**: `--remote-debugging-port`, one WebSocket per page. It looks by reading `outerHTML` and acts
  with `Runtime.evaluate`. That means synthetic events, no trusted input and no actionability checks.

## Results

Scripted mode, on Electron 45, Windows x64. Each task ran 5 times on each driver; values are medians.

| Task | Driver | Success | Calls | ≈ Tokens read | p50 ms |
|---|---|---|---|---|---|
| form | bridge | 5/5 | 2 | 534 | 529 |
| form | playwright | 5/5 | 7 | 272 | 395 |
| form | cdp | 5/5 | 2 | 837 | 5 |
| lookup | bridge | 5/5 | 2 | 1,374 | 156 |
| lookup | playwright | 5/5 | 1 | 28,558 | 392 |
| lookup | cdp | 5/5 | 1 | 20,079 | 4 |
| async | bridge | 5/5 | 3 | 123 | 521 |
| async | playwright | 5/5 | 4 | 35 | 478 |
| async | cdp | 5/5 | 2 | 163 | 353 |
| console | bridge | 5/5 | 2 | 387 | 120 |
| console | playwright | 5/5 | 3 | 276 | 303 |
| console | cdp | 5/5 | 4 | 946 | 3 |
| window | bridge | 5/5 | 3 | 216 | 118 |
| window | playwright | 5/5 | 6 | 20 | 247 |
| window | cdp | 5/5 | 3 | 505 | 5 |
| zettlr | bridge | 5/5 | 4 | 1,294 | 1,258 |
| zettlr | playwright | 5/5 | 6 | 788 | 1,180 |
| zettlr | cdp | 5/5 | 2 | 16,554 | 797 |

| Driver | Tasks passed | Tool calls | ≈ Tokens read | Task time |
|---|---|---|---|---|
| **bridge** | 6/6 | 16 | **3,928** | 2.7 s |
| playwright | 6/6 | 27 | 29,949 | 3.0 s |
| cdp | 6/6 | 14 | 39,084 | 1.2 s |

## Reading the numbers

- **Tokens.** The bridge reads about 7.6× fewer tokens than Playwright and 10× fewer than raw CDP.
  - Most of the difference comes from pages with a lot on them. On app-heavy, Playwright's aria snapshot
    is 114 KB and the raw HTML is 80 KB.
  - The bridge's outline collapses long lists, and `find` answers the question directly (2 calls,
    5.5 KB).
  - On small pages, Playwright's per-locator calls read the least, but they take more calls: 27 against
    16.
- **Calls.** Playwright needs one call per form field or click. The bridge batches steps in one `act`.
  Raw CDP batches them in one script, but the agent has to know the DOM to write that script.
- **Time.**
  - Raw CDP is fastest because it skips everything that makes an action trustworthy. It sends no
    trusted input, does no actionability checks, and doesn't wait for the page to settle.
  - The bridge's `act` costs about 0.5 s. It takes a full snapshot before acting, and waits for the page
    to settle and computes a delta afterwards. That overhead is the first target of the runtime work.
- **App launch** (not included in task time) is slower with the bridge: about 0.8 s against 0.3 s for
  fixtures. That is the time to start the runtime and connect.

## Caveats

- The scripts were written by the bridge's authors. Each driver's script is written the way an agent
  would use that driver, but another author might write them differently.
- Tokens are estimated as bytes ÷ 4, from what each call returns. They are not counted with a tokenizer.
- Raw CDP with JavaScript actions would miss what trusted input catches, such as covered or disabled
  elements and handlers that check `isTrusted`. None of these tasks exercises that difference.
- One machine and one Electron version.

## LLM mode

`EAB_BENCH_LLM=1 pnpm bench llm` has Claude (default `claude-haiku-5-5`) do the same tasks through each
driver's tools:

- the bridge's MCP tools;
- a Playwright tool set in the style of Playwright's MCP server;
- raw CDP (list pages, evaluate JavaScript, read the console).

It records success, turns, tool calls, and input and output tokens. It is billed and needs credentials
(`ant auth login`, or `ANTHROPIC_API_KEY`). It has not been run for these results yet.

## Running

```sh
pnpm bench scripted                                     # 6 tasks × 3 drivers × 5 runs
EAB_BENCH_REPS=1 EAB_BENCH_TASKS=lookup EAB_BENCH_DRIVERS=bridge pnpm bench scripted
EAB_BENCH_DEBUG=1 ...                                   # print every reply the agent reads
```

- The Zettlr task runs only when `node e2e/oss/prepare.mjs` has built it.
- Set `EAB_E2E_BACKGROUND=1` to keep windows off the desktop.
- Results are written to `e2e/bench/results/`, which git ignores.
