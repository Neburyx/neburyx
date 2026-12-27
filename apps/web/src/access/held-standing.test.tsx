import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createClientState } from '../state/client-state.js';
import { useStanding } from './held-access.js';
import { heldRecord, TAGS } from './held-kit.js';

const MADE = { sourceId: 'a', under: TAGS };

async function standing(identityMode: 'none' | 'user_based') {
  const state = createClientState();
  const record = heldRecord(state, { identityMode });
  await record.readAgain();
  const hook = renderHook(() => useStanding(state, MADE, true), { wrapper: ({ children }) => record.within(children) });
  await act(async () => undefined);
  return { record, hook };
}

describe('asking again how something held stands', () => {
  it('reads the record again where people sign in', async () => {
    const h = await standing('user_based');
    const before = h.record.reads();
    await act(async () => h.hook.result.current.again());
    expect(h.record.reads()).toBe(before + 1);
  });

  it('reads nothing where nobody signs in', async () => {
    const h = await standing('none');
    const before = h.record.reads();
    await act(async () => h.hook.result.current.again());
    expect(h.record.reads()).toBe(before);
    expect(h.hook.result.current.standing).toBe('current');
  });
});
