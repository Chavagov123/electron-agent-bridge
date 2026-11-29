/** What a data-like object key holds; such keys are values, not field names, and are never shown. */
export type DataKeyKind = 'path' | 'url' | 'email' | 'uuid' | 'hash';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{16,}$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_EMAIL = 254;

const SLASH = 47;
const BACKSLASH = 92;
const COLON = 58;
const AT = 64;
const DIGIT_0 = 48;
const DIGIT_9 = 57;
const DOT = 46;
const TILDE = 126;

/**
 * The kind of data an object key holds, or `undefined` for an ordinary field name. Deliberately narrow:
 * only keys that cannot be identifiers (separators, `@`, `://`) or have an unmistakable form (UUID,
 * long hex hash) count, so real field names are always kept. One pass over the characters, regexes
 * only for the rare candidates: this runs for every shown key of every recorded IPC payload.
 */
export function dataKeyKind(key: string): DataKeyKind | undefined {
  if (FIELD_NAMES.has(key)) return undefined;
  const kind = classify(key);
  // Index-like keys (`0`, `1`, ids) are one-offs: caching them would only crowd out real field names.
  if (kind === undefined && key.length <= 64 && !isDigit(key.charCodeAt(0))) {
    if (FIELD_NAMES.size >= MAX_FIELD_NAMES) FIELD_NAMES.clear();
    FIELD_NAMES.add(key);
  }
  return kind;
}

/** Field names seen before (they repeat across messages); data-like keys are never kept here. Bounded. */
const FIELD_NAMES = new Set<string>();
const MAX_FIELD_NAMES = 1_024;

function isDigit(code: number): boolean {
  return code >= DIGIT_0 && code <= DIGIT_9;
}

function classify(key: string): DataKeyKind | undefined {
  const marked = scan(key);
  if (marked !== 'at' && marked !== undefined) return marked;
  // The length cap (the longest valid address) bounds the regex: pages choose these keys.
  if (marked === 'at') return key.length <= MAX_EMAIL && EMAIL.test(key) ? 'email' : undefined;
  if (key.length < 16) return undefined;
  if (key.length === 36 && UUID.test(key)) return 'uuid';
  return HASH.test(key) ? 'hash' : undefined;
}

/**
 * One pass over the characters. A URL is `scheme://`; a path has a backslash, starts like one (`/`, `.`,
 * `~`, a drive letter) or has at least two slashes, so single-slash field names (`text/plain`, `km/h`) stay
 * names.
 * `@` makes a candidate email.
 */
function scan(key: string): 'path' | 'url' | 'at' | undefined {
  let colon = -1;
  let at = false;
  let separators = 0;
  for (let index = 0; index < key.length; index++) {
    const code = key.charCodeAt(index);
    // Letters, digits and `_` (almost every character of a field name) are never of interest.
    if (code > AT ? code !== BACKSLASH : code >= DIGIT_0 && code <= DIGIT_9) continue;
    // No field name has a backslash: any one makes a (Windows) path, `src\plan.ts` included.
    if (code === BACKSLASH) return 'path';
    if (code === SLASH) {
      if (isUrlAt(key, colon, index)) return 'url';
      separators++;
      if (separators >= 2 || startsLikePath(key, colon)) return 'path';
    } else if (code === COLON && colon < 0) colon = index;
    else if (code === AT) at = true;
  }
  return at ? 'at' : undefined;
}

function isUrlAt(key: string, colon: number, slash: number): boolean {
  return colon >= 0 && slash === colon + 1 && key.charCodeAt(slash + 1) === SLASH;
}

/** `/x`, `\x`, `./x`, `~/x`, or a drive letter (`C:`). */
function startsLikePath(key: string, colon: number): boolean {
  const first = key.charCodeAt(0);
  return colon === 1 || first === SLASH || first === BACKSLASH || first === DOT || first === TILDE;
}
