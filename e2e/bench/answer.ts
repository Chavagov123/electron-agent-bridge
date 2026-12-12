/**
 * Whether an agent's final answer contains the expected one as a whole value: "59.00" is in "costs
 * $59.00." but not in "3059.00" or "59.001", and "fixture failure" is not in "prefixture failures".
 */
export function answers(text: string, expected: string): boolean {
  const haystack = text.toLowerCase();
  const needle = expected.toLowerCase();
  for (let at = haystack.indexOf(needle); at !== -1; at = haystack.indexOf(needle, at + 1)) {
    if (clearBefore(haystack, at, needle) && clearAfter(haystack, at + needle.length, needle)) return true;
  }
  return false;
}

const DIGIT = /\d/;
const WORD = /[\p{L}\p{N}]/u;

/** The character before must not continue the value: a digit (or "3." of "3.59.00") before a number, a letter or digit before a word. */
function clearBefore(text: string, at: number, needle: string): boolean {
  const before = text[at - 1];
  if (before === undefined) return true;
  if (!DIGIT.test(needle[0] ?? '')) return !WORD.test(before);
  if (DIGIT.test(before)) return false;
  return !((before === '.' || before === ',') && DIGIT.test(text[at - 2] ?? ''));
}

/** Likewise after: a digit (or ".1" of "59.001"… or ",000") after a number, a letter or digit after a word. */
function clearAfter(text: string, end: number, needle: string): boolean {
  const after = text[end];
  if (after === undefined) return true;
  if (!DIGIT.test(needle.at(-1) ?? '')) return !WORD.test(after);
  if (DIGIT.test(after)) return false;
  return !((after === '.' || after === ',') && DIGIT.test(text[end + 1] ?? ''));
}
