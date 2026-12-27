# Tool description quality

The MCP tool definitions (names, titles, descriptions, annotations and input schemas) are scored with
Glama's [Tool Definition Quality Score](https://github.com/glama-ai/tool-definition-quality-score) (TDQS).
Scores run from 1 to 5. Tier A starts at 3.5 and tier B at 3.0. To re-run the scoring, see
[scripts/tdqs](../scripts/tdqs/README.md).

## Method

- **Inputs:** the spec's deterministic stages and its verbatim judge prompts.
- **Judge:** Claude Haiku. Each tool is judged once per run by an independent judge, plus one coherence
  judgement for the whole tool set per run.
- **Runs:** three per profile and version. The numbers below are the means across runs.
- **Profiles:**
  - `compact`: the default (`EAB_TOOL_PROFILE` unset).
  - `full`: `EAB_TOOL_PROFILE=full`.
- These are our own runs of the published method, not Glama's registry score.

## Results

| | compact, 1.1.2 | compact, now | full, 1.1.2 | full, now |
|---|---|---|---|---|
| Mean tool score | 3.34 | **3.96** | 3.51 | **4.07** |
| Description quality | 3.2 | **3.8** | 3.4 | **3.9** |
| Coherence | 4.1 | **4.3** | 4.1 | **4.1** |
| **Overall** | **3.4 (B)** | **4.0 (A)** | **3.6 (A)** | **3.9 (A)** |
| Compact tool list size | 11.7k chars | 13.5k chars | | |

The compact profile by dimension:

| Dimension (weight) | 1.1.2 | now |
|---|---|---|
| Purpose (25%) | 3.95 | 4.52 |
| Usage guidelines (20%) | 3.02 | 3.90 |
| Behavioural transparency (20%) | 3.17 | 3.86 |
| Parameter semantics (15%) | 2.74 | 3.14 |
| Conciseness (10%) | 4.19 | 4.14 |
| Contextual completeness (10%) | 2.67 | 3.74 |

Every tool now scores in tier A in both profiles. The lowest compact means are:

| Tool | Score | Before |
|---|---|---|
| `ipc` | 3.6 | 3.2 |
| `targets` | 3.6 | 3.7 |
| `session` | 3.7 | 3.7 |
| `state` | 3.7 | 3.1 |

## What changed

- **Annotations and titles.** Every tool has a `title` and MCP annotations:
  - `readOnlyHint` is true for targets, snapshot, find, wait_for, screenshot, logs, network and ipc.
  - `destructiveHint` is true for session, act, state, app and eval.
  - `openWorldHint` is true only for eval.

  These are hints for clients, never a security boundary. Capabilities and `--allow-eval` still decide
  what a session may do.
- **Descriptions** say:
  - when to use another tool instead, for example snapshot, find or screenshot, and logs, network or ipc;
  - whether the tool changes the app;
  - what it returns.

  `session` now documents `attach`.
- **Compact schemas** add a few words to the parameters agents use most: `target`, the paging fields,
  `root`, `contains`, `url`, `channel` and the state paths. `session`, `app` and `dialogs` now have their
  own compact schemas.
- **The compact list drops `$schema`** from each tool's input schema. Draft 7 is the default, so nothing
  is lost.
- **The compact budget** in `packages/mcp/src/profiles.test.ts` rose from 12,000 to 14,000 characters,
  about 3.5k tokens for all 14 tools. In 1.3 it rose to 15,500 characters (about 3.9k tokens) for the
  fifteenth tool, `mock`.
