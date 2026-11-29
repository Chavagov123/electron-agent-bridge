import { dataKeyKind, type DataKeyKind } from './data-key.js';

/** Limits for {@link shapeOf}. */
export interface ShapeLimits {
  readonly maxDepth: number;
  readonly maxKeys: number;
  /** The rendered shape is clipped to this many characters. */
  readonly maxChars: number;
}

const DEFAULT_LIMITS: ShapeLimits = { maxDepth: 4, maxKeys: 20, maxChars: 500 };
/** Array elements sampled to describe the element type. */
const SAMPLE = 10;

interface Walk {
  readonly limits: ShapeLimits;
  readonly seen: Set<object>;
  /**
   * Values still allowed to be visited. Every visited value adds at least one character, so once
   * `maxChars` values are described the result would be clipped anyway: stop walking instead of
   * expanding shared references (which are walked once per path) without bound.
   */
  nodesLeft: number;
}

/**
 * Describe the *type* of a value without any of its contents, e.g. `{id: number, tags: string[2]}`.
 * This is what the bridge records by default for IPC arguments: enough to understand traffic,
 * nothing that leaks data. Cycle-safe, bounded in work and size, never throws (hostile getters included).
 */
export function shapeOf(value: unknown, limits: Partial<ShapeLimits> = {}): string {
  // Most calls pass no limits: reuse the defaults instead of copying them every time.
  const effective =
    limits.maxDepth === undefined && limits.maxKeys === undefined && limits.maxChars === undefined
      ? DEFAULT_LIMITS
      : { ...DEFAULT_LIMITS, ...limits };
  const walk: Walk = { limits: effective, seen: new Set(), nodesLeft: effective.maxChars };
  const text = describe(value, walk, 0);
  return text.length > effective.maxChars ? `${text.slice(0, Math.max(0, effective.maxChars - 1))}…` : text;
}

function describe(value: unknown, walk: Walk, depth: number): string {
  if (walk.nodesLeft <= 0) return '…';
  walk.nodesLeft--;
  if (value === null) return 'null';
  // Primitives and functions are described by their type name alone.
  return typeof value === 'object' ? describeObject(value, walk, depth) : typeof value;
}

function describeObject(value: object, walk: Walk, depth: number): string {
  if (walk.seen.has(value)) return '[circular]';
  walk.seen.add(value);
  // Everything that touches the object is guarded: revoked proxies throw even on `instanceof`.
  try {
    // Plain objects and arrays (nearly every IPC payload) are never builtins: skip those checks.
    const prototype: unknown = Object.getPrototypeOf(value);
    const array = Array.isArray(value);
    const plain = array || prototype === Object.prototype || prototype === null;
    const special = plain ? undefined : describeBuiltin(value);
    if (special !== undefined) return special;
    if (depth >= walk.limits.maxDepth) return array ? `[…${value.length}]` : '{…}';
    return array ? describeArray(value, walk, depth) : describeRecord(value, prototype, walk, depth);
  } catch {
    return '[unreadable]';
  } finally {
    walk.seen.delete(value);
  }
}

function describeBuiltin(value: object): string | undefined {
  if (value instanceof Date) return 'Date';
  if (value instanceof RegExp) return 'RegExp';
  if (value instanceof Error) return value.name || 'Error';
  if (value instanceof Map) return `Map(${value.size})`;
  if (value instanceof Set) return `Set(${value.size})`;
  if (value instanceof ArrayBuffer) return `ArrayBuffer(${value.byteLength})`;
  if (ArrayBuffer.isView(value)) return `${value.constructor.name}(${value.byteLength})`;
  if (value instanceof Promise) return 'Promise';
  return undefined;
}

function describeArray(value: unknown[], walk: Walk, depth: number): string {
  if (value.length === 0) return '[]';
  const types = new Set<string>();
  const sampled = Math.min(value.length, SAMPLE);
  for (let index = 0; index < sampled; index++) types.add(describe(value[index], walk, depth + 1));
  const union = [...types].join(' | ');
  const element = types.size > 1 ? `(${union})` : union;
  return `${element}[${value.length}]`;
}

function describeRecord(value: object, prototype: unknown, walk: Walk, depth: number): string {
  const keys = Object.keys(value);
  const shown: string[] = [];
  // The same keys as always are looked at (the first `maxKeys`; later ones were only ever counted).
  // Those that are data (file paths, ids, emails) are values: counted and typed, never written out.
  let data: Map<DataKeyKind, { count: number; types: Set<string> }> | undefined;
  let accounted = 0;
  for (const key of keys) {
    if (accounted >= walk.limits.maxKeys || walk.nodesLeft <= 0) break;
    const kind = dataKeyKind(key);
    const type = describe((value as Record<string, unknown>)[key], walk, depth + 1);
    accounted++;
    if (kind === undefined) {
      shown.push(`${key}: ${type}`);
      continue;
    }
    data ??= new Map();
    const group = data.get(kind);
    if (group) {
      group.count++;
      group.types.add(type);
    } else {
      data.set(kind, { count: 1, types: new Set([type]) });
    }
  }
  if (data) {
    for (const [kind, { count, types }] of data) {
      shown.push(`[${kind}${count > 1 ? ` ×${count}` : ''}]: ${[...types].join(' | ')}`);
    }
  }
  if (keys.length > accounted) shown.push(`…+${keys.length - accounted}`);
  const name = prototype === Object.prototype || prototype === null ? '' : constructorName(prototype);
  return `${name}{${shown.join(', ')}}`;
}

function constructorName(prototype: unknown): string {
  const ctor: unknown = (prototype as { constructor?: unknown }).constructor;
  return typeof ctor === 'function' && ctor.name !== 'Object' ? ctor.name : '';
}
