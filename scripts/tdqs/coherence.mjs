// Builds the Appendix B user message from <dir>/tools-compact.json and <dir>/signals.json.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
const dir = process.argv[2];
const tools = JSON.parse(readFileSync(join(dir, 'tools.json'), 'utf8'));
const signals = JSON.parse(readFileSync(join(dir, 'signals.json'), 'utf8'));
const cost = (n) => signals[n].signals;
const lines = tools.map((t) => {
  const s = cost(t.name);
  return `- ${t.name} [cost ${s.invocationCost}: ${s.requiredFieldCount} required, depth ${s.schemaDepth}, ${s.unionChoiceCount} union choices]: ${t.description}`;
});
const isShadow = (c, e) => e >= 2 * c && e - c >= 4;
const cands = [];
for (const t of tools) {
  const e = cost(t.name).invocationCost;
  const q = tools.filter((o) => o.name !== t.name && isShadow(cost(o.name).invocationCost, e));
  if (q.length === 0) continue;
  const dear = q.reduce((a, b) => (cost(b.name).invocationCost > cost(a.name).invocationCost ? b : a));
  cands.push(
    `${t.name} (cost ${e}) may be shadowed by ${dear.name} (cost ${cost(dear.name).invocationCost})`,
  );
}
writeFileSync(
  join(dir, 'judge-coherence.txt'),
  `SERVER NAME: electron-agent-bridge\nTOOL COUNT: ${tools.length}\n\n<tools>\n${lines.join('\n')}\n</tools>\n\n<shadow-candidates>\n${cands.join('\n') || 'None'}\n</shadow-candidates>\n\nRespond with JSON only.\n`,
);
console.log(cands);
