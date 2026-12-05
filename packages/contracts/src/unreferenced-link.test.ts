import { describe, expect, it } from 'vitest';
import { expandPageSchema, unreferencedLinkSchema } from './expand.js';

const link = { type: 'KNOWS', direction: 'out', farEntityType: 'person', reason: 'stable-id-over-bound' } as const;
const count = (value: number) => ({ value, quality: 'exact', scope: 'expand:ends-over-bound' });

describe('an unreferenced link', () => {
  it('has no field that could carry an ID', () => {
    expect(Object.keys(unreferencedLinkSchema.shape).sort()).toEqual(['direction', 'farEntityType', 'members', 'reason', 'type']);
    for (const key of ['stableId', 'title', 'from', 'to', 'ref']) expect(unreferencedLinkSchema.safeParse({ ...link, [key]: 'x' }).success).toBe(false);
  });

  it('adds up to endsOverBound on a page, and a page with one and not the other is refused', () => {
    const base = { neighborType: 'leaf', returned: 1, hasMore: false, matchingTotal: { value: 1, quality: 'exact', scope: 'expand:page' } };
    expect(expandPageSchema.safeParse({ ...base, endsOverBound: count(3), unreferencedLinks: [{ ...link, members: 3 }] }).success).toBe(true);
    expect(expandPageSchema.safeParse({ ...base, endsOverBound: count(4), unreferencedLinks: [{ ...link, members: 3 }] }).success).toBe(false);
    expect(expandPageSchema.safeParse({ ...base, unreferencedLinks: [link] }).success).toBe(false);
  });
});
