import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';

/** One NODE_OPTIONS token: its text as written (quotes included) and its value as Node reads it. */
interface Token {
  readonly raw: string;
  readonly value: string;
}

/**
 * Split NODE_OPTIONS the way Node does: on spaces only (a tab is part of a token), with double quotes
 * grouping and a backslash escaping the next character inside quotes.
 */
export function tokenize(options: string): Token[] {
  const tokens: Token[] = [];
  let index = 0;
  while (index < options.length) {
    while (index < options.length && options.charAt(index) === ' ') index++;
    if (index >= options.length) break;
    const start = index;
    let value = '';
    let quoted = false;
    while (index < options.length) {
      const char = options.charAt(index);
      if (!quoted && char === ' ') break;
      if (char === '"') {
        quoted = !quoted;
      } else if (quoted && char === '\\' && index + 1 < options.length) {
        index++;
        value += options.charAt(index);
      } else {
        value += char;
      }
      index++;
    }
    tokens.push({ raw: options.slice(start, index), value });
  }
  return tokens;
}

/**
 * NODE_OPTIONS without the `--require` (or `-r`, `--require=`) entries that load `isOwn`'s module.
 * Every other token is kept exactly as written. Returns `undefined` when nothing is left, and the input
 * unchanged when nothing matched.
 */
export function withoutRequireOf(options: string, isOwn: (spec: string) => boolean): string | undefined {
  const tokens = tokenize(options);
  const kept: string[] = [];
  let removed = false;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index];
    if (token === undefined) continue;
    const next = tokens[index + 1];
    if ((token.value === '--require' || token.value === '-r') && next !== undefined && isOwn(next.value)) {
      index++;
      removed = true;
      continue;
    }
    const inline = /^(?:--require|-r)=(.*)$/s.exec(token.value);
    if (inline?.[1] !== undefined && isOwn(inline[1])) {
      removed = true;
      continue;
    }
    kept.push(token.raw);
  }
  if (!removed) return options;
  return kept.length === 0 ? undefined : kept.join(' ');
}

/**
 * Whether `spec`, resolved as Node resolves a `--require` (from the working directory), is the file
 * `ownFile`. Anything that cannot be resolved for certain is not ours.
 */
export function resolvesTo(spec: string, ownFile: string, cwd: string = process.cwd()): boolean {
  try {
    const resolved = createRequire(join(cwd, 'noop.js')).resolve(spec);
    return samePath(realpathSync(resolved), realpathSync(ownFile));
  } catch {
    return false;
  }
}

function samePath(a: string, b: string): boolean {
  return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
}
