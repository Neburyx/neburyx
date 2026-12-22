import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvestigationResponse } from '@neburyx/contracts';
import type { ApiClient } from '../api/client.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { mappingNoticesOf } from '../draft/mapping-notice.js';
import { openById } from '../investigations/open-flow.js';
import { INVESTIGATION_A, INVESTIGATION_B, investigationOf, knowing, nodeOf, openedOf } from '../investigations/test-data.js';
import { createClientState } from '../state/client-state.js';
import { elementKey } from '../state/keys.js';

const CONTEXT = { principalId: 'principal-1', mask: false };
const nodeA = nodeOf('source-a', 'kind-a', 'A-1');
const nodeB = nodeOf('source-a', 'kind-a', 'A-2');
const A = investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1');
const B = investigationOf(INVESTIGATION_B, 'source-a', 'kind-a', 'A-2');

function rig(answer: (read: InvestigationResponse) => InvestigationResponse = (read) => read) {
  const writes: unknown[] = [];
  const reads: string[] = [];
  const known = [{ investigation: A, node: nodeA }, { investigation: B, node: nodeB }];
  const base = knowing(known, {
    saveDraft: async (id, version): ReturnType<ApiClient['saveDraft']> => {
      writes.push(id);
      return { ok: true, value: { version: version + 1, save: { state: 'unsaved', savedAt: null }, notes: null } };
    },
  });
  const client = {
    ...base.client,
    getInvestigation: async (...args: Parameters<typeof base.client.getInvestigation>) => {
      const read = await base.client.getInvestigation(...args);
      return read.ok ? { ok: true as const, value: answer(read.value) } : read;
    },
    getEntity: async (...args: Parameters<typeof base.client.getEntity>) => {
      reads.push(args[0].stableId);
      return base.client.getEntity(...args);
    },
  };
  return { client, writes, reads, state: createClientState() };
}

async function changeThenLeave(parts: ReturnType<typeof rig>, viewOnly: boolean): Promise<void> {
  const { client, state } = parts;
  expect((await openById(client, state, A.id, { ...CONTEXT, viewOnly })).kind).toBe('shown');
  const sync = draftSyncOf(state, client);
  state.hide([elementKey(nodeA.ref)]);
  await vi.advanceTimersByTimeAsync(60_000);
  await sync.settle();
  await openById(client, state, B.id, { ...CONTEXT, viewOnly });
  await vi.advanceTimersByTimeAsync(60_000);
}

describe('an owner who can no longer save', () => {
  beforeEach(() => vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }));
  afterEach(() => vi.useRealTimers());

  it('is shown the stored graph, and no draft is written by the timer, on settling or on leaving', async () => {
    const parts = rig();
    await changeThenLeave(parts, true);
    expect(parts.writes).toEqual([]);
  });

  it('holds a read-only record that offers no delete', async () => {
    const { client, state } = rig();
    await openById(client, state, A.id, { ...CONTEXT, viewOnly: true });
    expect(state.investigation.getState().record).toMatchObject({ readOnly: true, viewOnly: true, canDelete: false, status: 'open' });
    expect(state.loadedGraph().nodes.map((node) => node.ref.stableId)).toEqual(['A-1']);
  });

  it('is told of no mapping change and writes nothing for it', async () => {
    const parts = rig((read) => ({ ...read, mappingChange: { droppedFilters: [] } }));
    await openById(parts.client, parts.state, A.id, { ...CONTEXT, viewOnly: true });
    expect(mappingNoticesOf(parts.state).notice.getState()).toMatchObject({ canChange: false });
    mappingNoticesOf(parts.state).notice.getState()?.onShown?.();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(parts.writes).toEqual([]);
  });

  it.each(['removed', 'repointed'] as const)('reads nothing from a source that is %s, and offers no delete', async (sourceState) => {
    const parts = rig((read) => ({ ...read, investigation: { ...read.investigation, sourceState } }));
    await openById(parts.client, parts.state, A.id, { ...CONTEXT, viewOnly: true });
    expect(parts.reads).toEqual([]);
    expect(parts.state.investigation.getState().record).toMatchObject({ sourceState, canDelete: false, readOnly: true });
  });

  it('leaves a person who can save writing as before', async () => {
    const parts = rig();
    await changeThenLeave(parts, false);
    expect(parts.writes.length).toBeGreaterThan(0);
    expect(parts.state.investigation.getState().record).toMatchObject({ readOnly: false });
    expect(parts.state.investigation.getState().record?.canDelete).toBeUndefined();
  });
});
