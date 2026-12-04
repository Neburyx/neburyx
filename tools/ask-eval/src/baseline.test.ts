import { describe, expect, it } from 'vitest';
import { belowBaseline } from './baseline.js';
import type { Result } from './report.js';

const HASH = 'a'.repeat(64);
const baseline = { replay: { model: 'm', questions: HASH, refusals: 7, plans: 28 } };
const result = (refused: number, right: number): Result => ({ refusals: { total: 7, refused }, plans: { total: 28, right, allowedMisses: 2 }, unsupported: 0, misses: [], scripted: false, targetsMet: true });

describe('a run against its baseline', () => {
  it('holds when both counts are met', () => {
    expect(belowBaseline(baseline, HASH, result(7, 28), 'm')).toBeUndefined();
    expect(belowBaseline({}, HASH, result(0, 0), 'm')).toBeUndefined();
  });

  it('names the refusals below the baseline, and the plans below it, with their counts', () => {
    expect(belowBaseline(baseline, HASH, result(6, 28), 'm')).toBe('refusals refused 6 is below the baseline 7');
    expect(belowBaseline(baseline, HASH, result(7, 27), 'm')).toBe('plans right 27 is below the baseline 28');
  });

  it('refuses a baseline made for another model, and one made for other questions', () => {
    expect(() => belowBaseline(baseline, HASH, result(7, 28), 'other')).toThrow('the baseline was made for another model');
    expect(() => belowBaseline(baseline, 'b'.repeat(64), result(7, 28), 'm')).toThrow('the baseline was made for other questions');
  });
});
