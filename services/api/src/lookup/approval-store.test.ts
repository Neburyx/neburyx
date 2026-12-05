import { describe, expect, it } from 'vitest';
import { memoryAppStore } from '../testing/app-store.js';

const binding = { actorId: 'u-1', investigationId: 'i-1', sourceId: 's-1' };
const entry = (id: string, expiresAtMs = 10_000) => ({ id, ...binding, expiresAtMs });

describe('the approval store (in memory)', () => {
  it('lets exactly one claim of an approval succeed, and says why the others did not', async () => {
    const store = memoryAppStore();
    await store.addLookupApproval(entry('a'), 100, 5);
    expect(await store.claimLookupApproval('a', binding, 200)).toBe('claimed');
    expect(await store.claimLookupApproval('a', binding, 201)).toBe('used');
    expect(await store.claimLookupApproval('zz', binding, 201)).toBe('unknown');
    await store.addLookupApproval(entry('b'), 300, 5);
    expect(await store.claimLookupApproval('b', { ...binding, actorId: 'u-2' }, 301)).toBe('other');
    expect(await store.claimLookupApproval('b', { ...binding, sourceId: 's-2' }, 301)).toBe('other');
    expect(await store.claimLookupApproval('b', binding, 20_000)).toBe('expired');
    expect(await store.claimLookupApproval('b', binding, 20_001)).toBe('unknown');
  });

  it('keeps at most five waiting per person, using up the oldest, and clears used and expired ones when another is added', async () => {
    const store = memoryAppStore();
    for (const [index, id] of ['a', 'b', 'c', 'd', 'e'].entries()) expect((await store.addLookupApproval(entry(id), 100 + index, 5)).usedUp).toEqual([]);
    expect((await store.addLookupApproval(entry('f'), 200, 5)).usedUp).toEqual(['a']);
    expect(await store.claimLookupApproval('a', binding, 201)).toBe('used');
    expect((await store.addLookupApproval(entry('g'), 202, 5)).usedUp).toEqual(['b']);
    // the used ones are gone after the next add
    await store.addLookupApproval(entry('h'), 203, 5);
    expect(await store.claimLookupApproval('a', binding, 204)).toBe('unknown');
    // another person's approvals are not counted
    expect((await store.addLookupApproval({ ...entry('z'), actorId: 'u-2' }, 205, 5)).usedUp).toEqual([]);
    // an expired one is cleared, not used up
    expect((await store.addLookupApproval(entry('late'), 20_000, 5)).usedUp).toEqual([]);
  });
});
