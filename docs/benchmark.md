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
  - The bridge's `act` on the form costs about 0.5 s for six steps. Almost all of it is settling: after
    each step the bridge waits for 50 ms without DOM changes. The snapshot before acting (14 ms on the
    5,000-element page, about 1 ms when cached), the delta after it, locating and input (2–20 ms per
    step) are small. See "Where an action's time goes" below.
- **App launch** (not included in task time) is slower with the bridge: about 0.8 s against 0.3 s for
  fixtures. That is the time to start the runtime and connect.

## Where an action's time goes

Measured on Electron 45, Windows, with timing added around each phase of `act` (not kept in the code):

| Phase | On the 5,000-element fixture | On the production app |
|---|---|---|
| Snapshot before acting | 14 ms (about 1 ms when nothing changed) | 245–320 ms on a new screen, 1 ms after |
| Locate, wait for actionability, input | click 2 ms, fill 18 ms, key press 1–4 ms, drag about 50 ms | 30–300 ms |
| Settle after each step | 50 ms of quiet (the floor) | 50–520 ms |
| Delta after the act | under 10 ms | 2–30 ms |

What changed, and what was measured and left alone:

- **Settling ignores script-driven animations** (changed). A toast's progress bar rewrote its `style`
  every 10 ms (151 times in 1.5 s), so the page was never quiet and the step after Save waited the full
  500 ms cap. An element's first few `style` changes still count; later ones do not, unless they show or
  hide it (a fade is still waited for). The step after Save now settles in about 240 ms.
- **Popups that block a step** (changed): `act` takes `dismiss`, and a covered step clicks the popup
  away at the first look instead of waiting out its timeout. Only a button in what covers the element
  (or in an open modal) is clicked, and the step waits until the popup has gone. Adding an item went
  from 9.8 s to 5.0 s.
- **Reusing the snapshot taken before acting:** not done. It is already cached and costs about 1 ms
  when nothing changed.
- **A cache of located elements, and batching key and drag events:** not done. Locating and input take
  a few milliseconds per step.
- **Console floods:** not changed. A CPU profile of the main process during three 8,000-line bursts
  shows about 65 ms in the bridge's JavaScript in total. Most of the remaining delay is Electron
  delivering the CDP events (ADR-0010), which the bridge cannot avoid with the in-process debugger.
- **Idle cost:** with a client connected after a snapshot and a logs query, the app's CPU while idle is
  within noise of the app alone (about 15–22 ms per second, all processes). The perf spec now measures
  this and writes its numbers to `e2e/.perf/`, which the nightly run uploads.

## Caveats

- The scripts were written by the bridge's authors. Each driver's script is written the way an agent
  would use that driver, but another author might write them differently.
- Tokens are estimated as bytes ÷ 4, from what each call returns. They are not counted with a tokenizer.
- Raw CDP with JavaScript actions would miss what trusted input catches, such as covered or disabled
  elements and handlers that check `isTrusted`. None of these tasks exercises that difference.
- One machine and one Electron version.

## LLM mode

`EAB_BENCH_LLM=1 pnpm bench llm` has a model do the same tasks through each driver's tools:

- the bridge's MCP tools;
- a Playwright tool set in the style of Playwright's MCP server;
- raw CDP (list pages, evaluate JavaScript, read the console).

The model gets only the task's goal and one driver's tools, and has at most 25 turns. The result is
checked against the app's real state, as in scripted mode. The run records success, turns, tool calls,
tool calls with malformed arguments, input and output tokens, and time. It has not been run for these
results yet.

### Any model

The bridge itself is an MCP server: any agent that speaks MCP can use it, whatever model drives it. Only
this benchmark needs to call a model, and it works with any of them:

- **Claude** (the default, `claude-haiku-5-5`) through Anthropic's API.
- **Any server that speaks the OpenAI-compatible Chat Completions protocol.** That covers cloud APIs
  (OpenAI, Azure OpenAI, Gemini, Mistral, Groq, Together, DeepSeek, OpenRouter) and local servers for
  open-source models (Ollama, vLLM, LM Studio, llama.cpp).

```sh
# Claude (`ant auth login`, or ANTHROPIC_API_KEY)
EAB_BENCH_LLM=1 pnpm bench llm

# A local open-source model: free, no key (install Ollama and pull a tool-calling model first)
EAB_BENCH_LLM=1 EAB_BENCH_PRESET=ollama EAB_BENCH_MODEL=qwen2.5:3b pnpm bench llm

# A cloud model (the key goes in the preset's variable, here OPENAI_API_KEY)
EAB_BENCH_LLM=1 EAB_BENCH_PRESET=openai EAB_BENCH_MODEL=<model> pnpm bench llm

# Any other compatible server
EAB_BENCH_LLM=1 EAB_BENCH_PROVIDER=openai-compatible EAB_BENCH_BASE_URL=http://gpu-box:8000/v1 \
  EAB_BENCH_MODEL=<model> pnpm bench llm
```

