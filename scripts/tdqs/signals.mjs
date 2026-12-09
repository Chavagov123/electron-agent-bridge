// TDQS stages 1 and 2 (deterministic), per github.com/glama-ai/tool-definition-quality-score README.
// Usage: node scripts/tdqs/signals.mjs <dir>   (reads <dir>/tools.json, writes signals.json + judge/<tool>.txt)
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const dir = process.argv[2];
const tools = JSON.parse(readFileSync(join(dir, 'tools.json'), 'utf8'));

const props = (schema) => (schema && typeof schema === 'object' && schema.properties) || {};

function resolver(root) {
  const defs = { ...(root?.$defs ?? {}), ...(root?.definitions ?? {}) };
  return (node, seen) => {
    if (node && typeof node.$ref === 'string') {
      if (seen.has(node.$ref)) return undefined;
      seen.add(node.$ref);
      const key = node.$ref.split('/').pop();
      return defs[key];
    }
    return node;
  };
}

const isNullBranch = (b) =>
  b && (b.type === 'null' || (Array.isArray(b.type) && b.type.length === 1 && b.type[0] === 'null'));

/** Required-subtree traversal: { required, depth, unions } per the normative rules. */
function walk(node, resolve, seen, level) {
  node = resolve(node, seen);
  if (!node || typeof node !== 'object' || level > 10) return { required: 0, depth: 0, unions: 0 };
  const union = node.oneOf ?? node.anyOf;
  if (Array.isArray(union)) {
    const branches = union.filter((b) => !isNullBranch(b));
    const results = branches.map((b) => walk(b, resolve, new Set(seen), level));
    const widest = results.reduce((a, b) => (b.required > a.required ? b : a), {
      required: 0,
      depth: 0,
      unions: 0,
    });
    const depth = Math.max(0, ...results.map((r) => r.depth));
    const unions =
      (branches.length > 1 ? branches.length - 1 : 0) + Math.max(0, ...results.map((r) => r.unions));
    return { required: widest.required, depth, unions };
  }
  if (Array.isArray(node.allOf)) {
    const results = node.allOf.map((b) => walk(b, resolve, new Set(seen), level));
    return {
      required: results.reduce((s, r) => s + r.required, 0),
      depth: Math.max(0, ...results.map((r) => r.depth)),
      unions: results.reduce((s, r) => s + r.unions, 0),
    };
  }
  if (node.type === 'array' && node.items) {
    const inner = walk(node.items, resolve, seen, level);
    return inner.depth > 0 ? inner : { required: 0, depth: 0, unions: inner.unions };
  }
  const properties = props(node);
  if (Object.keys(properties).length === 0) return { required: 0, depth: 0, unions: 0 };
  let required = 0;
  let depth = 1;
  let unions = 0;
  for (const name of node.required ?? []) {
    const child = walk(properties[name], resolve, new Set(seen), level + 1);
    required += 1 + child.required;
    depth = Math.max(depth, 1 + child.depth);
    unions += child.unions;
  }
  return { required, depth, unions };
}

const siblingsOf = (name) => tools.map((t) => t.name).filter((n) => n !== name);
const out = {};
mkdirSync(join(dir, 'judge'), { recursive: true });
for (const tool of tools) {
  const schema = tool.inputSchema ?? null;
  const p = props(schema);
  const names = Object.keys(p);
  const described = names.filter(
    (n) => typeof p[n]?.description === 'string' && p[n].description.trim() !== '',
  );
  const sub =
    schema && names.length > 0
      ? walk(schema, resolver(schema), new Set(), 1)
      : { required: 0, depth: 0, unions: 0 };
  const signals = {
    paramCount: names.length,
    requiredParamCount: (schema?.required ?? []).length,
    paramsWithDescriptions: described.length,
    paramsWithEnums: names.filter((n) => Array.isArray(p[n]?.enum)).length,
    schemaDescriptionCoverage: names.length === 0 ? 100 : Math.round((described.length / names.length) * 100),
    hasNestedObjects: names.some((n) => p[n]?.type === 'object'),
    requiredFieldCount: sub.required,
    schemaDepth: sub.depth,
    unionChoiceCount: sub.unions,
    invocationCost: sub.required + 2 * Math.max(0, sub.depth - 1) + 2 * sub.unions,
    hasOutputSchema: Boolean(tool.outputSchema && Object.keys(tool.outputSchema).length > 0),
    hasAnnotations: Boolean(tool.annotations && Object.keys(tool.annotations).length > 0),
    titleIsMeaningful: Boolean(
      tool.title && tool.title !== tool.name && tool.title.length > tool.name.length,
    ),
    definitionBytes: Buffer.byteLength(
      JSON.stringify({
        name: tool.name,
        title: tool.title ?? null,
        description: tool.description ?? null,
        inputSchema: schema,
        outputSchema: tool.outputSchema ?? null,
        annotations: tool.annotations ?? null,
      }),
    ),
  };
  const desc = (tool.description ?? '').trim();
  signals.inputHash = createHash('sha256')
    .update(
      JSON.stringify({
        name: tool.name,
        title: tool.title ?? null,
        description: tool.description ?? null,
        inputSchema: schema,
        outputSchema: tool.outputSchema ?? null,
        annotations: tool.annotations ?? null,
      }),
    )
    .digest('hex')
    .slice(0, 16);
  const gates = {
    noDescription: desc === '',
    tautological:
      desc !== '' &&
      (desc.toLowerCase() === tool.name.toLowerCase() ||
        desc.toLowerCase() === (tool.title ?? '').toLowerCase()),
  };
  out[tool.name] = { signals, gates };
  // Appendix A user message template, verbatim structure.
  const message = `TOOL NAME: ${tool.name}
TITLE: ${tool.title ?? 'null'}

DESCRIPTION:
"${tool.description ?? ''}"

<input-schema>
${schema ? JSON.stringify(schema, null, 2) : '{}'}
</input-schema>

<output-schema>
${signals.hasOutputSchema ? JSON.stringify(tool.outputSchema, null, 2) : 'None provided'}
</output-schema>

<annotations>
${signals.hasAnnotations ? JSON.stringify(tool.annotations, null, 2) : 'None provided'}
</annotations>

CONTEXT SIGNALS:
- Parameter count: ${signals.paramCount}
- Required parameters: ${signals.requiredParamCount}
- Schema description coverage: ${signals.schemaDescriptionCoverage}%
- Parameters with enums: ${signals.paramsWithEnums}
- Has nested objects: ${signals.hasNestedObjects}

<sibling-tools>
${siblingsOf(tool.name).join('\n')}
</sibling-tools>

Respond with JSON only.
`;
  writeFileSync(join(dir, 'judge', `${tool.name}.txt`), message);
}
writeFileSync(join(dir, 'signals.json'), JSON.stringify(out, null, 2));
for (const [name, { signals: s, gates }] of Object.entries(out)) {
  console.log(
    `${name.padEnd(10)} params ${String(s.paramCount).padStart(2)} req ${s.requiredParamCount} coverage ${String(s.schemaDescriptionCoverage).padStart(3)}% enums ${s.paramsWithEnums} cost ${s.invocationCost} (req ${s.requiredFieldCount}, depth ${s.schemaDepth}, unions ${s.unionChoiceCount}) bytes ${s.definitionBytes}${gates.noDescription ? ' NO-DESC' : ''}${gates.tautological ? ' TAUTOLOGY' : ''}`,
  );
}
