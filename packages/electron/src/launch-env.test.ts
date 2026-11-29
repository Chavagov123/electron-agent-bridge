import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { resolvesTo, tokenize, withoutRequireOf } from './launch-env.js';

const ours = (spec: string): boolean => spec.endsWith('inject.cjs');

describe('tokenize', () => {
  it('keeps a tab inside its token, as Node splits on spaces only', () => {
    expect(tokenize('--a\t--b c').map((token) => token.raw)).toEqual(['--a\t--b', 'c']);
  });

  it('splits like Node: spaces, double quotes, backslash escapes inside quotes', () => {
    expect(tokenize('  --a  "b c"  "d\\"e" f')).toEqual([
      { raw: '--a', value: '--a' },
      { raw: '"b c"', value: 'b c' },
      { raw: '"d\\"e"', value: 'd"e' },
      { raw: 'f', value: 'f' },
    ]);
  });
});

describe('withoutRequireOf', () => {
  it('removes every spelling of our --require and keeps everything else exactly', () => {
    expect(withoutRequireOf('--max-old-space-size=4096 --require "C:\\x y\\inject.cjs"', ours)).toBe(
      '--max-old-space-size=4096',
    );
    expect(withoutRequireOf('-r /a/inject.cjs --inspect', ours)).toBe('--inspect');
    expect(withoutRequireOf('--require=/a/inject.cjs', ours)).toBeUndefined();
    expect(withoutRequireOf('--require "./other.js" --require /a/inject.cjs', ours)).toBe(
      '--require "./other.js"',
    );
  });

  it('returns the input untouched when nothing is ours', () => {
    const options = '--require  ./other.js   --trace-warnings';
    expect(withoutRequireOf(options, ours)).toBe(options);
    expect(withoutRequireOf('--require', ours)).toBe('--require');
  });
});

describe('resolvesTo', () => {
  it('matches the same file through relative and absolute specs, and nothing else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'eab-env-'));
    mkdirSync(join(dir, 'lib'));
    const own = join(dir, 'lib', 'inject.cjs');
    writeFileSync(own, '');
    writeFileSync(join(dir, 'lib', 'other.cjs'), '');
    expect(resolvesTo(own, own, dir)).toBe(true);
    expect(resolvesTo('./lib/inject.cjs', own, dir)).toBe(true);
    expect(resolvesTo('./lib/other.cjs', own, dir)).toBe(false);
    expect(resolvesTo('./lib/missing.cjs', own, dir)).toBe(false);
  });
});