| Variable | Meaning |
|---|---|
| `EAB_BENCH_PROVIDER` | `anthropic` (default) or `openai-compatible` |
| `EAB_BENCH_PRESET` | `openai`, `azure`, `gemini`, `mistral`, `groq`, `together`, `deepseek`, `openrouter`, `ollama`, `vllm`, `lmstudio`, `llamacpp` (sets the URL, key variable and schema mode) |
| `EAB_BENCH_MODEL` | The model id (required for `openai-compatible`) |
| `EAB_BENCH_BASE_URL` | The server's base URL; overrides the preset (required for `azure`) |
| `EAB_BENCH_API_KEY_ENV` | The variable that holds the key; overrides the preset |
| `EAB_BENCH_HEADERS` | Extra headers as JSON |
| `EAB_BENCH_TOOL_MODE` | `native` (function calling, the default) or `prompted` (tools described in the prompt, for models served without function calling) |
| `EAB_BENCH_SCHEMA` | `full`, or `basic` to drop schema keywords that stricter providers and small models reject |
| `EAB_BENCH_BODY` | Extra request fields as JSON, e.g. `{"reasoning_effort":"none"}` to turn off thinking (Ollama loses `qwen3`'s tool calls when thinking is on) |
| `EAB_BENCH_MAX_TOKENS` | Output cap per reply (default 8192; 1024 for local presets, whose context is often small) |
| `EAB_BENCH_LLM_TIME_LIMIT_S` | Time per attempt, default 300. A run that hits it is recorded as failed with stop `time` |
| `EAB_BENCH_TRANSCRIPTS` | `1` keeps each attempt's conversation in `e2e/bench/results/transcripts` (they hold page text), to see why a run went the way it did |

Narrow a run with `EAB_BENCH_LLM_REPS=1 EAB_BENCH_TASKS=form EAB_BENCH_DRIVERS=bridge`.

Answers are matched as whole values: `59.00` passes in "costs $59.00" but not in "3059.00". Input tokens
include those the provider served from its prompt cache, shown in their own column: the tool list and
system prompt are the same on every turn, and cached tokens cost a fraction of the rest. The Claude
adapter marks the tool list for caching, as agent hosts do; OpenAI caches long prompts on its own.

- **Keys** are read from the environment only. They are never logged or written to results, which record
  the provider, model, server host, and tool and schema modes.
- **Errors:** a missing model, URL or key fails at once with a clear message.
- **Cost:** cloud models are billed. Try one task and one run first to see the cost per run.
- **What the numbers mean:**
  - Results depend on the model, so compare drivers with the same model.
  - Small local models may need `prompted` mode, and `prompted` results are not directly comparable with
    `native` ones.
  - Tokens show as "n/a" when the server doesn't report usage.

`pnpm bench replay` runs the loop with a replay model instead of a real one: fixed tool calls for the
form task through all three drivers. It is free, and checks that the loop, the tool surfaces and the
checks work before you pay for a real model.

## Local task packs (apps installed on this machine)

You can benchmark an app that isn't in this repository, without committing anything about it.
`EAB_BENCH_PACK=<file.mjs>` loads a task pack. Its default export lists:

- **apps:** how to start each app (executable, arguments, working directory);
- **tasks:** goal, success check, and optional `readyText`;
- **scripts:** one per driver; see `e2e/bench/pack.ts`.

Keep packs in the git-ignored `.eab-bench-local/` folder. Two options cover real apps:

- **`sandbox: true`** is for apps that write outside their Electron profile (logs under `appData`, files
  under `LOCALAPPDATA` or Documents). A small preload, `e2e/bench/sandbox.cjs`, is loaded through
  `NODE_OPTIONS`. When the app first loads `electron`, the preload points every per-user path at the
  throwaway directory, and `APPDATA` and `LOCALAPPDATA` point there too. Check it by listing the app's
  real folders before and after a run.
- **`seed`** starts each launch from a saved state, such as a profile that is already logged in. Some
  apps store absolute paths, so the seed is restored into one fixed sandbox directory before every
  launch, and launches run one at a time. Large read-only downloads can be linked instead of copied.

### What a large production app showed

The pack was a business accounting app on Electron 42, with about 900 elements and 1.5 MB of HTML per
screen. Every run started from a saved, logged-in profile. Five tasks, each checked in the app's own
database (or, for the menu, against the known answer), ran 3 times on each driver:

| Task | What the agent does | bridge | playwright | cdp |
|---|---|---|---|---|
| version | Open a custom title-bar menu and read the app version | 3/3 | 3/3 | 3/3 |
| add item | Add a product with a sale price | 3/3 | 3/3 | 3/3 |
| sale | Create the first sale invoice: customer, sample item, amount received | 3/3 | 3/3 | 3/3 |
| party | Add a customer with a phone number and, on a second tab, an opening balance | 3/3 | 3/3 | 2/3 |
| expense | Record an expense: pick a category from a suggestion list, fill an item grid | 3/3 | 3/3 | 3/3 |

| Driver | Tool calls | ≈ Tokens read | Task time (sum of p50) |
|---|---|---|---|
| bridge | 21 | 10,111 | 25.4 s |
| playwright | 37 | 6,448 | 25.8 s |
| cdp | 14 | 1,901,745 | 6.0 s |

The one raw-CDP miss was a launch that never reached the logged-in screen, not a task step.

- **Looking costs:** one raw-CDP look at a screen is about 380k tokens. The bridge's outline of the same
  screen is under 3k. Playwright read the fewest tokens, because its scripts went straight to role
  locators after one aria snapshot; it needed the most calls (one per field or click).
- **Fields without names:** the amount-received field and the expense grid's quantity and price have no
  accessible name. Playwright's scripts needed their DOM ids (`#received`, `#qty0`). The bridge named them
  from the column header or id and marked the name as a guess (`textbox "Qty" (guessed)`), so its
  scripts used role locators throughout.
- **Synthetic events:** raw CDP needed DOM knowledge for every step. The custom title-bar menu ignores
  JavaScript clicks (it needed trusted `Input.dispatchMouseEvent`), and the grid's item field kept a
  value only when focused before and blurred after it was set; otherwise the app reported "Please enter
  item name".
- **Random popups:** a promotional popup and a first-use tip appeared over buttons at random. Without
  `dismiss`, the bridge refused to click and reported `OCCLUDED … covered by button "Try Now"`; with
  `dismiss: [{ role: 'button', name: 'Remind Later' }]` it clicked the popup away and went on. Playwright waited until it timed out, unless an overlay handler was registered.
  A JavaScript click went straight through.
- **Ambiguous names:** "Opening balance" also matches "Opening balance as of date". The bridge reported
  `AMBIGUOUS: 2 elements match` instead of guessing; `exact: true` fixed it.
- **Start-up re-render:** the title bar re-renders once just after the app first shows its home screen.
  A click just before that leaves the menu closed, and the bridge's reply shows it closed, so the script
  clicks again.
- **A blocking dialog window:** the app opened a separate dialog window through
  `ipcRenderer.sendSync`. The bridge named the blocked call and pointed to the dialog's own target.
- **Time:** adding an item first took the bridge about 10 s against Playwright's 5 s. The difference
  was the popup: the bridge waited up to the step timeout (5 s) for a covered button to clear before
  reporting `OCCLUDED`, then the script dismissed the popup and ran the act again, while Playwright's
  overlay handler dismissed it as soon as it appeared. `act` now takes `dismiss` (locators of popups to
  click away when they block a step). With it, the bridge was as fast as or faster than Playwright on all
  five tasks (3 runs each, sum of p50):

  | Task | bridge | playwright |
  |---|---|---|
  | version | 0.8 s | 4.3 s |
  | add item | 5.0 s (was 9.8 s) | 5.0 s |
  | sale | 4.5 s | 4.9 s |
  | party | 5.2 s | 5.7 s |
  | expense | 5.3 s | 6.0 s |
  | **total** | **20.6 s** | **26.0 s** |
- **Bugs the benchmark found, now fixed:**
  - A masked phone field reformatted what was typed. `fill` used to report success even though the field
    had kept its old value. It now keeps the field's own formatting, or fails with a hint.
  - The grid fields set `title` to whatever was typed, so after typing, the quantity field showed as
    `textbox "1"` and a locator by its column stopped matching. A `title` that only repeats the value
    is now ignored, and the field keeps its guessed name.
  - When an app never became ready, the bench left it running, and the next launches failed on its
    locked files. Both the bridge and Playwright drivers now end the app when opening fails.

## Running

```sh
pnpm bench scripted                                     # 6 tasks × 3 drivers × 5 runs
EAB_BENCH_REPS=1 EAB_BENCH_TASKS=lookup EAB_BENCH_DRIVERS=bridge pnpm bench scripted
EAB_BENCH_DEBUG=1 ...                                   # print every reply the agent reads
```

- The Zettlr task runs only when `node e2e/oss/prepare.mjs` has built it.
- Set `EAB_E2E_BACKGROUND=1` to keep windows off the desktop.
- Results are written to `e2e/bench/results/`, which git ignores.
