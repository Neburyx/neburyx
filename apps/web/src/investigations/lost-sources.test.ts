import type { MeResponse } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ApiClient } from '../api/client.js';
import { bindAssistantPanel } from '../assistant/assistant-binder.js';
import { createAssistantSession } from '../assistant/assistant-session.js';
import { failure } from '../patterns/patterns-kit.js';
import type { ShellData } from '../shell/shell-data.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { elementKey } from '../state/keys.js';
import { createStore, readable } from '../state/store.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';
import { droppedOf } from './dropped.js';
import { bindLostSources } from './lost-sources.js';
import { openById } from './open-flow.js';
import { INVESTIGATION_A, INVESTIGATION_B, investigationOf, knowing, nodeOf } from './test-data.js';

const CONTEXT = { principalId: 'principal-1', mask: false, signedIn: true };
const A = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1'), node: nodeOf('source-a', 'kind-a', 'A-1') };
const B = { investigation: investigationOf(INVESTIGATION_B, 'source-b', 'kind-a', 'C-1'), node: nodeOf('source-b', 'kind-a', 'C-1') };

/** A session that holds A, set aside, and B on screen, with the person's record to be read by the test. */
async function holding(overrides: Partial<ApiClient> = {}) {
  const { client, calls } = knowing([A, B], overrides);
  const state = createClientState();
  await openById(client, state, INVESTIGATION_A, CONTEXT);
  await openById(client, state, INVESTIGATION_B, CONTEXT);
  const shell = createStore<ShellData>({ me: { phase: 'idle' } } as unknown as ShellData);
  let purged = 0;
  bindLostSources(state, client, readable(shell), () => (purged += 1));
  const record = (sourceIds: readonly string[], identityMode: MeResponse['identityMode'] = 'user_based'): void => {
    const me = { identityMode, sources: sourceIds.map((sourceId) => ({ sourceId })) } as unknown as MeResponse;
    shell.setState({ me: { phase: 'ready', data: me } } as unknown as ShellData);
  };
  record(['source-a', 'source-b']);
  return { client, state, calls, record, purges: () => purged };
}

