import { describe, expect, it } from 'vitest';
import { screeningResponseSchema } from './screenings.js';

const count = { quality: 'exact', value: 1, scope: 'elements' };
const counted = { screened: count, partlyScreened: count, matched: count, skipped: count, skippedByReason: {}, notReached: count, matches: count, matchCap: 10, matchesNotShown: count, comparisons: { spent: 1, budget: 2 }, complete: true };
const accepts = (coverage: unknown): boolean => screeningResponseSchema.safeParse({ screeningId: 's', lists: [], elements: [], coverage }).success;

describe('the coverage of a screening result', () => {
  it('is either every figure of the run or whether it finished alone', () => {
    expect(accepts(counted)).toBe(true);
    expect(accepts({ complete: false })).toBe(true);
  });

  it.each([
    ['one figure beside it', { complete: true, matches: count }],
    ['the list the run stopped in beside it', { complete: false, stoppedIn: 'list-one' }],
    ['the comparisons beside it', { complete: true, comparisons: { spent: 1, budget: 2 } }],
    ['nothing at all', {}],
  ])('has no other form: %s', (_label, coverage) => {
    expect(accepts(coverage)).toBe(false);
  });
});
