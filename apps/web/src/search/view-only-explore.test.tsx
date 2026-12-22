import { screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { draftSyncOf } from '../draft/draft-sync.js';
import { openEntity } from '../investigations/open-flow.js';
import { knowing, nodeOf } from '../investigations/test-data.js';
import { addResultToGraph } from '../patterns/add-to-graph.js';
import { addPath } from '../paths/choose-path.js';
import { createClientState } from '../state/client-state.js';
import { StateError } from '../state/errors.js';
import { workspaceOf } from '../state/investigation-state.js';
import { elementKey } from '../state/keys.js';
import { me, renderApp, source } from '../test-utils.js';
import { registerBuiltInSlots } from '../workspace/built-in-slots.js';
import { createSlotRegistry } from '../workspace/slots.js';

const CONTEXT = { principalId: 'principal-1', mask: false, viewOnly: true };
const FIRST = nodeOf('source-a', 'kind-a', 'A-1');
const SECOND = nodeOf('source-a', 'kind-a', 'A-2');
const THIRD = nodeOf('source-a', 'kind-a', 'A-3');
const ask = (stableId: string) => ({ sourceId: 'source-a', entity: { sourceId: 'source-a', entityType: 'kind-a', stableId } });

function rig() {
  const writes: unknown[] = [];
  const { client } = knowing([], {
    lookupEntity: async (request) => ({ ok: true, value: nodeOf('source-a', 'kind-a', 'ref' in request ? request.ref.stableId : request.value.value) }),
    saveDraft: async (...args) => {
      writes.push(args);
      return { ok: false, failure: { code: 'UNEXPECTED_FAILURE' } };
    },
  });
  return { client, writes };
}

const held = (state: ReturnType<typeof createClientState>) => state.loadedGraph().nodes.map((node) => node.ref.stableId);

describe('exploring a workspace that belongs to no investigation', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it('holds what a pattern and a path add, and writes no draft while it is changed or left', async () => {
    const { client, writes } = rig();
    const state = createClientState();
    expect(await openEntity(client, state, ask('A-1'), CONTEXT)).toEqual({ kind: 'shown', id: null, activation: 'fresh' });
    const sync = draftSyncOf(state, client);
    expect(addResultToGraph(state, { nodes: [SECOND], edges: [] }, { sourceId: 'source-a', principalId: 'principal-1', mask: false })).toMatchObject({ entities: 1 });
    addPath(state, { nodes: [FIRST, THIRD], edges: [] }, { sourceId: 'source-a', principalId: 'principal-1', mask: false, clearOfX: 0 });
    state.hide([elementKey(SECOND.ref)]);
    state.presentation.pin([elementKey(FIRST.ref)]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(await sync.settle()).toBe(true);
    expect(held(state)).toEqual(['A-1', 'A-2', 'A-3']);
    expect(state.investigation.getState().id).toBeNull();
    expect(writes).toEqual([]);
  });

  it('takes nothing of another source', async () => {
    const { client } = rig();
    const state = createClientState();
    await openEntity(client, state, ask('A-1'), CONTEXT);
    expect(() => addResultToGraph(state, { nodes: [nodeOf('source-b', 'kind-a', 'C-1')], edges: [] }, { sourceId: 'source-b', principalId: 'principal-1', mask: false })).toThrow(StateError);
    expect(held(state)).toEqual(['A-1']);
  });

  it('is another workspace after the next entity is opened in its place', async () => {
    const { client } = rig();
    const state = createClientState();
    await openEntity(client, state, ask('A-1'), CONTEXT);
    const first = workspaceOf(state.investigation.getState());
    await openEntity(client, state, ask('A-2'), CONTEXT);
    expect(workspaceOf(state.investigation.getState())).not.toBe(first);
    expect(held(state)).toEqual(['A-2']);
  });
});

describe('the bare workspace of a person who can save nothing', () => {
  const at = async (capabilities: ('explore' | 'save' | 'export')[]) => {
    const { client } = knowing([], { getMe: async () => ({ ok: true, value: me({ capabilities }) }), getSources: async () => ({ ok: true, value: { items: [source('source-a')], nextCursor: null } }) });
    const state = createClientState();
    state.bindSource('source-a');
    const slots = createSlotRegistry();
    registerBuiltInSlots(slots);
    renderApp('/explore', client, state, slots);
    await screen.findByRole('heading', { level: 1, name: 'No investigation open' });
  };

  it('says that nothing is saved', async () => {
    await at(['explore']);
    expect(await screen.findByText('Your changes are not saved.')).toBeDefined();
  });

  it('shows Save and Views switched off, and the pill', async () => {
    await at(['explore']);
    expect(await screen.findByText('Not saved · Viewer')).toBeDefined();
    expect(await screen.findByText('Your changes are not saved.')).toBeDefined();
    expect(screen.getByRole('button', { name: 'Save' })).toHaveProperty('disabled', true);
    expect(screen.getByRole('button', { name: /^Views/ })).toHaveProperty('disabled', true);
  });

  it('says nothing of the kind to a person who can save', async () => {
    await at(['explore', 'save', 'export']);
    expect(screen.queryByText('Your changes are not saved.')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Save' })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Views/ })).toBeNull();
  });
});
