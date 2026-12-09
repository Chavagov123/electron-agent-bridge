// Writes what tools/list advertises, per profile, for scoring: <out>/compact/tools.json and <out>/full/tools.json.
// Every tool is listed (session gating ignored). Needs a build: pnpm build. Usage: node scripts/tdqs/dump-tools.mjs <out>
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { describeTools } from '../../packages/mcp/dist/index.js';

const out = process.argv[2];
if (!out) throw new Error('usage: node scripts/tdqs/dump-tools.mjs <out dir>');
for (const profile of ['compact', 'full']) {
  const tools = describeTools(profile);
  mkdirSync(join(out, profile), { recursive: true });
  writeFileSync(join(out, profile, 'tools.json'), JSON.stringify(tools, null, 1));
  console.log(`${profile}: ${tools.length} tools, ${JSON.stringify(tools).length} chars`);
}
