# Tool description scoring (TDQS)

These scripts score the MCP tool definitions with Glama's
[Tool Definition Quality Score](https://github.com/glama-ai/tool-definition-quality-score) (TDQS).
Stages 1, 2 and 4 of the spec, and the server rollups, are deterministic and live here. Stage 3 (one LLM
judgement per tool, plus one for the whole tool set) is not scripted: run it with any model and save
each answer as JSON.

The judge prompts are the spec's Appendix A (tool) and Appendix B (coherence). They are not copied into
this repository; take them from the spec, verbatim.

## Steps

```sh
pnpm build
node scripts/tdqs/dump-tools.mjs out            # out/compact/tools.json, out/full/tools.json
node scripts/tdqs/signals.mjs out/compact       # signals.json + judge/<tool>.txt (Appendix A user messages)
node scripts/tdqs/coherence.mjs out/compact     # judge-coherence.txt (Appendix B user message)
```

1. For each `judge/<tool>.txt`, send the Appendix A system prompt plus that file to the judge model. Save
   the JSON answer as `runs/<profile>-<model>-<n>/scores/<tool>.json`.
2. Do the same with `judge-coherence.txt` and Appendix B, saved as `scores/_coherence.json`.
3. Copy the profile's `signals.json` into each run directory.
4. Aggregate every run:

```sh
node scripts/tdqs/aggregate.mjs out
```

`aggregate.mjs` runs `score.mjs` on each run directory. That produces TDQS per tool (integer-exact
`round1`), tiers, smells, description quality, coherence and the overall score. It then reports the
mean and spread across runs of the same profile and model.

Judges are noisy: score each version at least 3 times before comparing, and keep the judge model fixed.
Results are in [docs/tool-quality.md](../../docs/tool-quality.md).
