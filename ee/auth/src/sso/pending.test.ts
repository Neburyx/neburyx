import { describe, expect, it } from 'vitest';
import { createPendingSignIns, type PendingSignIns } from './pending.js';

const signIn = { bindingHash: 'h', nonce: 'n', verifier: 'v', returnPath: '/' };

const filled = async (pending: PendingSignIns, count: number): Promise<boolean[]> => Promise.all(Array.from({ length: count }, (_, index) => pending.add(`state-${index}`, signIn)));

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
    expect(await pending.add('late', signIn)).toBe(false);

    at = 10 * 60_000;
    expect(await pending.isFull()).toBe(false);
    expect(await pending.add('late', signIn)).toBe(true);
  });

  it('gives a sign-in once, to the browser that started it alone', async () => {
    const pending = createPendingSignIns();
    await pending.add('state', signIn);

    expect(await pending.take('state', 'another-browser')).toBeUndefined();
    expect(await pending.take('unknown', 'h')).toBeUndefined();
    expect(await Promise.all([pending.take('state', 'h'), pending.take('state', 'h')])).toEqual([signIn, undefined]);
  });

  it('completes those it holds while full, and takes another once one is used', async () => {
    const pending = createPendingSignIns({ limit: 2 });
    await filled(pending, 2);
    expect(await pending.add('refused', signIn)).toBe(false);

    expect(await pending.take('state-0', 'h')).toEqual(signIn);
    expect(await pending.add('next', signIn)).toBe(true);
    expect(await pending.take('state-1', 'h')).toEqual(signIn);
  });

  it('knows nothing of one after ten minutes', async () => {
    let at = 0;
    const pending = createPendingSignIns({ now: () => at });
    await pending.add('state', signIn);

    at = 10 * 60_000;

    expect(await pending.take('state', 'h')).toBeUndefined();
  });
});
