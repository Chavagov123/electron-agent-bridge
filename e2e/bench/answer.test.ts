import { describe, expect, it } from 'vitest';

import { answers } from './answer.js';

describe('answers', () => {
  it('finds a number only as a whole value', () => {
    expect(answers('Item 437 costs $59.00.', '59.00')).toBe(true);
    expect(answers('59.00', '59.00')).toBe(true);
    expect(answers('The price of Item 437 is 3059.00.', '59.00')).toBe(false);
    expect(answers('It is 59.001', '59.00')).toBe(false);
    expect(answers('It is 1.59.00', '59.00')).toBe(false);
    expect(answers('It is 59.00, then 3059.00', '59.00')).toBe(true);
    expect(answers('Electron v37.0.0 runs it.', '37.0.0')).toBe(true);
    expect(answers('Electron 137.0.0', '37.0.0')).toBe(false);
  });

  it('finds words as whole words, ignoring case', () => {
    expect(answers('The log says: Fixture failure.', 'fixture failure')).toBe(true);
    expect(answers('prefixture failures', 'fixture failure')).toBe(false);
  });
});
