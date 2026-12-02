import { describe, expect, it } from 'vitest';
import type { Investigation, InvestigationSourceState } from '@neburyx/contracts';
import { fakeClient } from '../api/fake-client.js';
import { ID, investigationOf, shownState } from './harness.js';
import { begin, noteRefusal, observe, refreshRecord } from './refresh-record.js';

const seen = (version: number, sourceState: InvestigationSourceState, status: 'open' | 'closed' = 'open', title = 'Suspicious linked accounts'): Investigation => ({ ...investigationOf(status, version, title), sourceState });
const answerOf = (investigation: Investigation) => ({ ok: true as const, value: { investigation, draft: { version: 1, layout: { schemaVersion: 1 as const, layout: 'force', nodes: [], edges: [], groups: [] }, queryContext: { schemaVersion: 1 as const, loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } }, notes: null, basedOnViewId: null }, save: { state: 'unsaved' as const, savedAt: null }, unmapped: { nodes: [], edges: [] } } });

/** Reads of the record that answer when the test says, each with what it will say. */
function heldReads() {
  const waiting: ((investigation: Investigation) => void)[] = [];
  const client = fakeClient({ getInvestigation: () => new Promise((resolve) => void waiting.push((investigation) => resolve(answerOf(investigation)))) });
  return { client, answer: (at: number, investigation: Investigation): void => waiting[at]?.(investigation) };
}

const record = (state: ReturnType<typeof shownState>) => state.investigation.getState().record;

describe('the record on screen, observed by several requests', () => {
  it('takes the source state of the request sent later when two reads answer in reverse order', async () => {
    const state = shownState('open', 3);
    const { client, answer } = heldReads();
    const older = refreshRecord(client, state, ID);
    const newer = refreshRecord(client, state, ID);
    answer(1, seen(3, 'available'));
    expect(await newer).toBe('applied');
    answer(0, seen(3, 'repointed'));
    expect(await older).toBe('overtaken');
    expect(record(state)).toMatchObject({ sourceState: 'available', readOnly: false });
  });

  it('takes both in order, the later one last', async () => {
    const state = shownState('open', 3);
    const { client, answer } = heldReads();
    const older = refreshRecord(client, state, ID);
    const newer = refreshRecord(client, state, ID);
    answer(0, seen(3, 'repointed'));
    expect(await older).toBe('applied');
    answer(1, seen(3, 'available'));
    expect(await newer).toBe('applied');
    expect(record(state)).toMatchObject({ sourceState: 'available' });
  });

  it('takes a newer version from a read that began earlier than the one that applied an older version', async () => {
    const state = shownState('open', 1);
    const { client, answer } = heldReads();
    const first = refreshRecord(client, state, ID);
    const second = refreshRecord(client, state, ID);
    answer(0, seen(2, 'available', 'open', 'two'));
    expect(await first).toBe('applied');
    answer(1, seen(3, 'available', 'open', 'three'));
    expect(await second).toBe('applied');
    expect(record(state)).toMatchObject({ title: 'three', version: 3 });
  });

  it('keeps a newer version when a reply of an older one comes late, and the other way round', () => {
    const state = shownState('open', 1);
    const mutation = begin(state);
    const read = begin(state);
    expect(observe(state, read, ID, seen(3, 'available', 'open', 'read'))).toBe('applied');
    expect(observe(state, mutation, ID, seen(2, 'available', 'closed', 'closed reply'))).toBe('overtaken');
    expect(record(state)).toMatchObject({ title: 'read', version: 3, status: 'open' });
    const later = begin(state);
    const earlier = begin(state);
    expect(observe(state, earlier, ID, seen(4, 'available', 'closed', 'closed'))).toBe('applied');
    expect(observe(state, later, ID, seen(3, 'available', 'open', 'older'))).toBe('overtaken');
    expect(record(state)).toMatchObject({ version: 4, status: 'closed', readOnly: true });
  });

  it('keeps the fresher source state when a reply at the same version carries an older one', () => {
    const state = shownState('open', 3);
    const mutation = begin(state);
    const read = begin(state);
    expect(observe(state, read, ID, seen(3, 'repointed'))).toBe('applied');
    expect(observe(state, mutation, ID, seen(3, 'available'))).toBe('overtaken');
    expect(record(state)).toMatchObject({ sourceState: 'repointed', readOnly: true });
  });

  it('does not let a read that began before a refusal undo it', async () => {
    const state = shownState('open', 3);
    const { client, answer } = heldReads();
    const early = refreshRecord(client, state, ID);
    noteRefusal(state, { source: true });
    state.describeInvestigation({ ...(record(state) ?? (() => { throw new Error('no record'); })()), readOnly: true, writeRefused: true, sourceState: 'repointed' });
    answer(0, seen(3, 'available'));
    await early;
    expect(record(state)).toMatchObject({ sourceState: 'repointed', readOnly: true, writeRefused: true });
  });

  it('does not let a read that began before the refusal of a closed investigation put it back to open', () => {
    const state = shownState('open', 3);
    const early = begin(state);
    noteRefusal(state, { fields: true });
    const held = record(state);
    if (held === null) throw new Error('no record');
    state.describeInvestigation({ ...held, status: 'closed', readOnly: true });
    expect(observe(state, early, ID, seen(3, 'available'))).toBe('applied');
    expect(record(state)).toMatchObject({ status: 'closed', readOnly: true });
  });

  it('keeps a refused write told, and the investigation read-only, when an earlier read at the same version says the source is available and the refusal named no source state', () => {
    const state = shownState('open', 3);
    const early = begin(state);
    noteRefusal(state, { source: true });
    const held = record(state);
    if (held === null) throw new Error('no record');
    state.describeInvestigation({ ...held, readOnly: true, writeRefused: true });
    observe(state, early, ID, seen(3, 'available'));
    expect(record(state)).toMatchObject({ readOnly: true, writeRefused: true });
    observe(state, begin(state), ID, seen(3, 'available'));
    expect(record(state)).toMatchObject({ readOnly: false });
    expect(record(state)?.writeRefused).toBeUndefined();
  });

  it('takes nothing from a request sent for another opening of the investigation', () => {
    const state = shownState('open', 3);
    const ticket = begin(state);
    state.forget(ID);
    const fresh = shownState('open', 3);
    state.show({ id: ID, sourceId: 'demo', record: { ...(record(fresh) ?? (() => { throw new Error('no record'); })()), readOnly: true, sourceState: 'removed' }, resultKeys: [], nodeRefs: [], edgeRefs: [] }, []);
    expect(observe(state, ticket, ID, seen(3, 'available'))).toBe('superseded');
    expect(record(state)).toMatchObject({ readOnly: true, sourceState: 'removed' });
  });

  it('tells a read that could not be made from one that was overtaken', async () => {
    const state = shownState('open', 3);
    const unreachable = fakeClient({ getInvestigation: async () => ({ ok: false as const, failure: { code: 'NETWORK_UNAVAILABLE' as const } }) });
    expect(await refreshRecord(unreachable, state, ID)).toBe('failed');
  });
});
