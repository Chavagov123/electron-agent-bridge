// TDQS stage 4 + rollups, per the spec. Usage: node scripts/tdqs/score.mjs <dir>
// Reads <dir>/signals.json, <dir>/scores/<tool>.json (judge output), <dir>/scores/_coherence.json.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const signals = JSON.parse(readFileSync(join(dir, 'signals.json'), 'utf8'));
const WEIGHTS = {
  purpose_clarity: 25,
  usage_guidelines: 20,
  behavioral_transparency: 20,
  parameter_semantics: 15,
  conciseness_structure: 10,
  contextual_completeness: 10,
};
const SHORT = {
  purpose_clarity: 'purpose',
  usage_guidelines: 'usage',
  behavioral_transparency: 'behaviour',
  parameter_semantics: 'params',
  conciseness_structure: 'concise',
  contextual_completeness: 'complete',
};
const round1 = (p, q) => Math.floor((20 * p + q) / (2 * q)) / 10;
const tier = (s) => (s >= 3.5 ? 'A' : s >= 3.0 ? 'B' : s >= 2.0 ? 'C' : s >= 1.0 ? 'D' : 'F');

const rows = [];
for (const [name, { gates }] of Object.entries(signals)) {
  const file = join(dir, 'scores', `${name}.json`);
  if (!existsSync(file)) {
    console.log(`${name}: no judge result`);
    continue;
  }
  const judged = JSON.parse(readFileSync(file, 'utf8'));
  const scores = {};
  for (const key of Object.keys(WEIGHTS)) {
    const value = judged.scores[key]?.score;
    if (!Number.isInteger(value) || value < 1 || value > 5) throw new Error(`${name}: bad ${key}`);
    scores[key] = gates.noDescription ? 1 : value;
  }
  const flags = [];
  if (gates.noDescription) flags.push('No Description');
  if (gates.tautological) {
    scores.purpose_clarity = Math.min(scores.purpose_clarity, 2);
    flags.push('Tautological Description');
  }
  if (judged.annotation_contradiction === true) flags.push('Annotation Contradiction');
  let hundredths = 0;
  for (const [key, weight] of Object.entries(WEIGHTS)) hundredths += scores[key] * weight;
  const tdqs = round1(hundredths, 100);
  const smells = Object.keys(WEIGHTS).filter((key) => scores[key] < 3);
  rows.push({ name, scores, tdqs, tier: tier(tdqs), smells, flags, summary: judged.summary });
}

const header = ['tool', ...Object.values(SHORT), 'TDQS', 'tier'].map((h) => h.padEnd(9)).join('');
console.log(header);
for (const r of rows) {
  console.log(
    [r.name, ...Object.keys(WEIGHTS).map((k) => String(r.scores[k])), r.tdqs.toFixed(1), r.tier]
      .map((c) => String(c).padEnd(9))
      .join('') + (r.flags.length ? ` flags: ${r.flags.join(', ')}` : ''),
  );
}
const tenths = rows.map((r) => Math.round(r.tdqs * 10));
const n = tenths.length;
const sum = tenths.reduce((a, b) => a + b, 0);
const min = Math.min(...tenths);
const descriptionQuality = round1(6 * sum + 4 * n * min, 100 * n);
console.log(
  `\nmean TDQS ${(sum / n / 10).toFixed(2)}  min ${(min / 10).toFixed(1)}  description quality ${descriptionQuality.toFixed(1)} (${tier(descriptionQuality)})`,
);
const perDimension = Object.fromEntries(
  Object.keys(WEIGHTS).map((k) => [SHORT[k], (rows.reduce((a, r) => a + r.scores[k], 0) / n).toFixed(2)]),
);
const smellRate = Object.fromEntries(
  Object.keys(WEIGHTS).map((k) => [
    SHORT[k],
    `${Math.round((rows.filter((r) => r.scores[k] < 3).length / n) * 100)}%`,
  ]),
);
console.log('dimension means', perDimension);
console.log('smell rates', smellRate);

const coherenceFile = join(dir, 'scores', '_coherence.json');
let overall;
if (existsSync(coherenceFile)) {
  const c = JSON.parse(readFileSync(coherenceFile, 'utf8')).scores;
  const parts = ['disambiguation', 'naming_consistency', 'tool_count_appropriateness', 'completeness'].map(
    (k) => c[k].score,
  );
  const coherence = round1(
    parts.reduce((a, b) => a + b, 0),
    4,
  );
  overall = round1(7 * Math.round(descriptionQuality * 10) + 3 * Math.round(coherence * 10), 100);
  console.log(
    `coherence ${coherence.toFixed(1)} (${tier(coherence)}) [disambiguation ${parts[0]}, naming ${parts[1]}, count ${parts[2]}, completeness ${parts[3]}]`,
  );
  console.log(`OVERALL ${overall.toFixed(1)} (${tier(overall)})`);
}
writeFileSync(join(dir, 'result.json'), JSON.stringify({ rows, descriptionQuality, overall }, null, 2));
