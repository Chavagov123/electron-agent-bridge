import { describe, expect, it } from 'vitest';

import { dataKeyKind } from './data-key.js';
import { shapeOf } from './shape.js';
import { renderShape, shapeTreeOf, mergeShape } from './shape-tree.js';

describe('dataKeyKind', () => {
  it('recognises keys that are data', () => {
    expect(dataKeyKind('C:\\Users\\me\\notes.md')).toBe('path');
    expect(dataKeyKind('/home/me/notes.md')).toBe('path');
    expect(dataKeyKind('/tmp')).toBe('path');
    expect(dataKeyKind('./notes.md')).toBe('path');
    expect(dataKeyKind('~/notes.md')).toBe('path');
    expect(dataKeyKind('D:/notes.md')).toBe('path');
    expect(dataKeyKind('notes/2024/a.md')).toBe('path');
    expect(dataKeyKind('src\\secret-plan.ts')).toBe('path');
    expect(dataKeyKind('https://example.com/a')).toBe('url');
    expect(dataKeyKind('me@example.com')).toBe('email');
    expect(dataKeyKind('a@b.co')).toBe('email');
    expect(dataKeyKind('123e4567-e89b-12d3-a456-426614174000')).toBe('uuid');
    expect(dataKeyKind('9f86d081884c7d659a2feaa0c55ad015')).toBe('hash');
  });

  it('answers the same however many keys it has seen (the memo is bounded and never changes a result)', () => {
    for (let index = 0; index < 5_000; index++) dataKeyKind(`field${index}`);
    expect(dataKeyKind('/home/me/notes.md')).toBe('path');
    expect(dataKeyKind('field4999')).toBeUndefined();
    expect(dataKeyKind('id')).toBeUndefined();
  });

  it('stays fast on hostile keys a page can send', () => {
    const started = Date.now();
    expect(dataKeyKind(`a@${'.'.repeat(400_000)} `)).toBeUndefined();
    expect(dataKeyKind(`${'0'.repeat(400_000)}g`)).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(200);
  });

  it('keeps every ordinary field name', () => {
    for (const key of [
      'id',
      'filePath',
      'session',
      'x-api-key',
      'appLang',
      'de-DE',
      '0',
      '404',
      'a.b.c',
      '@scope',
      'deadbeef',
      'createdAt_utc_timestamp_ms',
      'text/plain',
      'application/json',
      'km/h',
      'n/a',
    ]) {
      expect(dataKeyKind(key)).toBeUndefined();
    }
  });
});

describe('data-like keys in shapes', () => {
  const byPath = {
    open: true,
    'C:\\Users\\me\\a.md': { size: 1 },
    'C:\\Users\\me\\b.md': { size: 2 },
  };

  it('shapeOf counts and types them without writing them out', () => {
    const shape = shapeOf(byPath);
    expect(shape).toBe('{open: boolean, [path ×2]: {size: number}}');
    expect(shape).not.toContain('Users');
  });

  it('shapeOf is unchanged for ordinary objects', () => {
    expect(shapeOf({ id: 1, tags: ['a'] })).toBe('{id: number, tags: string[1]}');
  });

  it('inferred schemas keep named keys and fold data keys into one index', () => {
    const node = mergeShape(
      shapeTreeOf(byPath),
      shapeTreeOf({ open: false, '/x/c.md': { size: 3, dirty: true } }),
    );
    const text = renderShape(node);
    expect(text).toBe('{open: boolean, [path]: {size: number, dirty?: boolean}}');
    expect(text).not.toContain('Users');
  });

  it('treats keys named like Object.prototype members as ordinary fields', () => {
    const hostile = JSON.parse('{"__proto__": {"x": 1}, "node": 2}') as unknown;
    const node = mergeShape(shapeTreeOf(hostile), shapeTreeOf({ toString: 'a', node: 3 }));
    expect(renderShape(node)).toBe('{__proto__?: {x: number}, node: number, toString?: string}');
  });
});
