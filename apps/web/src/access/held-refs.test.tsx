import { MAX_READ_REFS } from '@neburyx/contracts';
import { act, renderHook, screen, waitFor } from '@testing-library/react';
import type { ReactNode } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { ApiClientProvider } from '../api/client-context.js';
import { AssistantSessionProvider, createAssistantSession } from '../assistant/assistant-session.js';
import { useRefReads } from '../assistant/stored-reads.js';
import { showMoreText } from '../leads/copy.js';
import { readCited, readLeads, type LeadsTarget } from '../leads/leads-read.js';
import { renderLeads, settle, stateWith } from '../leads/leads-view-kit.js';
import { leadOf, resultOf, RUN_ID, SOURCE } from '../leads/leads-test-kit.js';
import { elementKey } from '../state/keys.js';
import { createClientState } from '../state/client-state.js';
import { ClientStateProvider } from '../state/context.js';
import { node } from '../state/test-data.js';
import { droppedOf } from './gate.js';
import { ACCESS, heldRecord, OTHER_ALLOWANCE, TAGS, under } from './held-kit.js';

const REQUEST: LeadsTarget = { investigationId: 'inv-1', runId: RUN_ID, sourceId: 'a', mask: false };
const MOVED = 'y'.repeat(43);
const CITED = elementKey(node('a', 'e-1').ref);
/** A press on a result made under the tags the record gives. */
const PRESS: LeadsTarget = { ...REQUEST, made: { sourceId: 'a', under: TAGS } };

async function harness({ tags = TAGS as typeof TAGS | null, readUnder = ACCESS } = {}) {
  const state = createClientState();
  state.bindSource('a');
  // the record of a restricted person carries the access tag its reads are compared with
  const record = heldRecord(state, { restricted: true });
  await record.readAgain();
  const readRefs = vi.fn<ApiClient['readRefs']>(async (request) => ({ ok: true, value: { nodes: request.entities.map((ref) => node('a', ref.stableId)), edges: [], missing: { entities: [], edges: [] }, access: readUnder } }));
  const client = fakeClient({ readRefs, getAgentRunResult: async () => ({ ok: true, value: under(resultOf([leadOf(1, [CITED])]), tags ?? undefined) }) });
  return { state, record, readRefs, client };
}

describe('what a result cites, read by reference', () => {
  it('is not read at all for a result made under another allowance than the record gives', async () => {
    const h = await harness({ tags: OTHER_ALLOWANCE });
    const answer = await act(() => readLeads(h.state, h.client, REQUEST));
    expect(h.readRefs).not.toHaveBeenCalled();
    expect(answer.kind === 'ready' ? droppedOf(answer.held) : answer.kind).toBe('changed');
  });

  it('is not read for a result that names no access of a source the record tags', async () => {
    const h = await harness({ tags: null });
    const answer = await act(() => readLeads(h.state, h.client, REQUEST));
    expect(h.readRefs).not.toHaveBeenCalled();
    expect(answer.kind === 'ready' ? droppedOf(answer.held) : answer.kind).toBe('unresolved');
  });

  it('is not read while the record cannot be read', async () => {
    const h = await harness();
    h.record.fail();
    expect(await act(() => readLeads(h.state, h.client, REQUEST))).toEqual({ kind: 'could-not-read' });
    expect(h.readRefs).not.toHaveBeenCalled();
  });

  it('takes nothing of a read made under another access than the record, read once more, gives', async () => {
    const h = await harness({ readUnder: MOVED });
    const before = h.record.reads();
    expect(await act(() => readCited(h.state, h.client, PRESS, [CITED]))).toBeUndefined();
    expect(h.record.reads()).toBeGreaterThan(before);
  });

  it('takes the read where the record, read once more, gives its access', async () => {
    const h = await harness({ readUnder: MOVED });
    h.record.moveAccess(MOVED);
    const read = await act(() => readCited(h.state, h.client, PRESS, [CITED]));
    expect(read?.nodes.map((each) => each.ref.stableId)).toEqual(['e-1']);
  });
});

