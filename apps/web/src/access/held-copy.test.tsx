import { act } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { fakeClient } from '../api/fake-client.js';
import { createClientState } from '../state/client-state.js';
import { node } from '../state/test-data.js';
import { mayCopyView, writeAllowed } from './clipboard-held.js';
import { heldRecord, OTHER_ALLOWANCE } from './held-kit.js';
import { refReads } from './held-restricted-kit.js';

const REFS = { entities: [node('a', 'e-1').ref], edges: [], aggregates: [], derived: [] };

async function harness({ restricted = false } = {}) {
  const state = createClientState();
  state.bindSource('a');
  const record = heldRecord(state, { restricted });
  await record.readAgain();
  const reads = refReads();
  const written: string[] = [];
  const write = vi.fn(async (text: string) => void written.push(text));
  const copy = () => act(() => writeAllowed(state, 'row', () => mayCopyView(state, fakeClient({ readRefs: reads.readRefs }), 'a', REFS, false), write));
  return { record, reads, written, copy };
}

describe('rows of the loaded view on the clipboard', () => {
  it('are written once the record, read again, gives the same access', async () => {
    const h = await harness();
    await h.copy();
    expect(h.written).toEqual(['row']);
  });

  it.each([
    ['gives another allowance, unknown to the page until it is read', (h: Awaited<ReturnType<typeof harness>>) => h.record.changeQuietly(OTHER_ALLOWANCE)],
    ['cannot be read', (h: Awaited<ReturnType<typeof harness>>) => h.record.fail()],
  ])('are not written where the record %s', async (_name, lose) => {
    const h = await harness();
    lose(h);
    await expect(h.copy()).rejects.toThrow();
    expect(h.written).toEqual([]);
  });

  it('are not written for a restricted person where an item of them is gone', async () => {
    const h = await harness({ restricted: true });
    h.reads.remove('e-1');
    await expect(h.copy()).rejects.toThrow();
    expect(h.written).toEqual([]);
  });

  it('are written for a restricted person where every item is still there', async () => {
    const h = await harness({ restricted: true });
    await h.copy();
    expect(h.reads.calls.length).toBeGreaterThan(0);
    expect(h.written).toEqual(['row']);
  });
});