const resultsOf = (state: ClientState): readonly string[] => [...state.server.getState().results.values()].map((result) => result.sourceId).sort();
const settled = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('a source the record of a signed-in person no longer names', () => {
  it('takes another person\'s investigation off the screen and names it to its page, asking no route for it; one whose grant is held stays', async () => {
    const asked: string[] = [];
    const { client: base } = knowing([A, B]);
    const { state, record } = await holding({ getInvestigation: (id, signal) => (asked.push(id), base.getInvestigation(id, signal)) });
    const held = state.investigation.getState().record;
    if (held === null) throw new Error('nothing is shown');
    state.describeInvestigation({ ...held, readOnly: true, viewOnly: true, oversight: true });
    asked.length = 0;
    record(['source-a', 'source-b']);
    await settled();
    expect([state.investigation.getState().concealed, droppedOf(state).getState()]).toEqual([undefined, undefined]);
    record(['source-a']);
    await settled();
    expect(state.investigation.getState().concealed).toBeDefined();
    expect(droppedOf(state).getState()?.id).toBe(INVESTIGATION_B);
    expect(asked).toEqual([]);
  });

  it('drops the investigations set aside and everything read of it, and leaves the other sources', async () => {
    const { state, record } = await holding();
    expect(resultsOf(state)).toEqual(['source-a', 'source-b']);
    const shown = state.investigation.getState();
    record(['source-b']);
    expect(state.holds(INVESTIGATION_A)).toBe(false);
    expect(resultsOf(state)).toEqual(['source-b']);
    expect(state.investigation.getState()).toBe(shown);
  });

  it('drops the investigation on screen once the server no longer finds it, and names it to its page', async () => {
    let gone = false;
    const { client: base } = knowing([A, B]);
    const { state, record } = await holding({ getInvestigation: (id, signal) => (gone ? Promise.resolve({ ok: false as const, failure: failure('NOT_FOUND') }) : base.getInvestigation(id, signal)) });
    gone = true;
    record(['source-a']);
    await settled();
    expect(state.investigation.getState().id).toBeNull();
    expect(state.loadedGraph().nodes).toEqual([]);
    expect(resultsOf(state)).toEqual(['source-a']);
    expect(droppedOf(state).getState()).toEqual({ id: INVESTIGATION_B, times: 1 });
  });

  it.each(['NETWORK_UNAVAILABLE', 'AUDIT_UNAVAILABLE', 'INTERNAL_ERROR'] as const)('takes the investigation on screen off it after %s, keeping it and the typed message for the next answer', async (code) => {
    const { client: base } = knowing([A, B]);
    let failing = false;
    const { state, record } = await holding({ getInvestigation: (id, signal) => (failing ? Promise.resolve({ ok: false as const, failure: failure(code) }) : base.getInvestigation(id, signal)) });
    const session = createAssistantSession(null);
    const unbind = bindAssistantPanel(state, createPanelRegistry(), session);
    session.store.setState({ ...session.store.getState(), input: 'not sent yet' });
    failing = true;
    record(['source-a']);
    await settled();
    expect(state.investigation.getState()).toMatchObject({ id: null, concealed: INVESTIGATION_B });
    expect(state.loadedGraph().nodes).toEqual([]);
    expect(state.holds(INVESTIGATION_B)).toBe(true);
    expect(droppedOf(state).getState()).toEqual({ id: INVESTIGATION_B, times: 1 });
    expect(session.store.getState()).toMatchObject({ input: 'not sent yet', investigationId: INVESTIGATION_B });
    failing = false;
    expect(await openById(base, state, INVESTIGATION_B, CONTEXT)).toMatchObject({ kind: 'shown' });
    expect(session.store.getState()).toMatchObject({ input: 'not sent yet', investigationId: INVESTIGATION_B });
    unbind();
  });

  it('leaves an open tab as it was where the server still answers the investigation', async () => {
    const { state, record } = await holding();
    const [node] = state.loadedGraph().nodes;
    if (node === undefined) throw new Error('nothing loaded');
    record(['source-a']);
    await settled();
    expect(state.investigation.getState().id).toBe(INVESTIGATION_B);
    expect(state.loadedGraph().nodes.map((each) => elementKey(each.ref))).toEqual([elementKey(node.ref)]);
    expect(droppedOf(state).getState()).toBeUndefined();
  });

  it('has the reads held elsewhere dropped once it is gone from a record that named it, and not for a record that changed otherwise', async () => {
    const { record, purges } = await holding();
    record(['source-a', 'source-b']);
    record(['source-a', 'source-b', 'source-c']);
    expect(purges()).toBe(0);
    record(['source-b']);
    expect(purges()).toBe(1);
  });

  it('takes no result for it afterwards', async () => {
    const { state, record } = await holding();
    const key = state.investigation.getState().resultKeys[0];
    record(['source-b']);
    if (key === undefined) throw new Error('nothing read');
    expect(() => state.putResult({ ...key, sourceId: 'source-a' }, { sourceId: 'source-a', nodes: [], edges: [] })).toThrow();
    expect(resultsOf(state)).toEqual(['source-b']);
  });

  it('drops nothing of a source no record has named', async () => {
    const { state, record } = await holding();
    record(['source-a', 'source-b', 'source-c']);
    record(['source-a', 'source-b']);
    expect(state.holds(INVESTIGATION_A)).toBe(true);
    expect(resultsOf(state)).toEqual(['source-a', 'source-b']);
  });

  it('drops nothing in Community, and nothing when the record cannot be read', async () => {
    const { state, record } = await holding();
    record([], 'none');
    expect(state.holds(INVESTIGATION_A)).toBe(true);
    expect(resultsOf(state)).toEqual(['source-a', 'source-b']);
  });
});