describe('what a result cites, added in several reads', () => {
  const MANY = Array.from({ length: MAX_READ_REFS + 1 }, (_, index) => elementKey(node('a', `e-${index}`).ref));

  it('takes nothing and asks nothing more once a later read is under another access than the first', async () => {
    const h = await harness();
    let calls = 0;
    h.readRefs.mockImplementation(async (request) => {
      calls += 1;
      if (calls === 2) h.record.moveAccess(MOVED);
      return { ok: true, value: { nodes: request.entities.map((ref) => node('a', ref.stableId)), edges: [], missing: { entities: [], edges: [] }, access: calls === 1 ? ACCESS : MOVED } };
    });
    expect(await act(() => readCited(h.state, h.client, PRESS, MANY))).toBeUndefined();
    expect(h.readRefs).toHaveBeenCalledTimes(2);
  });

  it('takes nothing where the record cannot be read once the reads are done', async () => {
    const h = await harness();
    h.readRefs.mockImplementation(async (request) => {
      h.record.fail();
      return { ok: true, value: { nodes: request.entities.map((ref) => node('a', ref.stableId)), edges: [], missing: { entities: [], edges: [] }, access: ACCESS } };
    });
    expect(await act(() => readCited(h.state, h.client, PRESS, [CITED]))).toBeUndefined();
  });

  it('asks nothing for a result made under another allowance than the record gives now', async () => {
    const h = await harness();
    await h.record.change(OTHER_ALLOWANCE);
    expect(await act(() => readCited(h.state, h.client, PRESS, [CITED]))).toBeUndefined();
    expect(h.readRefs).not.toHaveBeenCalled();
  });
});

describe('the leads of a run, for a person for whom a type is restricted', () => {
  async function shown(restricted: boolean) {
    const state = stateWith();
    const record = heldRecord(state, { sourceId: SOURCE, restricted });
    await record.readAgain();
    const leads = [1, 2, 3, 4].map((rank) => leadOf(rank, [elementKey(node(SOURCE, `e-${rank}`).ref)]));
    const readRefs = vi.fn<ApiClient['readRefs']>(async (request) => ({ ok: true, value: { nodes: request.entities.map((ref) => node(SOURCE, ref.stableId)), edges: [], missing: { entities: [], edges: [] }, ...(restricted ? { access: ACCESS } : {}) } }));
    await renderLeads(under(resultOf(leads), TAGS), { state, readRefs });
    await settle();
  }

  it('lists every lead and says no figure of them', async () => {
    await shown(true);
    expect(screen.getAllByRole('article')).toHaveLength(4);
    expect(screen.queryByRole('button', { name: /more lead|fewer leads/i })).toBeNull();
    expect(document.querySelector('.lead-counts')).toBeNull();
  });

  it('keeps the figures and the fold where no type is restricted', async () => {
    await shown(false);
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(screen.getByRole('button', { name: showMoreText(1) })).toBeTruthy();
    expect(document.querySelectorAll('.lead-counts')).toHaveLength(3);
  });
});

describe('what the stored answers of the chat cite', () => {
  it('is read again once the source is read under another access, and nothing of the earlier read stays', async () => {
    const state = createClientState();
    state.bindSource('a');
    state.show({ id: 'inv-1', sourceId: 'a', record: { title: 'T', caseRef: null, status: 'open', readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    const record = heldRecord(state, { restricted: true });
    await record.readAgain();
    let serving = ACCESS;
    let answers = true;
    const readRefs = vi.fn<ApiClient['readRefs']>(async (request) => (answers ? { ok: true, value: { nodes: request.entities.map((ref) => node('a', ref.stableId)), edges: [], missing: { entities: [], edges: [] }, access: serving } } : new Promise(() => undefined)));
    const session = createAssistantSession(null);
    session.store.setState({ ...session.store.getState(), made: { sourceId: 'a', under: TAGS } });
    const wrapper = ({ children }: { readonly children: ReactNode }) => (
      <ApiClientProvider client={fakeClient({ readRefs })}>
        <ClientStateProvider state={state}>
          <AssistantSessionProvider value={session}>{record.within(children)}</AssistantSessionProvider>
        </ClientStateProvider>
      </ApiClientProvider>
    );
    const refs = [node('a', 'e-1').ref];
    const { result } = renderHook(() => useRefReads(refs), { wrapper });
    await waitFor(() => expect(result.current.nodes.size).toBe(1));
    serving = MOVED;
    answers = false;
    record.moveAccess(MOVED);
    await record.readAgain();
    expect(result.current.nodes.size).toBe(0);
    expect(readRefs).toHaveBeenCalledTimes(2);
  });
});
