import { describe, expect, it } from 'vitest';
import { countPattern, expectSameKeys } from './key-sets.ts';

describe('the key comparison the table checks use', () => {
  it('passes the same keys, each once, in any order unless asked for one', () => {
    expect(() => expectSameKeys(['b', 'a'], ['a', 'b'], 'set')).not.toThrow();
    expect(() => expectSameKeys(['a', 'b'], ['a', 'b'], 'set', true)).not.toThrow();
  });

  it('(canary) fails on a key listed twice, even with nothing missing or extra', () => {
    expect(() => expectSameKeys(['a', 'a', 'b'], ['a', 'b'], 'set')).toThrow('set: listed more than once [a]');
  });

  it('(canary) fails on a missing key, an extra key and another order', () => {
    expect(() => expectSameKeys(['a'], ['a', 'b'], 'set')).toThrow('set: missing [b]; extra []');
    expect(() => expectSameKeys(['a', 'b', 'c'], ['a', 'b'], 'set')).toThrow('set: missing []; extra [c]');
    expect(() => expectSameKeys(['b', 'a'], ['a', 'b'], 'set', true)).toThrow('set: the same keys in another order');
  });

  it('(canary) fails when the expected list itself repeats a key', () => {
    expect(() => expectSameKeys(['a', 'b'], ['a', 'a', 'b'], 'set')).toThrow('set: the expected list repeats [a]');
  });

  it('matches a count standing alone and not inside a larger one', () => {
    expect(countPattern(1, 'shown').test('8 entities · 1 shown')).toBe(true);
    expect(countPattern(1, 'shown').test('11 shown')).toBe(false);
    expect(countPattern(1, 'shown').test('1,001 shown')).toBe(false);
    expect(countPattern(1001, 'shown').test('1,001 shown')).toBe(true);
  });
});
