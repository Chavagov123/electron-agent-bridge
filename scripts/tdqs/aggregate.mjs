// Runs score.mjs on every <root>/runs/<profile>-<judge>-<n> dir, then reports mean/spread per tool and per server.
// Usage: node scripts/tdqs/aggregate.mjs <root>
import { execFileSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const root = process.argv[2];
const round1 = (p, q) => Math.floor((20 * p + q) / (2 * q)) / 10;
const tier = (s) => (s >= 3.5 ? 'A' : s >= 3.0 ? 'B' : s >= 2.0 ? 'C' : s >= 1.0 ? 'D' : 'F');
const runs = {};
for (const name of readdirSync(join(root, 'runs')).sort()) {
  const dir = join(root, 'runs', name);
  const files = readdirSync(join(dir, 'scores'));
  if (files.length < 15) {
    console.log(`${name}: incomplete (${files.length}/15)`);
    continue;
  }
  execFileSync('node', [join(dirname(fileURLToPath(import.meta.url)), 'score.mjs'), dir], {
    stdio: 'ignore',
  });
  const result = JSON.parse(readFileSync(join(dir, 'result.json'), 'utf8'));
  const c = JSON.parse(readFileSync(join(dir, 'scores', '_coherence.json'), 'utf8')).scores;
  const parts = ['disambiguation', 'naming_consistency', 'tool_count_appropriateness', 'completeness'].map(
    (k) => c[k].score,
  );
  const coherence = round1(
    parts.reduce((a, b) => a + b, 0),
    4,
  );
  const mean = result.rows.reduce((a, r) => a + r.tdqs, 0) / result.rows.length;
  runs[name] = { result, coherence, parts, mean };
}
const stat = (xs) => {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  const sd = Math.sqrt(xs.reduce((a, x) => a + (x - m) ** 2, 0) / xs.length);
  return { m, sd, lo: Math.min(...xs), hi: Math.max(...xs) };
};
const f = (x) => x.toFixed(2);
console.log('\nPER RUN');
for (const [n, r] of Object.entries(runs))
  console.log(
    `${n.padEnd(18)} meanTDQS ${f(r.mean)} min ${Math.min(...r.result.rows.map((x) => x.tdqs)).toFixed(1)} descQ ${r.result.descriptionQuality.toFixed(1)} coherence ${r.coherence.toFixed(1)} [${r.parts}] overall ${r.result.overall.toFixed(1)} (${tier(r.result.overall)})`,
  );
const groups = {};
for (const [n, r] of Object.entries(runs)) (groups[n.replace(/-\d+$/, '')] ??= []).push(r);
const dims = Object.keys(Object.values(runs)[0].result.rows[0].scores);
for (const [g, rs] of Object.entries(groups)) {
  console.log(`\n== ${g} (${rs.length} run${rs.length > 1 ? 's' : ''})`);
  const tools = rs[0].result.rows.map((r) => r.name);
  console.log('tool'.padEnd(11) + 'TDQS mean  sd   range     tier  weakest dims (mean<3)');
  const perToolMeans = [];
  for (const t of tools) {
    const xs = rs.map((r) => r.result.rows.find((x) => x.name === t).tdqs);
    const s = stat(xs);
    perToolMeans.push(s.m);
    const weak = dims.filter(
      (d) => rs.reduce((a, r) => a + r.result.rows.find((x) => x.name === t).scores[d], 0) / rs.length < 3,
    );
    console.log(
      `${t.padEnd(11)}${f(s.m).padEnd(10)} ${f(s.sd)} ${s.lo.toFixed(1)}-${s.hi.toFixed(1)}   ${tier(Math.round(s.m * 10) / 10)}     ${weak.join(', ')}`,
    );
  }
  const dimMeans = dims.map(
    (d) =>
      `${d.split('_')[0]} ${f(rs.reduce((a, r) => a + r.result.rows.reduce((b, x) => b + x.scores[d], 0) / r.result.rows.length, 0) / rs.length)}`,
  );
  console.log('dimension means: ' + dimMeans.join(' | '));
  const o = stat(rs.map((r) => r.result.overall)),
    d = stat(rs.map((r) => r.result.descriptionQuality)),
    c = stat(rs.map((r) => r.coherence)),
    m = stat(rs.map((r) => r.mean));
  console.log(
    `mean TDQS ${f(m.m)} (sd ${f(m.sd)}) | description quality ${f(d.m)} [${d.lo}-${d.hi}] | coherence ${f(c.m)} [${c.lo}-${c.hi}] | OVERALL ${f(o.m)} [${o.lo}-${o.hi}] sd ${f(o.sd)}`,
  );
  // Pooled score: per-tool mean TDQS fed through the official rollup.
  const tenths = perToolMeans.map((x) => Math.round(x * 10));
  const n = tenths.length;
  const sum = tenths.reduce((a, b) => a + b, 0);
  const min = Math.min(...tenths);
  const dq = round1(6 * sum + 4 * n * min, 100 * n);
  const coh = Math.round(c.m * 10) / 10;
  const overall = round1(7 * Math.round(dq * 10) + 3 * Math.round(coh * 10), 100);
  console.log(
    `POOLED (per-tool means → rollup): description quality ${dq.toFixed(1)}, coherence ${coh.toFixed(1)}, overall ${overall.toFixed(1)} (${tier(overall)})`,
  );
}
