import { describe, expect, it } from 'vitest';
import { createPendingSignIns, type PendingSignIns } from './pending.js';

const signIn = { bindingHash: 'h', browserHash: 'browser', nonce: 'n', verifier: 'v', returnPath: '/' };

const filled = async (pending: PendingSignIns, count: number): Promise<boolean[]> => Promise.all(Array.from({ length: count }, (_, index) => pending.add(`state-${index}`, { ...signIn, browserHash: `browser-${index}` })));

describe('the started sign-ins', () => {
  it('holds 1,000 and no more, however many start at once', async () => {
    const pending = createPendingSignIns();

    const kept = await filled(pending, 1005);

    expect(kept.filter(Boolean)).toHaveLength(1000);
    expect(await pending.isFull()).toBe(true);
  });

  it('takes another once one of them has expired, after ten minutes', async () => {
    let at = 0;
    const pending = createPendingSignIns({ now: () => at, limit: 2 });
    await filled(pending, 2);

    at = 10 * 60_000 - 1;
    expect(await pending.add('late', { ...signIn, browserHash: 'late' })).toBe(false);

    at = 10 * 60_000;
    expect(await pending.isFull()).toBe(false);
    expect(await pending.add('late', { ...signIn, browserHash: 'late' })).toBe(true);
  });

  it('gives a sign-in once, to the browser that started it alone', async () => {
    const pending = createPendingSignIns();
    await pending.add('state', signIn);

    expect(await pending.take('state', 'another-browser')).toBeUndefined();
    expect(await pending.take('unknown', 'h')).toBeUndefined();
    expect(await Promise.all([pending.take('state', 'h'), pending.take('state', 'h')])).toEqual([expect.objectContaining(signIn), undefined]);
  });

  it('completes those it holds while full, and takes another once one is used', async () => {
    const pending = createPendingSignIns({ limit: 2 });
    await filled(pending, 2);
    expect(await pending.add('refused', { ...signIn, browserHash: 'refused' })).toBe(false);

    expect(await pending.take('state-0', 'h')).toMatchObject({ verifier: 'v' });
    expect(await pending.add('next', { ...signIn, browserHash: 'next' })).toBe(true);
    expect(await pending.take('state-1', 'h')).toMatchObject({ verifier: 'v' });
  });

  it('knows nothing of one after ten minutes', async () => {
    let at = 0;
    const pending = createPendingSignIns({ now: () => at });
    await pending.add('state', signIn);

    at = 10 * 60_000;

    expect(await pending.take('state', 'h')).toBeUndefined();
  });
});

describe('the sign-ins of one browser', () => {
  const later = { ...signIn, bindingHash: 'later' };
  const settledNow = async (waiting: Promise<boolean>) => Promise.race([waiting, new Promise<'waiting'>((resolve) => setImmediate(() => resolve('waiting')))]);

  it('drops the one still to come back when the browser starts again, and no other browser’s', async () => {
    const pending = createPendingSignIns({ limit: 2 });
    await pending.add('first', signIn);
    await pending.add('other', { ...signIn, bindingHash: 'another', browserHash: 'another' });

    // full, and the start takes the place of the one it replaces
    expect(await pending.add('second', later)).toBe(true);

    expect(await pending.take('first', 'h')).toBeUndefined();
    expect(await pending.take('other', 'another')).toBeDefined();
    expect(await pending.take('second', 'later')).toBeDefined();
  });

  it('makes one under way lose without waiting for it, when it has not claimed its commit', async () => {
    const pending = createPendingSignIns();
    await pending.add('first', signIn);
    const first = await pending.take('first', 'h');

    expect(await settledNow(pending.add('second', later))).toBe(true);

    expect(first?.claim()).toBe(false);
    expect(first?.settle()).toBe(true);
  });

  it('lets no claim in between finding none and replacing', async () => {
    const pending = createPendingSignIns();
    await pending.add('first', signIn);
    const first = await pending.take('first', 'h');

    const second = pending.add('second', later);
    // in the same turn as the start, before anything it awaits
    const claimed = first?.claim();

    expect(claimed).toBe(false);
    expect(await second).toBe(true);
  });

  it('waits for one that has claimed its commit, which keeps its result', async () => {
    const pending = createPendingSignIns();
    await pending.add('first', signIn);
    const first = await pending.take('first', 'h');
    expect(first?.claim()).toBe(true);

    const second = pending.add('second', later);
    expect(await settledNow(second)).toBe('waiting');
    expect(first?.settle()).toBe(false);

    expect(await second).toBe(true);
  });

  it('gives up on a commit that does not end in time: the start keeps nothing, the earlier result is discarded and no later start waits', async () => {
    const pending = createPendingSignIns({ commitWaitMs: 10 });
    await pending.add('first', signIn);
    const first = await pending.take('first', 'h');
    first?.claim();

    expect(await pending.add('second', later)).toBe(false);

    expect(await pending.take('second', 'later')).toBeUndefined();
    expect(await settledNow(pending.add('third', later))).toBe(true);
    expect(first?.settle()).toBe(true);
  });
});
