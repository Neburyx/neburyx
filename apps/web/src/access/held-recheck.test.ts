import { act, renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createClientState, type ClientState } from '../state/client-state.js';
import { fakeClient } from '../api/fake-client.js';
import { hold, madeBy } from './gate.js';
import { recheckSource, useStanding } from './held-access.js';
import { ACCESS, heldRecord, TAGS, under } from './held-kit.js';
import { heldAccessOf } from './held-record.js';
import { useCovered } from './use-covered.js';
import { useDisplay } from './use-display.js';

const INVESTIGATION = '0198c0de-0000-7000-8000-000000000001';

function shown(state: ClientState): void {
  const record = { title: 'Investigation', caseRef: null, status: 'open', readOnly: false, sourceState: 'available', version: 1, save: { kind: 'unsaved' } } as const;
  state.show({ access: ACCESS, id: INVESTIGATION, sourceId: 'a', record, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
}

/** A signed-in person with sources `a`, shown, and `b`, whose record has been read. */
async function reading(identityMode: 'none' | 'user_based' = 'user_based') {
  const state = createClientState();
  const record = heldRecord(state, { identityMode, accessed: true, second: 'b' });
  shown(state);
  await record.readAgain();
  const hook = renderHook(() => useCovered(state));
  const access = heldAccessOf(state);
  const of = (sourceId: string) => access.standing({ sourceId, under: TAGS });
  const refused = async (source: Parameters<typeof recheckSource>[1]) => {
    await act(async () => recheckSource(state, source));
  };
  return { state, record, access, of, refused, covered: () => hook.result.current };
}

describe('a request refused because its source is unavailable', () => {
  it('reads the record at once, once for every refusal while that read is out, and draws nothing of the source until it answers', async () => {
    const h = await reading();
    const release = h.record.hold();
    const before = h.record.reads();
    await h.refused({ sourceId: 'a' });
    await h.refused({ sourceId: 'a' });
    expect(h.record.reads()).toBe(before + 1);
    expect([h.covered(), h.of('a'), h.access.offerable('a')]).toEqual([true, 'unchecked', false]);
    expect([h.of('b'), h.access.offerable('b')]).toEqual(['current', true]);
    await act(async () => release());
    expect([h.covered(), h.of('a'), h.access.offerable('a')]).toEqual([false, 'current', true]);
  });

  it('stays covered where the answer gives the source no tag, or cannot be had', async () => {
    const untagged = await reading();
    await untagged.record.change(TAGS);
    const release = untagged.record.hold();
    await untagged.refused({ sourceId: 'a' });
    untagged.record.changeQuietly(undefined);
    await act(async () => release());
    expect(untagged.of('a')).toBe('unchecked');

    const unread = await reading();
    unread.record.fail();
    await unread.refused({ sourceId: 'a' });
    expect([unread.covered(), unread.of('a')]).toEqual([true, 'unchecked']);
  });

  it('is about the source of the investigation it names, and the one shown where it names none', async () => {
    const h = await reading();
    h.record.hold();
    const before = h.record.reads();
    await h.refused({ investigationId: 'another-investigation' });
    // never shown here, so no source is held back; the person is still read again
    expect(h.record.reads()).toBe(before + 1);
    expect([h.covered(), h.of('a'), h.of('b')]).toEqual([false, 'current', 'current']);
    await h.refused({ investigationId: INVESTIGATION });
    expect(h.covered()).toBe(true);

    const unnamed = await reading();
    unnamed.record.hold();
    await unnamed.refused(undefined);
    expect([unnamed.covered(), unnamed.of('b')]).toEqual([true, 'current']);
  });

  it('reads nothing where nobody signs in', async () => {
    const h = await reading('none');
    const before = h.record.reads();
    await h.refused({ sourceId: 'a' });
    await h.refused({ investigationId: 'another-investigation' });
    expect([h.record.reads(), h.covered(), h.of('a')]).toEqual([before, false, 'current']);
  });
});

describe('something held while its source is read again for a refusal', () => {
  it('is being checked, not unchecked, so that nothing reads it again for having been refused', async () => {
    const state = createClientState();
    const record = heldRecord(state);
    await record.readAgain();
    const made = { sourceId: 'a', under: TAGS };
    const hook = renderHook(() => useStanding(state, made, false));
    const release = record.hold();
    await act(async () => recheckSource(state, { sourceId: 'a' }));
    expect(hook.result.current.standing).toBe('checking');
    await act(async () => release());
    expect(hook.result.current.standing).toBe('current');
  });
});

describe('something held that names what its source refuses to read', () => {
  it('is judged once, and does not ask the source again for the check that the refusal sets off', async () => {
    const state = createClientState();
    const record = heldRecord(state, { restricted: true });
    await record.readAgain();
    let reads = 0;
    const client = fakeClient({
      readRefs: async () => {
        reads += 1;
        // answers after a few, so that a loop ends and is counted
        if (reads > 5) return { ok: true, value: { nodes: [], edges: [], missing: { entities: [], edges: [] }, access: ACCESS } } as never;
        recheckSource(state, { sourceId: 'a' });
        return { ok: false, failure: { code: 'SOURCE_UNAVAILABLE' } } as never;
      },
    });
    const refs = { entities: [{ sourceId: 'a', entityType: 'kind-a', stableId: 'one' }], edges: [], aggregates: [], derived: [] };
    const held = hold(madeBy('a', under({}, TAGS)), 'words', { named: { refs, mask: false } });
    const hook = renderHook(() => useDisplay(state, held, { client }));
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)));
    expect([reads, hook.result.current.why, hook.result.current.content]).toEqual([1, 'unchecked', undefined]);
  });
});
