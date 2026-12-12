/**
 * Tool input schemas as providers accept them. `full` keeps the schema (minus `$schema`, with `$ref`s
 * inlined); `basic` also drops keywords that stricter providers (Gemini, small local models) reject.
 */
export type SchemaMode = 'full' | 'basic';

/** Keywords `basic` drops: validation details a model does not need to call the tool. */
const BASIC_DROPS = new Set([
  'additionalProperties',
  'unevaluatedProperties',
  'patternProperties',
  'propertyNames',
  'format',
  'pattern',
  'default',
  'examples',
  '$comment',
  '$id',
]);

/** References deeper than this (recursive schemas) become a plain object. */
const MAX_REF_DEPTH = 4;

type Json = Record<string, unknown>;

export function normaliseSchema(schema: Json, mode: SchemaMode): Json {
  const definitions = { ...asObject(schema['definitions']), ...asObject(schema['$defs']) };
  const walk = (node: unknown, depth: number): unknown => {
    if (Array.isArray(node)) return node.map((item) => walk(item, depth));
    if (node === null || typeof node !== 'object') return node;
    const ref = (node as Json)['$ref'];
    if (typeof ref === 'string') return inline(ref, depth);
    return walkObject(node as Json, depth);
  };
  const inline = (ref: string, depth: number): unknown => {
    const target = definitions[/^#\/(?:\$defs|definitions)\/(.+)$/.exec(ref)?.[1] ?? ''];
    return target === undefined || depth >= MAX_REF_DEPTH ? { type: 'object' } : walk(target, depth + 1);
  };
  const walkObject = (object: Json, depth: number): Json => {
    const out: Json = {};
    for (const [key, value] of Object.entries(object)) {
      if (!keeps(key, mode)) continue;
      if (key === 'properties' && isObject(value)) {
        // `properties` maps names to schemas: walk the schemas, keep every name.
        out[key] = Object.fromEntries(
          Object.entries(value).map(([name, child]) => [name, walk(child, depth)]),
        );
      } else if (mode === 'basic' && key === 'const') {
        out['enum'] = [value];
      } else {
        out[key] = walk(value, depth);
      }
    }
    return out;
  };
  // Function parameters must be an object schema, even for tools that take nothing.
  const top = walk(schema, 0) as Json;
  top['type'] ??= 'object';
  if (top['type'] === 'object') top['properties'] ??= {};
  return top;
}

function keeps(key: string, mode: SchemaMode): boolean {
  if (key === '$schema' || key === '$defs' || key === 'definitions') return false;
  return mode === 'full' || !BASIC_DROPS.has(key);
}

function isObject(value: unknown): value is Json {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function asObject(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Json) : {};
}
