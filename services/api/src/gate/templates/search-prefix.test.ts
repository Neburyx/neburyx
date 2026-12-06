import { describe, expect, it } from 'vitest';
import { prefixUpperBoundOf, searchPrefixTemplate } from './search-prefix.js';

describe('the first string after every string that starts with the text', () => {
  it.each([
    ['AC-04', 'AC-05'],
    ['a', 'b'],
    ['😀', '😁'],
    ['ab퟿', 'ab'],
    ['ab\u{10ffff}', 'ac'],
    ['a\u{10ffff}\u{10ffff}', 'b'],
  ])('is %j for %j', (text, upper) => {
    expect(prefixUpperBoundOf(text)).toBe(upper);
  });

  it('is absent for a text of nothing but the top code point', () => {
    expect(prefixUpperBoundOf('\u{10ffff}\u{10ffff}')).toBeUndefined();
  });

  it.each(['AC-04', 'ab', '😀x', 'Zz'])('is above the text and every string that starts with %j, and below the next prefix', (text) => {
    const upper = prefixUpperBoundOf(text) ?? '';
    for (const longer of [text, `${text}a`, `${text}\u{10ffff}`, `${text}zzz`]) expect(longer < upper).toBe(true);
  });

  it('refuses a text of nothing but the top code point as a parameter of the template', () => {
    expect(searchPrefixTemplate.paramsSchema.safeParse({ text: '\u{10ffff}\u{10ffff}', targets: [] }).success).toBe(false);
    expect(searchPrefixTemplate.paramsSchema.safeParse({ text: 'AB', targets: [] })).toMatchObject({ success: true, data: { upper: 'AC' } });
  });
});
