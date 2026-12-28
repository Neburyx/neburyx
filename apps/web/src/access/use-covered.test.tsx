import { renderHook } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { createClientState, type ClientState } from '../state/client-state.js';
import { ACCESS, heldRecord, TAGS } from './held-kit.js';
import { openedKey } from '../investigations/open-flow.js';
import { nodeOf } from '../investigations/test-data.js';
import { nodeTitleOf, useCovered, useShownTitle } from './use-covered.js';

const OTHER_ACCESS = 'y'.repeat(43);

function shown(state: ClientState, access: string | undefined): void {
  const record = { title: 'Investigation', caseRef: null, status: 'open', readOnly: false, sourceState: 'available', version: 1, save: { kind: 'unsaved' } } as const;
  state.show({ ...(access === undefined ? {} : { access }), id: '0198c0de-0000-7000-8000-000000000001', sourceId: 'a', record, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
}

async function covered({ identityMode = 'user_based' as 'none' | 'user_based', accessed = true, readUnder = ACCESS as string | null, sourceId = 'a' } = {}) {
  const state = createClientState();
  const record = heldRecord(state, { identityMode, accessed, sourceId });
  shown(state, readUnder ?? undefined);
  await record.readAgain();
  const hook = renderHook(() => useCovered(state));
  return { state, record, hook, now: () => hook.result.current };
}

describe('whether what the shown source drew is covered', () => {
  it('is not while the record names the access the investigation was answered under', async () => {
    expect((await covered()).now()).toBe(false);
  });

  it('is where the record lists the source with no tag, and no longer once it gives one again', async () => {
    const h = await covered({ accessed: false, readUnder: null });
    expect(h.now()).toBe(false);
    await h.record.change(undefined);
    expect(h.now()).toBe(true);
    await h.record.change(TAGS);
    expect(h.now()).toBe(false);
  });

  it('is where the record names another access than the investigation was answered under, and no longer once it names that one again', async () => {
    const named = await covered();
    named.record.moveAccess(OTHER_ACCESS);
    await named.record.readAgain();
    expect(named.now()).toBe(true);
    named.record.moveAccess(ACCESS);
    await named.record.readAgain();
    expect(named.now()).toBe(false);
  });

  it('is while the record cannot be read', async () => {
    const h = await covered();
    h.record.fail();
    await h.record.readAgain();
    expect(h.now()).toBe(true);
    h.record.restore();
    await h.record.readAgain();
    expect(h.now()).toBe(false);
  });

  it('gives the title of the investigation only while it is not covered', async () => {
    const h = await covered();
    const title = renderHook(() => useShownTitle(h.state));
    expect(title.result.current).toBe('Investigation');
    await h.record.change(undefined);
    h.record.moveAccess(OTHER_ACCESS);
    await h.record.readAgain();
    expect(title.result.current).toBeUndefined();
  });

  it('calls a drawn element by no name while it is covered', async () => {
    const state = createClientState();
    const record = heldRecord(state, { accessed: true });
    const node = nodeOf('a', 'kind-a', 'A-1');
    const held = { title: 'Investigation', caseRef: null, status: 'open', readOnly: false, sourceState: 'available', version: 1, save: { kind: 'unsaved' } } as const;
    const key = openedKey('a', 'principal-1', 'seed', state.maskFor('a'), ACCESS);
    state.show({ access: ACCESS, id: '0198c0de-0000-7000-8000-000000000001', sourceId: 'a', record: held, resultKeys: [key], nodeRefs: [node.ref], edgeRefs: [] }, [{ key, result: { sourceId: 'a', nodes: [node], edges: [] } }]);
    await record.readAgain();
    expect(nodeTitleOf(state, node.ref)).toBe('kind-a A-1');
    record.moveAccess(OTHER_ACCESS);
    await record.readAgain();
    expect(nodeTitleOf(state, node.ref)).toBeUndefined();
  });

  it('is not where nobody signs in, whatever the record lists', async () => {
    const h = await covered({ identityMode: 'none', accessed: false });
    expect(h.now()).toBe(false);
    h.record.fail();
    await h.record.readAgain();
    expect(h.now()).toBe(false);
  });

  it('is not for a source the record does not list', async () => {
    expect((await covered({ sourceId: 'b' })).now()).toBe(false);
  });

  it('is not where no source is shown', async () => {
    const state = createClientState();
    const record = heldRecord(state, {});
    await record.readAgain();
    expect(renderHook(() => useCovered(state)).result.current).toBe(false);
  });

  it('is not judged against another access where the answer named none', async () => {
    expect((await covered({ readUnder: null })).now()).toBe(false);
  });
});
