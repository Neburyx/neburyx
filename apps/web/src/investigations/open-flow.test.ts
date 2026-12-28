import { describe, expect, it, vi } from 'vitest';
import type { MeResponse } from '@neburyx/contracts';
import type { ApiClient, ApiResult } from '../api/client.js';
import { bindHeldAccess } from '../access/held-access.js';
import { heldAccessOf } from '../access/held-record.js';
import { fakeClient } from '../api/fake-client.js';
import { createShellData } from '../shell/shell-data.js';
import { accessNoticesOf } from '../draft/access-notice.js';
import { draftSyncOf } from '../draft/draft-sync.js';
import { createClientState } from '../state/client-state.js';
import { StateError } from '../state/errors.js';
import { elementKey } from '../state/keys.js';
import { edge } from '../state/test-data.js';
import { INVESTIGATION_A, INVESTIGATION_B, investigationOf, knowing, nodeOf, openedOf, type KnownInvestigation } from './test-data.js';
import { openById, openEntity, openedKey, openOversight } from './open-flow.js';
import { me } from '../test-utils.js';
import { savedListPresenceOf } from './saved-list-presence.js';
import { bindAssistantPanel } from '../assistant/assistant-binder.js';
import { createAssistantSession } from '../assistant/assistant-session.js';
import { createPanelRegistry } from '../workspace/panel-registry.js';

const CONTEXT = { principalId: 'principal-1', mask: false };
const MASKED = { principalId: 'principal-1', mask: true };
const A = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1', { caseRef: 'CASE-1' }), node: nodeOf('source-a', 'kind-a', 'A-1') };
const B = { investigation: investigationOf(INVESTIGATION_B, 'source-b', 'kind-a', 'C-1'), node: nodeOf('source-b', 'kind-a', 'C-1') };

/** A client that answers as a signed-in deployment does: every read under the access `now` says, the record naming both sources under it. */
function tagged(client: ApiClient, now: () => { readonly access: string; readonly reusable: boolean }): ApiClient {
  return {
    ...client,
    getInvestigation: async (id, signal) => {
      const read = await client.getInvestigation(id, signal);
      return read.ok ? { ok: true, value: { ...read.value, ...now() } } : read;
    },
    getEntity: async (ref, options, signal) => ({ ...(await client.getEntity(ref, options, signal)), access: now().access }),
    readRefs: async (request, signal) => {
      const read = await client.readRefs(request, signal);
      return read.ok ? { ok: true, value: { ...read.value, access: now().access } } : read;
    },
  };
}

/** The read of a restore, for a source that holds what the one known investigation is about. */
const readingBack: ApiClient['readRefs'] = async (request) => ({ ok: true, value: { nodes: request.entities.length === 0 ? [] : [A.node], edges: [], missing: { entities: [], edges: [] } } as never });

describe('opening an investigation by its identifier', () => {
  it('reads the investigation and its first entity, then shows both with the record in the header and the entity as the whole graph', async () => {
    const { client, calls } = knowing([A]);
    const state = createClientState();
    expect(await openById(client, state, INVESTIGATION_A, CONTEXT)).toEqual({ kind: 'shown', id: INVESTIGATION_A, activation: 'fresh' });
    expect(calls).toEqual({ getInvestigation: [INVESTIGATION_A], getEntity: [1], openInvestigation: [], listInvestigations: [] });
    expect(state.investigation.getState()).toMatchObject({ id: INVESTIGATION_A, sourceId: 'source-a', record: { title: 'kind-a A-1', caseRef: 'CASE-1', status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' } } });
    expect(state.loadedGraph().nodes.map((node) => node.ref.stableId)).toEqual(['A-1']);
  });

  it('makes no read for an investigation the session holds, whether it is the one shown or one set aside', async () => {
    const { client, calls } = knowing([A, B]);
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, CONTEXT);
    await openById(client, state, INVESTIGATION_B, CONTEXT);
    const reads = JSON.stringify(calls);
    expect(await openById(client, state, INVESTIGATION_A, CONTEXT)).toMatchObject({ kind: 'shown', activation: 'resumed' });
    expect(await openById(client, state, INVESTIGATION_A, CONTEXT)).toMatchObject({ kind: 'shown', activation: 'current' });
    expect(JSON.stringify(calls)).toBe(reads);
  });

  it('keeps what an investigation has hidden when it is set aside and resumed, and shows nothing hidden in the one opened in its place', async () => {
    const { client } = knowing([A, B]);
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, CONTEXT);
    const [shown] = state.loadedGraph().nodes;
    if (shown === undefined) throw new Error('nothing loaded');
    state.hide([elementKey(shown.ref)]);
    await openById(client, state, INVESTIGATION_B, CONTEXT);
    expect(state.presentation.view.getState().hidden.size).toBe(0);
    expect(await openById(client, state, INVESTIGATION_A, CONTEXT)).toMatchObject({ kind: 'shown', activation: 'resumed' });
    expect([...state.presentation.view.getState().hidden]).toEqual([elementKey(shown.ref)]);
    expect(state.visibleGraph().nodes).toEqual([]);
  });

  it.each(['removed', 'repointed'] as const)('reads no entity and shows the saved layout as placeholders, read-only, when the source is %s', async (sourceState) => {
    const { client, calls } = knowing([{ ...A, investigation: { ...A.investigation, sourceState } }]);
    const state = createClientState();
    const outcome = await openById(client, state, INVESTIGATION_A, CONTEXT);
    expect(outcome).toEqual({ kind: 'shown', id: INVESTIGATION_A, activation: 'fresh' });
    expect(calls).toEqual({ getInvestigation: [INVESTIGATION_A], getEntity: [], openInvestigation: [], listInvestigations: [] });
    expect(state.investigation.getState()).toMatchObject({ id: INVESTIGATION_A, record: { status: 'open', readOnly: true, sourceState } });
    const [placeholder] = state.loadedGraph().nodes;
    expect(state.loadedGraph().nodes).toHaveLength(1);
    expect(placeholder).toMatchObject({ display: { title: 'Unmapped item' }, qualityFlags: ['no-longer-mapped', 'saved-layout-not-read'] });
    expect(JSON.stringify(placeholder?.display)).not.toContain('A-1');
  });


  it('answers NOT_FOUND for an investigation the API does not know, and changes nothing that is on screen', async () => {
    const { client } = knowing([A]);
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, CONTEXT);
    const before = state.investigation.getState();
    expect(await openById(client, state, INVESTIGATION_B, CONTEXT)).toMatchObject({ kind: 'failed', failure: { code: 'NOT_FOUND' } });
    expect(state.investigation.getState()).toBe(before);
  });

  it('keeps what is on screen when the investigation is read but its entity is not, and again when the API is down', async () => {
    const { client } = knowing([A, { investigation: B.investigation, node: nodeOf('source-b', 'kind-a', 'C-missing') }]);
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, CONTEXT);
    const before = state.investigation.getState();
    expect(await openById(client, state, INVESTIGATION_B, CONTEXT)).toMatchObject({ kind: 'failed', failure: { code: 'NOT_FOUND' } });
    expect(state.investigation.getState()).toBe(before);
    const down = knowing([], { getInvestigation: async () => ({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } }) });
    expect(await openById(down.client, state, INVESTIGATION_B, CONTEXT)).toMatchObject({ kind: 'failed', failure: { code: 'NETWORK_UNAVAILABLE' } });
    expect(state.investigation.getState()).toBe(before);
  });

  it('refuses an entity of another source than the investigation’s', async () => {
    const { client } = knowing([A], { getEntity: async () => ({ ok: true, value: nodeOf('source-b', 'kind-a', 'A-1') }) });
    const state = createClientState();
    expect(await openById(client, state, INVESTIGATION_A, CONTEXT)).toMatchObject({ kind: 'failed', failure: { code: 'SCHEMA_MISMATCH' } });
    expect(state.investigation.getState().id).toBeNull();
  });

  it('shows nothing when the page was left before the answer came', async () => {
    const { client } = knowing([A]);
    const state = createClientState();
    const controller = new AbortController();
    const pending = openById(client, state, INVESTIGATION_A, CONTEXT, controller.signal);
    controller.abort();
    expect(await pending).toMatchObject({ kind: 'failed', failure: { code: 'ABORTED' } });
    expect(state.investigation.getState().id).toBeNull();
  });
});

describe('opening again an investigation the session holds, for a signed-in person', () => {
  const SIGNED = { ...CONTEXT, signedIn: true };

  /** A session that holds A, set aside behind B or still the one shown, with one of A’s entities hidden. */
  async function holding(shown: 'A' | 'B', answer?: () => Promise<Awaited<ReturnType<ApiClient['getInvestigation']>>>) {
    const { client: base, calls } = knowing([A, B]);
    let gone = false;
    const answering = tagged(base, () => ({ access: 'first', reusable: true }));
    const client: ApiClient = { ...answering, getInvestigation: (id, signal) => (gone && id === INVESTIGATION_A && answer !== undefined ? answer() : answering.getInvestigation(id, signal)) };
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, SIGNED);
    const [node] = state.loadedGraph().nodes;
    if (node === undefined) throw new Error('nothing loaded');
    state.hide([elementKey(node.ref)]);
    if (shown === 'B') await openById(client, state, INVESTIGATION_B, SIGNED);
    gone = true;
    return { client, state, calls, key: elementKey(node.ref) };
  }

  it.each(['A', 'B'] as const)('asks the server first, draws nothing of it until the answer and shows it as it was left (on screen: %s)', async (shown) => {
    let release: () => void = () => undefined;
    const waiting = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { client, state, calls, key } = await holding(shown);
    const gated: ApiClient = { ...client, getInvestigation: async (id, signal) => (await waiting, client.getInvestigation(id, signal)) };
    const reads = calls.getEntity.length;
    const opening = openById(gated, state, INVESTIGATION_A, SIGNED);
    await Promise.resolve();
    expect(state.investigation.getState().id).toBe(shown === 'A' ? null : INVESTIGATION_B);
    release();
    expect(await opening).toMatchObject({ kind: 'shown', activation: 'resumed' });
    expect(state.investigation.getState().id).toBe(INVESTIGATION_A);
    expect([...state.presentation.view.getState().hidden]).toEqual([key]);
    // the items are the ones held: the server is asked about the investigation, not read again for them
    expect(calls.getEntity.length).toBe(reads);
  });

  it.each(['A', 'B'] as const)('drops what is held of it when the server answers that there is none (on screen: %s)', async (shown) => {
    const { client, state } = await holding(shown, async () => ({ ok: false, failure: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 'tr-9' } }));
    const [resultKey] = [openedKey('source-a', CONTEXT.principalId, INVESTIGATION_A, false, 'first')];
    expect(state.server.get(resultKey)).toBeDefined();
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'failed', failure: { code: 'NOT_FOUND' } });
    expect(state.holds(INVESTIGATION_A)).toBe(false);
    expect(state.server.get(resultKey)).toBeUndefined();
    expect(state.investigation.getState().id).toBe(shown === 'A' ? null : INVESTIGATION_B);
  });

  it.each(['NETWORK_UNAVAILABLE', 'AUDIT_UNAVAILABLE', 'INTERNAL_ERROR'] as const)('shows nothing held after %s and keeps it, with the typed message, for the next try', async (code) => {
    let failing = true;
    const { client, state, key } = await holding('A', async () => (failing ? { ok: false, failure: { code, message: 'No.', retryable: true, traceId: 'tr-9' } } : tagged(knowing([A]).client, () => ({ access: 'first', reusable: true })).getInvestigation(INVESTIGATION_A)));
    const session = createAssistantSession(null);
    const unbind = bindAssistantPanel(state, createPanelRegistry(), session);
    session.store.setState({ ...session.store.getState(), input: 'not sent yet' });
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'failed', failure: { code } });
    expect(state.investigation.getState().id).toBeNull();
    expect(state.loadedGraph().nodes).toEqual([]);
    failing = false;
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown', activation: 'resumed' });
    expect([...state.presentation.view.getState().hidden]).toEqual([key]);
    expect(session.store.getState()).toMatchObject({ input: 'not sent yet', investigationId: INVESTIGATION_A });
    unbind();
  });

  it('opens it as new, keeping nothing of what was held, when it is answered under another access', async () => {
    let now = { access: 'first', reusable: true };
    const { client: base, calls } = knowing([A]);
    const client = tagged(base, () => now);
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, SIGNED);
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    now = { access: 'second', reusable: true };
    const reads = calls.getEntity.length;
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown', activation: 'fresh' });
    expect(calls.getEntity.length).toBe(reads + 1);
    expect(state.presentation.view.getState().hidden.size).toBe(0);
    expect(state.accessOf(INVESTIGATION_A)).toBe('second');
    expect([...state.server.getState().results.values()]).toHaveLength(1);
  });

  it('opens it as new every time where a type is hidden from the person, and where an answer carries no access', async () => {
    for (const now of [{ access: 'first', reusable: false }, { access: undefined as unknown as string, reusable: true }]) {
      const { client: base, calls } = knowing([A]);
      const client = tagged(base, () => now);
      const state = createClientState();
      await openById(client, state, INVESTIGATION_A, SIGNED);
      const reads = calls.getEntity.length;
      expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown', activation: 'fresh' });
      expect(calls.getEntity.length).toBe(reads + 1);
    }
  });

  it('writes what waits before it asks the server, keeps it while the write reaches no answer, and opens what the answer holds', async () => {
    const sent: string[] = [];
    let down = true;
    const { client: base } = knowing([A], {
      saveDraft: async (_id, version, body) => {
        sent.push('write');
        return down ? { ok: false, failure: { code: 'SOURCE_BUSY', message: 'Busy.', retryable: true, traceId: 'tr-9' } } : { ok: true, value: { version: version + 1, save: { state: 'unsaved', savedAt: null }, notes: body.notes } };
      },
    });
    const answering = tagged(base, () => ({ access: 'first', reusable: false }));
    const client: ApiClient = { ...answering, getInvestigation: (id, signal) => (sent.push('read'), answering.getInvestigation(id, signal)) };
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, SIGNED);
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    sent.length = 0;
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'failed', failure: { code: 'SOURCE_BUSY' } });
    expect(sent).toEqual(['write']);
    expect(state.loadedGraph().nodes).toEqual([]);
    expect(state.holds(INVESTIGATION_A)).toBe(true);
    down = false;
    sent.length = 0;
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown' });
    expect(sent).toEqual(['write', 'read']);
  });

  it.each([
    ['the same read', 'b1', 1],
    ['another read', 'b2', 0],
  ] as const)('shows work the server would not keep again only where the server answers %s', async (_name, second, hidden) => {
    let basis = 'b1';
    const { client: base } = knowing([A], {
      saveDraft: async () => ({ ok: false, failure: { code: 'INVALID_REQUEST', message: 'Too much.', retryable: false, traceId: 'tr-9', details: { reason: 'draft-over-read-limit' } } }),
      readRefs: readingBack,
    });
    const answering = tagged(base, () => ({ access: 'first', reusable: false }));
    const client: ApiClient = {
      ...answering,
      getInvestigation: async (id, signal) => {
        const read = await answering.getInvestigation(id, signal);
        return read.ok ? { ok: true, value: { ...read.value, basis } } : read;
      },
    };
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, SIGNED);
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    basis = second;
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown', activation: 'fresh' });
    expect(state.loadedGraph().nodes).toHaveLength(1);
    expect(state.presentation.view.getState().hidden.size).toBe(hidden);
  });

  it('shows work drawn on an empty canvas again once the read shows something, and says at its next write that it is not saved', async () => {
    const written: number[] = [];
    let blind = true;
    const { client: base } = knowing([A], {
      saveDraft: async (_id, version) => {
        written.push(version);
        return { ok: false, failure: { code: 'CONFLICTED_VIEW_VERSION', message: 'Changed.', retryable: false, traceId: 'tr-9', details: { reason: 'read-showed-nothing' } } };
      },
      readRefs: readingBack,
    });
    const answering = tagged(base, () => ({ access: 'first', reusable: false }));
    const client: ApiClient = {
      ...answering,
      getInvestigation: async (id, signal) => {
        const read = await answering.getInvestigation(id, signal);
        if (!read.ok) return read;
        const { draft } = read.value;
        const empty = { ...draft, layout: { ...draft.layout, nodes: [], edges: [], groups: [] }, queryContext: { ...draft.queryContext, loaded: { nodes: [], edges: [] }, expansions: [] } };
        return { ok: true, value: { ...read.value, basis: blind ? 'b1' : 'b2', ...(blind ? { draft: empty } : {}) } };
      },
    };
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, SIGNED);
    const sync = draftSyncOf(state, client);
    // the first viewport is the drawing's own; the second is the person's change
    state.presentation.setViewport({ zoom: 1, x: 0, y: 0 });
    state.presentation.setViewport({ zoom: 2, x: 7, y: 7 });
    blind = false;
    state.conceal(INVESTIGATION_A);
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown' });
    // what was drawn is on screen, not the stored draft, and the write of it names the version it was drawn on
    expect(state.presentation.view.getState().viewport).toEqual({ zoom: 2, x: 7, y: 7 });
    sync.flush();
    await sync.written(INVESTIGATION_A);
    expect(written).toEqual([written[0], written[0]]);
    expect(sync.status.getState()).toEqual({ kind: 'conflict' });
    expect(sync.holdsUnsaved()).toBe(true);
  });

  it('still says a draft conflicts when the investigation is opened again from what is held', async () => {
    const { client: base } = knowing([A], { saveDraft: async () => ({ ok: false, failure: { code: 'CONFLICTED_VIEW_VERSION', message: 'Changed.', retryable: false, traceId: 'tr-9' } }) });
    const client = tagged(base, () => ({ access: 'first', reusable: true }));
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, SIGNED);
    const sync = draftSyncOf(state, client);
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    sync.flush();
    await sync.written(INVESTIGATION_A);
    expect(sync.status.getState()).toEqual({ kind: 'conflict' });
    state.conceal(INVESTIGATION_A);
    expect(sync.status.getState()).toEqual({ kind: 'idle' });
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown' });
    expect(sync.status.getState()).toEqual({ kind: 'conflict' });
  });

  it('keeps the person\'s own work the server would not keep when the oversight route is asked for it and refuses', async () => {
    const { client: base } = knowing([A], {
      saveDraft: async () => ({ ok: false, failure: { code: 'INVALID_REQUEST', message: 'Too much.', retryable: false, traceId: 'tr-9', details: { reason: 'draft-over-read-limit' } } }),
      readRefs: readingBack,
    });
    const answering = tagged(base, () => ({ access: 'first', reusable: false }));
    const client: ApiClient = {
      ...answering,
      readOversight: async () => ({ ok: false, failure: { code: 'NOT_FOUND', message: 'No such investigation.', retryable: false, traceId: 'tr-3' } }),
      getInvestigation: async (id, signal) => {
        const read = await answering.getInvestigation(id, signal);
        return read.ok ? { ok: true, value: { ...read.value, basis: 'b1' } } : read;
      },
    };
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, SIGNED);
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    state.conceal(INVESTIGATION_A);
    await draftSyncOf(state, client).written(INVESTIGATION_A);
    expect(await openOversight(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'failed' });
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown' });
    expect(state.presentation.view.getState().hidden.size).toBe(1);
  });

  it('shows work the server would not keep also once what the session held of it is gone', async () => {
    const { client: base } = knowing([A], {
      saveDraft: async () => ({ ok: false, failure: { code: 'INVALID_REQUEST', message: 'Too much.', retryable: false, traceId: 'tr-9', details: { reason: 'draft-over-read-limit' } } }),
      readRefs: readingBack,
    });
    const answering = tagged(base, () => ({ access: 'first', reusable: false }));
    const client: ApiClient = {
      ...answering,
      getInvestigation: async (id, signal) => {
        const read = await answering.getInvestigation(id, signal);
        return read.ok ? { ok: true, value: { ...read.value, basis: 'b1' } } : read;
      },
    };
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, SIGNED);
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    state.conceal(INVESTIGATION_A);
    await draftSyncOf(state, client).written(INVESTIGATION_A);
    state.forget(INVESTIGATION_A, { keepConcealed: true });
    expect(state.holds(INVESTIGATION_A)).toBe(false);
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown' });
    expect(state.presentation.view.getState().hidden.size).toBe(1);
  });

  it('reads the items of work the server would not keep again, leaving out what no longer comes back, and keeps the work while that read fails', async () => {
    let answers: 'all' | 'down' | 'gone' = 'all';
    const { client: base } = knowing([A], {
      saveDraft: async () => ({ ok: false, failure: { code: 'INVALID_REQUEST', message: 'Too much.', retryable: false, traceId: 'tr-9', details: { reason: 'draft-over-read-limit' } } }),
      readRefs: readingBack,
    });
    const answering = tagged(base, () => ({ access: 'first', reusable: false }));
    const client: ApiClient = {
      ...answering,
      getInvestigation: async (id, signal) => {
        const read = await answering.getInvestigation(id, signal);
        return read.ok ? { ok: true, value: { ...read.value, basis: 'b1' } } : read;
      },
      readRefs: async (request, signal) => {
        if (answers === 'down') return { ok: false, failure: { code: 'SOURCE_BUSY', message: 'Busy.', retryable: true, traceId: 'tr-9' } };
        const read = await answering.readRefs(request, signal);
        return read.ok && answers === 'gone' ? { ok: true, value: { ...read.value, nodes: [], missing: { ...read.value.missing, entities: [...request.entities] } } } : read;
      },
    };
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, SIGNED);
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    answers = 'down';
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'failed', failure: { code: 'SOURCE_BUSY' } });
    expect(state.loadedGraph().nodes).toEqual([]);
    expect(state.holds(INVESTIGATION_A)).toBe(true);
    answers = 'gone';
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown' });
    expect(state.loadedGraph().nodes).toEqual([]);
  });

  it('says access changed on a resume exactly when this answer does', async () => {
    let changed: boolean | undefined = true;
    const { client: base } = knowing([A, B]);
    const answering = tagged(base, () => ({ access: 'first', reusable: true }));
    const client: ApiClient = {
      ...answering,
      getInvestigation: async (id, signal) => {
        const read = await answering.getInvestigation(id, signal);
        return read.ok && id === INVESTIGATION_A && changed === true ? { ok: true, value: { ...read.value, accessChanged: true } } : read;
      },
    };
    const state = createClientState();
    const notice = () => accessNoticesOf(state).notice.getState();
    await openById(client, state, INVESTIGATION_A, SIGNED);
    expect(notice()).toBe(INVESTIGATION_A);
    await openById(client, state, INVESTIGATION_B, SIGNED);
    expect(notice()).toBeUndefined();
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown', activation: 'resumed' });
    expect(notice()).toBe(INVESTIGATION_A);
    changed = undefined;
    expect(await openById(client, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown', activation: 'resumed' });
    expect(notice()).toBeUndefined();
  });

  const recordOf = (access: string): ApiResult<MeResponse> => ({ ok: true, value: me({ identityMode: 'sso', sources: [{ sourceId: 'source-a', viewSensitive: false, maskedByPolicy: false, canReveal: false, synthetic: true, access }] }) });

  it('discards what was read and opens once more when an item was read under another access, and fails when it differs again', async () => {
    const { client: base } = knowing([A]);
    let reads = 0;
    const once: ApiClient = { ...tagged(base, () => ({ access: 'first', reusable: true })), getEntity: async (ref, options, signal) => ({ ...(await base.getEntity(ref, options, signal)), access: (reads += 1) === 1 ? 'other' : 'first' }) };
    const state = createClientState();
    expect(await openById(once, state, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'shown', activation: 'fresh' });
    expect(reads).toBe(2);

    const always: ApiClient = { ...tagged(base, () => ({ access: 'first', reusable: true })), getEntity: async (ref, options, signal) => ({ ...(await base.getEntity(ref, options, signal)), access: 'other' }) };
    const again = createClientState();
    expect(await openById(always, again, INVESTIGATION_A, SIGNED)).toMatchObject({ kind: 'failed', failure: { code: 'ACCESS_CHANGED' } });
    expect(again.loadedGraph().nodes).toEqual([]);
    expect(again.server.getState().results.size).toBe(0);
  });

  it('reads the record again before anything is drawn, and draws nothing where it names the source under another access or cannot be read', async () => {
    const { client: base } = knowing([A]);
    const client = tagged(base, () => ({ access: 'first', reusable: true }));
    const answered = async (...records: readonly ApiResult<MeResponse>[]) => {
      const state = createClientState();
      let asked = 0;
      const outcome = await openById(client, state, INVESTIGATION_A, { ...SIGNED, readMe: async () => records[Math.min(asked++, records.length - 1)] as ApiResult<MeResponse> });
      return { outcome, asked, state };
    };
    expect((await answered(recordOf('first'))).outcome).toMatchObject({ kind: 'shown' });
    const moved = await answered(recordOf('other'), recordOf('first'));
    expect([moved.outcome.kind, moved.asked]).toEqual(['shown', 2]);
    const still = await answered(recordOf('other'));
    expect(still.outcome).toMatchObject({ kind: 'failed', failure: { code: 'ACCESS_CHANGED' } });
    expect(still.state.loadedGraph().nodes).toEqual([]);
    const unread = await answered({ ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } });
    expect(unread.outcome).toMatchObject({ kind: 'failed', failure: { code: 'NETWORK_UNAVAILABLE' } });
    expect(unread.state.loadedGraph().nodes).toEqual([]);
  });

  it('says the source did not answer, never that access changed, where the record lists it with no access, and keeps what is held for when it does', async () => {
    const bare = recordOf('first') as Extract<ApiResult<MeResponse>, { ok: true }>;
    const unmarked: ApiResult<MeResponse> = { ok: true, value: { ...bare.value, sources: bare.value.sources.map(({ access: _, ...source }) => source) } };
    let record: ApiResult<MeResponse> = unmarked;
    let asked = 0;
    const { client: base } = knowing([A]);
    const client = tagged(base, () => ({ access: 'first', reusable: true }));
    const context = { ...SIGNED, readMe: async () => ((asked += 1), record) };
    const state = createClientState();
    expect(await openById(client, state, INVESTIGATION_A, context)).toMatchObject({ kind: 'failed', failure: { code: 'SOURCE_UNCHECKED' }, sourceId: 'source-a' });
    expect(asked).toBe(1);
    expect(state.loadedGraph().nodes).toEqual([]);

    record = recordOf('first');
    await openById(client, state, INVESTIGATION_A, context);
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    record = unmarked;
    expect(await openById(client, state, INVESTIGATION_A, context)).toMatchObject({ kind: 'failed', failure: { code: 'SOURCE_UNCHECKED' } });
    expect(state.holds(INVESTIGATION_A)).toBe(true);
    record = recordOf('first');
    expect(await openById(client, state, INVESTIGATION_A, context)).toMatchObject({ kind: 'shown' });
    expect(state.presentation.view.getState().hidden.size).toBe(1);
  });

  it.each([
    ['as a fault', { code: 'INTERNAL_ERROR' as const, message: 'x', retryable: true, traceId: 't' }],
    ['as no such investigation', { code: 'NOT_FOUND' as const, message: 'x', retryable: false, traceId: 't' }],
  ])('keeps a held investigation where the server, able to decide no access, answers its read %s', async (_answer, failure) => {
    const bare = recordOf('first') as Extract<ApiResult<MeResponse>, { ok: true }>;
    const unmarked: ApiResult<MeResponse> = { ok: true, value: { ...bare.value, sources: bare.value.sources.map(({ access: _, ...source }) => source) } };
    let record: ApiResult<MeResponse> = recordOf('first');
    let fails = false;
    const { client: base } = knowing([A]);
    const answering = tagged(base, () => ({ access: 'first', reusable: true }));
    const client: ApiClient = { ...answering, getInvestigation: async (id, signal) => (fails ? { ok: false, failure } : answering.getInvestigation(id, signal)) };
    const context = { ...SIGNED, readMe: async () => record };
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, context);
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));

    record = unmarked;
    fails = true;
    expect(await openById(client, state, INVESTIGATION_A, context)).toMatchObject({ kind: 'failed', failure: { code: 'SOURCE_UNCHECKED' }, sourceId: 'source-a' });
    expect(state.holds(INVESTIGATION_A)).toBe(true);
    record = recordOf('first');
    fails = false;
    expect(await openById(client, state, INVESTIGATION_A, context)).toMatchObject({ kind: 'shown' });
    expect(state.presentation.view.getState().hidden.size).toBe(1);
  });

  it('keeps a held investigation whose read is answered as not found while the record cannot be read', async () => {
    let record: ApiResult<MeResponse> = recordOf('first');
    let fails = false;
    const { client: base } = knowing([A]);
    const answering = tagged(base, () => ({ access: 'first', reusable: true }));
    const client: ApiClient = { ...answering, getInvestigation: async (id, signal) => (fails ? { ok: false, failure: { code: 'NOT_FOUND', message: 'x', retryable: false, traceId: 't' } } : answering.getInvestigation(id, signal)) };
    const context = { ...SIGNED, readMe: async () => record };
    const state = createClientState();
    await openById(client, state, INVESTIGATION_A, context);

    record = { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };
    fails = true;
    expect(await openById(client, state, INVESTIGATION_A, context)).toMatchObject({ kind: 'failed', failure: { code: 'NETWORK_UNAVAILABLE' } });
    expect(state.holds(INVESTIGATION_A)).toBe(true);
    record = recordOf('first');
    expect(await openById(client, state, INVESTIGATION_A, context)).toMatchObject({ kind: 'failed', failure: { code: 'NOT_FOUND' } });
    expect(state.holds(INVESTIGATION_A)).toBe(false);
  });

  it('opens a removed source whose grant is held, though the record no longer names it', async () => {
    const removed = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1', { sourceState: 'removed' }), node: A.node };
    const { client, calls } = knowing([removed]);
    const state = createClientState();
    const nothing: ApiResult<MeResponse> = { ok: true, value: me({ identityMode: 'sso', sources: [] }) };
    expect(await openById(tagged(client, () => ({ access: 'first', reusable: true })), state, INVESTIGATION_A, { ...SIGNED, readMe: async () => nothing })).toMatchObject({ kind: 'shown' });
    expect(calls.getEntity).toHaveLength(0);
  });

  it('asks nothing where people do not sign in', async () => {
    const { client, state, calls } = await holding('A');
    const before = calls.getInvestigation.length;
    expect(await openById(client, state, INVESTIGATION_A, CONTEXT)).toMatchObject({ kind: 'shown', activation: 'current' });
    expect(calls.getInvestigation.length).toBe(before);
  });
});

describe('what the read of an investigation says of a saved checked list', () => {
  it('is kept for each investigation read, and Back to one the session holds keeps it with no read; a read that says nothing says there is none', async () => {
    const { client: base, calls } = knowing([A, B]);
    const said = new Map<string, boolean | undefined>([[INVESTIGATION_A, true], [INVESTIGATION_B, undefined]]);
    const client = {
      ...base,
      getInvestigation: async (id: string, signal?: AbortSignal) => {
        const read = await base.getInvestigation(id, signal);
        const has = said.get(id);
        return read.ok && has !== undefined ? { ...read, value: { ...read.value, savedCheckedList: has } } : read;
      },
    };
    const state = createClientState();
    const known = () => [...savedListPresenceOf(state).held.getState()];
    await openById(client, state, INVESTIGATION_A, CONTEXT);
    await openById(client, state, INVESTIGATION_B, CONTEXT);
    expect(known()).toEqual([INVESTIGATION_A]);
    expect(savedListPresenceOf(state).statusOf(INVESTIGATION_B)).toBe('unknown');
    await openById(client, state, INVESTIGATION_A, CONTEXT);
    expect(calls.getInvestigation).toEqual([INVESTIGATION_A, INVESTIGATION_B]);
    expect(known()).toEqual([INVESTIGATION_A]);
    said.set(INVESTIGATION_A, false);
    const fresh = createClientState();
    const presence = savedListPresenceOf(fresh);
    presence.fromRead(INVESTIGATION_A, true, presence.readStarted());
    await openById(client, fresh, INVESTIGATION_A, CONTEXT);
    expect([...presence.held.getState()]).toEqual([]);
  });

  it('never takes away a list saved on this page while a read that began before the save was out', async () => {
    const { client: base } = knowing([A]);
    let release: () => void = () => undefined;
    let asked: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const reading = new Promise<void>((resolve) => {
      asked = resolve;
    });
    const client = {
      ...base,
      getInvestigation: async (id: string, signal?: AbortSignal) => {
        asked();
        const read = await base.getInvestigation(id, signal);
        await held;
        return read.ok ? { ...read, value: { ...read.value, savedCheckedList: false } } : read;
      },
    };
    const state = createClientState();
    const presence = savedListPresenceOf(state);
    const opening = openById(client, state, INVESTIGATION_A, CONTEXT);
    await reading;
    presence.saved(INVESTIGATION_A);
    release();
    await opening;
    expect([...presence.held.getState()]).toEqual([INVESTIGATION_A]);
    presence.fromRead(INVESTIGATION_A, false, presence.readStarted());
    expect([...presence.held.getState()]).toEqual([]);
  });
});

describe('opening an entity', () => {
  const request = { sourceId: 'source-a', entity: { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1' } };

  it('shows the entity the answer carries and reads nothing more, so the page that follows reads nothing', async () => {
    const { client, calls } = knowing([A]);
    const state = createClientState();
    const outcome = await openEntity(client, state, request, CONTEXT);
    expect(outcome).toMatchObject({ kind: 'shown', id: INVESTIGATION_A, created: true });
    expect(calls).toEqual({ openInvestigation: [1], getEntity: [], getInvestigation: [], listInvestigations: [] });
    expect(await openById(client, state, INVESTIGATION_A, CONTEXT)).toMatchObject({ kind: 'shown', activation: 'current' });
    expect(calls.getEntity).toEqual([]);
    expect(calls.getInvestigation).toEqual([]);
  });

  it('knows that an investigation made just now has no saved checked list, and leaves one that was resumed to its read', async () => {
    const { client } = knowing([A]);
    const state = createClientState();
    await openEntity(client, state, request, CONTEXT);
    expect(savedListPresenceOf(state).statusOf(INVESTIGATION_A)).toBe('none');
    const { client: resumedBase, calls } = knowing([A], { openInvestigation: async () => ({ ok: true, value: openedOf(A.investigation, A.node, false) }) });
    const resumed = {
      ...resumedBase,
      getInvestigation: async (id: string, signal?: AbortSignal) => {
        const read = await resumedBase.getInvestigation(id, signal);
        return read.ok ? { ...read, value: { ...read.value, savedCheckedList: true } } : read;
      },
    };
    const other = createClientState();
    await openEntity(resumed, other, request, CONTEXT);
    expect(calls.getInvestigation).toEqual([INVESTIGATION_A]);
    expect(savedListPresenceOf(other).statusOf(INVESTIGATION_A)).toBe('saved');
    const silent = knowing([A], { openInvestigation: async () => ({ ok: true, value: openedOf(A.investigation, A.node, false) }) });
    const third = createClientState();
    await openEntity(silent.client, third, request, CONTEXT);
    expect(silent.calls.getInvestigation).toEqual([INVESTIGATION_A]);
    expect(savedListPresenceOf(third).statusOf(INVESTIGATION_A)).toBe('unknown');
  });

  it('reports a resumed investigation as not created', async () => {
    const { client } = knowing([A], { openInvestigation: async () => ({ ok: true, value: openedOf(A.investigation, A.node, false) }) });
    expect(await openEntity(client, createClientState(), request, CONTEXT)).toMatchObject({ kind: 'shown', created: false });
  });

  it('shows the saved layout, read-only and without a read, when the investigation that was resumed has a source that is not as it was', async () => {
    const { client, calls } = knowing([{ ...A, investigation: { ...A.investigation, sourceState: 'repointed' } }], { openInvestigation: async () => ({ ok: true, value: openedOf({ ...A.investigation, sourceState: 'repointed' }, undefined, false) }) });
    const state = createClientState();
    expect(await openEntity(client, state, request, CONTEXT)).toMatchObject({ kind: 'shown', id: INVESTIGATION_A, created: false });
    expect(calls.getEntity).toEqual([]);
    expect(state.investigation.getState().record).toMatchObject({ readOnly: true, sourceState: 'repointed' });
  });

  it('gives the failure of the API and changes nothing', async () => {
    const { client } = knowing([]);
    const state = createClientState();
    expect(await openEntity(client, state, request, CONTEXT)).toMatchObject({ kind: 'failed', failure: { code: 'NOT_FOUND' } });
    expect(state.investigation.getState().id).toBeNull();
  });
});

describe('an answer that names another source than the one asked for', () => {
  const request = { sourceId: 'source-a', entity: { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1' } };
  const refused = { kind: 'failed', failure: { code: 'SCHEMA_MISMATCH' } };
  const answering = (value: ReturnType<typeof openedOf>) => knowing([A, B], { openInvestigation: async () => ({ ok: true, value }) });

  it('is refused when its investigation is of another source, and nothing on screen changes', async () => {
    const { client } = answering(openedOf(B.investigation, B.node));
    const state = createClientState();
    await openById(knowing([A]).client, state, INVESTIGATION_A, CONTEXT);
    const shown = state.investigation.getState();
    const presentation = state.presentation.view.getState();
    expect(await openEntity(client, state, request, CONTEXT)).toMatchObject(refused);
    expect(state.investigation.getState()).toBe(shown);
    expect(state.presentation.view.getState()).toBe(presentation);
    expect(state.holds(INVESTIGATION_B)).toBe(false);
  });

  it('is refused when its investigation is of another source and says its source is not available', async () => {
    const { client } = answering(openedOf({ ...B.investigation, sourceState: 'repointed' }, undefined, false));
    const state = createClientState();
    expect(await openEntity(client, state, request, CONTEXT)).toMatchObject(refused);
    expect(state.investigation.getState().id).toBeNull();
  });

  it('is refused when its entity is of another source than its investigation, whether the investigation is new, shown or set aside', async () => {
    const stranger = nodeOf('source-b', 'kind-a', 'A-1');
    const { client } = answering(openedOf(A.investigation, stranger, false));
    const state = createClientState();
    expect(await openEntity(client, state, request, CONTEXT)).toMatchObject(refused);
    expect(state.investigation.getState().id).toBeNull();

    await openEntity(knowing([A]).client, state, request, CONTEXT);
    const shown = state.investigation.getState();
    expect(await openEntity(client, state, request, CONTEXT)).toMatchObject(refused);
    expect(state.investigation.getState()).toBe(shown);

    await openEntity(knowing([B]).client, state, { sourceId: 'source-b', entity: { sourceId: 'source-b', entityType: 'kind-a', stableId: 'C-1' } }, CONTEXT);
    expect(state.holds(INVESTIGATION_A)).toBe(true);
    const aside = state.investigation.getState();
    expect(await openEntity(client, state, request, CONTEXT)).toMatchObject(refused);
    expect(state.investigation.getState()).toBe(aside);
    expect(state.resume(INVESTIGATION_A)).toBe('resumed');
    expect(state.loadedGraph().nodes.map((node) => node.ref.sourceId)).toEqual(['source-a']);
  });

  it('is refused when the investigation read by its identifier is of one source and its entity of another, for a new one', async () => {
    const { client } = knowing([A], { getEntity: async () => ({ ok: true, value: nodeOf('source-b', 'kind-a', 'A-1') }) });
    const state = createClientState();
    expect(await openById(client, state, INVESTIGATION_A, CONTEXT)).toMatchObject(refused);
    expect(state.investigation.getState().id).toBeNull();
  });

  it('does not stop an answer for the right source that comes after a refused one', async () => {
    const state = createClientState();
    expect(await openEntity(answering(openedOf(B.investigation, B.node)).client, state, request, CONTEXT)).toMatchObject(refused);
    expect(await openEntity(knowing([A]).client, state, request, CONTEXT)).toMatchObject({ kind: 'shown', id: INVESTIGATION_A });
    expect(state.loadedGraph().nodes.map((node) => node.ref.sourceId)).toEqual(['source-a']);
  });
});

describe('opening across two sources and back', () => {
  const requestOf = (sourceId: string, stableId: string) => ({ sourceId, entity: { sourceId, entityType: 'kind-a', stableId } });
  const wrong = knowing([A, B], { openInvestigation: async () => ({ ok: true, value: openedOf(A.investigation, nodeOf('source-b', 'kind-a', 'A-1'), false) }) }).client;
  const added = nodeOf('source-a', 'kind-a', 'A-2');
  const relationship = { ...edge('source-a', 'E-1', 'A-1', 'A-2'), from: A.node.ref, to: added.ref };
  const foreign = { ...edge('source-a', 'E-2', 'A-1', 'A-2'), from: A.node.ref, to: nodeOf('source-b', 'kind-a', 'C-1').ref };

  const idOf = (held: { readonly ref: object }): string => ('stableId' in held.ref && typeof held.ref.stableId === 'string' ? held.ref.stableId : 'other');

  function withRelationship(state: ReturnType<typeof createClientState>): void {
    const shown = state.investigation.getState();
    const key = { ...openedKey('source-a', CONTEXT.principalId, INVESTIGATION_A, false), params: 'added' };
    state.putResult(key, { sourceId: 'source-a', nodes: [added], edges: [relationship] });
    state.setLoaded([...shown.resultKeys, key], [...shown.nodeRefs, added.ref], [relationship.ref]);
  }

  it('keeps every loaded node and relationship in the source on screen at every step, refused opens included, and never changes an investigation set aside', async () => {
    const { client } = knowing([A, B]);
    const state = createClientState();
    const namesOnlyTheSourceOnScreen = (): void => {
      const graph = state.loadedGraph();
      const shown = state.investigation.getState().sourceId;
      expect(graph.nodes.every((node) => node.ref.sourceId === shown)).toBe(true);
      expect(graph.edges.every((held) => held.ref.sourceId === shown && held.from.sourceId === shown && held.to.sourceId === shown)).toBe(true);
    };
    const holding = (): string => `${state.investigation.getState().id}:${state.loadedGraph().nodes.map((node) => node.ref.stableId).join(',')}:${state.loadedGraph().edges.map(idOf).join(',')}`;
    const steps: readonly (() => Promise<unknown> | void)[] = [
      () => openEntity(client, state, requestOf('source-a', 'A-1'), CONTEXT),
      () => withRelationship(state),
      () => openEntity(client, state, requestOf('source-b', 'C-1'), CONTEXT),
      () => openEntity(wrong, state, requestOf('source-b', 'C-1'), CONTEXT),
      () => openById(client, state, INVESTIGATION_A, CONTEXT),
      () => openEntity(wrong, state, requestOf('source-a', 'A-1'), CONTEXT),
      () => openById(client, state, INVESTIGATION_B, CONTEXT),
    ];
    const seen: string[] = [];
    for (const step of steps) {
      await step();
      namesOnlyTheSourceOnScreen();
      seen.push(holding());
    }
    expect(seen).toEqual([
      `${INVESTIGATION_A}:A-1:`,
      `${INVESTIGATION_A}:A-1,A-2:E-1`,
      `${INVESTIGATION_B}:C-1:`,
      `${INVESTIGATION_B}:C-1:`,
      `${INVESTIGATION_A}:A-1,A-2:E-1`,
      `${INVESTIGATION_A}:A-1,A-2:E-1`,
      `${INVESTIGATION_B}:C-1:`,
    ]);
    expect(state.resume(INVESTIGATION_A)).toBe('resumed');
    expect(holding()).toBe(`${INVESTIGATION_A}:A-1,A-2:E-1`);
  });

  it('refuses a result whose relationship has an end in the other source while the first is on screen, and changes nothing', async () => {
    const { client } = knowing([A, B]);
    const state = createClientState();
    await openEntity(client, state, requestOf('source-a', 'A-1'), CONTEXT);
    withRelationship(state);
    await openEntity(client, state, requestOf('source-b', 'C-1'), CONTEXT);
    await openById(client, state, INVESTIGATION_A, CONTEXT);
    const before = state.investigation.getState();
    const key = { ...openedKey('source-a', CONTEXT.principalId, INVESTIGATION_A, false), params: 'mixed' };
    expect(() => state.putResult(key, { sourceId: 'source-a', nodes: [], edges: [foreign] })).toThrow(StateError);
    const nested = { sourceId: 'source-a', aggregate: { type: 'rel-a', from: A.node.ref, to: nodeOf('source-b', 'kind-a', 'C-1').ref } };
    expect(() => state.setLoaded([...before.resultKeys, key], before.nodeRefs, [...before.edgeRefs, nested])).toThrow(StateError);
    expect(state.investigation.getState()).toBe(before);
    expect(state.loadedGraph().edges.map(idOf)).toEqual(['E-1']);
    expect(state.holds(INVESTIGATION_B)).toBe(true);
  });
});

describe('opening an investigation for a mask', () => {
  const plain = nodeOf('source-a', 'kind-a', 'A-1', 'Ana Silva');
  const hidden = nodeOf('source-a', 'kind-a', 'A-1', 'A•••');
  const known: KnownInvestigation = { investigation: investigationOf(INVESTIGATION_A, 'source-a', 'kind-a', 'A-1'), node: plain, masked: hidden };
  const other: KnownInvestigation = { investigation: investigationOf(INVESTIGATION_B, 'source-b', 'kind-a', 'C-1'), node: nodeOf('source-b', 'kind-a', 'C-1') };
  const shownTitle = (state: ReturnType<typeof createClientState>) => state.loadedGraph().nodes[0]?.display.title;
  const request = { sourceId: 'source-a', entity: { sourceId: 'source-a', entityType: 'kind-a', stableId: 'A-1' } };

  it('asks the API for the mask it is given and stores the answer under that mask', async () => {
    const { client } = knowing([known]);
    const state = createClientState();
    state.setMask(true);
    await openById(client, state, INVESTIGATION_A, MASKED);
    expect(shownTitle(state)).toBe('A•••');
    expect(state.investigation.getState().resultKeys.map((key) => key.mask)).toEqual([true]);
    const opened = createClientState();
    opened.setMask(true);
    await openEntity(client, opened, request, MASKED);
    expect(shownTitle(opened)).toBe('A•••');
    expect(opened.investigation.getState().resultKeys.map((key) => key.mask)).toEqual([true]);
  });

  it.each([
    ['plain, then masked', CONTEXT, MASKED, 'A•••'],
    ['masked, then plain', MASKED, CONTEXT, 'Ana Silva'],
  ])('reads again and shows the other mask when the investigation shown is %s', async (_name, first, second, title) => {
    const { client, calls } = knowing([known]);
    const state = createClientState();
    state.setMask(first.mask);
    await openById(client, state, INVESTIGATION_A, first);
    state.setMask(second.mask);
    expect(await openById(client, state, INVESTIGATION_A, second)).toMatchObject({ kind: 'shown', activation: 'fresh' });
    expect(calls.getEntity).toHaveLength(2);
    expect(shownTitle(state)).toBe(title);
    expect(await openById(client, state, INVESTIGATION_A, second)).toMatchObject({ activation: 'current' });
    expect(calls.getEntity).toHaveLength(2);
  });

  it.each([
    ['plain, then masked', CONTEXT, MASKED, 'A•••'],
    ['masked, then plain', MASKED, CONTEXT, 'Ana Silva'],
  ])('reads again and shows the other mask, and holds nothing of the one set aside, when it was read %s', async (_name, first, second, title) => {
    const { client, calls } = knowing([known, other]);
    const state = createClientState();
    state.setMask(first.mask);
    await openById(client, state, INVESTIGATION_A, first);
    await openById(client, state, INVESTIGATION_B, first);
    state.setMask(second.mask);
    expect(await openById(client, state, INVESTIGATION_A, second)).toMatchObject({ kind: 'shown', activation: 'fresh' });
    expect(shownTitle(state)).toBe(title);
    expect(calls.getEntity).toHaveLength(3);
    expect(state.holds(INVESTIGATION_B)).toBe(false);
    expect(state.holds(INVESTIGATION_B)).toBe(false);
  });

  it('shows an entity opened for the other mask than the one the investigation was held for', async () => {
    const { client } = knowing([known]);
    const state = createClientState();
    await openEntity(client, state, request, CONTEXT);
    state.setMask(true);
    expect(await openEntity(client, state, request, MASKED)).toMatchObject({ kind: 'shown', created: true });
    expect(shownTitle(state)).toBe('A•••');
    expect(state.loadedGraph().nodes.map((node) => JSON.stringify(node))).not.toContain('Ana Silva');
  });

  it.each(['by its identifier', 'from an entity'])('is refused, and stores and shows nothing, when the masking setting changed while the investigation was opened %s', async (how) => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((done) => void (release = done));
    const { client: known_ } = knowing([known], { getEntity: async (ref) => { await gate; return { ok: true, value: nodeOf(ref.sourceId, ref.entityType, ref.stableId) }; } });
    const client = { ...known_, openInvestigation: async (...asked: Parameters<typeof known_.openInvestigation>) => { await gate; return known_.openInvestigation(...asked); } };
    const state = createClientState();
    const pending = how === 'by its identifier' ? openById(client, state, INVESTIGATION_A, CONTEXT) : openEntity(client, state, request, CONTEXT);
    await new Promise((done) => setTimeout(done, 0));
    state.setMask(true);
    release?.();
    expect(await pending).toMatchObject({ kind: 'failed', failure: { code: 'ABORTED' } });
    expect(state.server.getState().results.size).toBe(0);
    expect(state.investigation.getState().id).toBeNull();
  });
});

describe('work that is not saved when the access to its source changes', () => {
  const SIGNED = { ...CONTEXT, signedIn: true };

  /** A signed-in person who hid an entity of A, the change still waiting to be written when the access becomes `second`; a write made under the first access is refused. */
  async function changed(options: { readonly covering?: boolean; readonly answers?: () => boolean; readonly status?: () => 'open' | 'closed'; readonly gone?: () => boolean; readonly moved?: number } = {}) {
    let access = 'first';
    const writes: { readonly version: number; readonly hidden: readonly boolean[]; readonly nodes: readonly string[] }[] = [];
    const { client: base } = knowing([A, B], {
      saveDraft: async (_id, version, body) => {
        writes.push({ version, hidden: body.layout.nodes.map((node) => node.hidden), nodes: body.layout.nodes.map((node) => node.id) });
        return writes.length === 1 ? { ok: false, failure: { code: 'CONFLICT', message: 'x', retryable: false, traceId: 't', details: { reason: 'read-access-changed' } } } : { ok: true, value: { version: version + 1, save: { state: 'unsaved', savedAt: null }, notes: body.notes } };
      },
      readRefs: async (request, signal) => {
        if (options.answers?.() === false) return { ok: false, failure: { code: 'SOURCE_BUSY', message: 'Busy.', retryable: true, traceId: 'tr-9' } };
        return access === 'first' || options.moved === undefined ? readingBack(request, signal) : { ok: true, value: { nodes: [], edges: [], missing: { entities: request.entities, edges: [] } } as never };
      },
    });
    const answering = tagged(base, () => ({ access, reusable: true }));
    let stored = 0;
    const client: ApiClient = {
      ...answering,
      getInvestigation: async (id, signal) => {
        if (options.gone?.() === true) return { ok: false, failure: { code: 'NOT_FOUND', message: 'Not found.', retryable: false, traceId: 'tr-1' } };
        const read = await answering.getInvestigation(id, signal);
        if (!read.ok) return read;
        stored = read.value.draft.version;
        return { ok: true, value: { ...read.value, investigation: { ...read.value.investigation, status: options.status?.() ?? 'open' }, draft: { ...read.value.draft, version: read.value.draft.version + (access === 'first' ? 0 : (options.moved ?? 0)) } } };
      },
    };
    const state = createClientState();
    // a record that names each source under the access given now, so that the workspace covers what was answered under another
    const shell = createShellData(fakeClient({ getMe: async () => ({ ok: true, value: me({ identityMode: 'user_based', edition: 'enterprise', sources: ['source-a', 'source-b'].map((sourceId) => ({ sourceId, viewSensitive: false, maskedByPolicy: false, canReveal: false, synthetic: true, access })) }) }) }));
    const readRecord = async (): Promise<void> => (shell.getState().reloadMe(), void (await vi.waitFor(() => expect(heldAccessOf(state).accessOf('source-a')).toBe(access))));
    if (options.covering === true) {
      bindHeldAccess(state, shell);
      await readRecord();
    }
    await openById(client, state, INVESTIGATION_A, SIGNED);
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    access = 'second';
    if (options.covering === true) await readRecord();
    const sync = draftSyncOf(state, client);
    // what waits its turn to be written goes now
    const sent = async (): Promise<void> => (sync.flush(), void (await sync.written(INVESTIGATION_A)));
    return { client, state, sync, sent, writes, stored: () => stored, open: () => openById(client, state, INVESTIGATION_A, SIGNED) };
  }

  it('lets a person leave while the workspace covers it, keeping the work for what the new access shows', async () => {
    const { client, state, sync, writes, open } = await changed({ covering: true });
    expect(await openById(client, state, INVESTIGATION_B, SIGNED)).toMatchObject({ kind: 'shown' });
    expect([writes.length, sync.leaving.getState(), sync.holdsUnsaved()]).toEqual([1, false, true]);
    expect(await open()).toMatchObject({ kind: 'shown' });
    expect(state.presentation.view.getState().hidden.size).toBe(1);
  });

  it('changes no status while the work cannot be written under the access it was made with', async () => {
    const { state, sync } = await changed({ covering: true });
    expect(await sync.settle(undefined, { stays: true })).toBe(false);
    expect([state.investigation.getState().id, state.presentation.view.getState().hidden.size]).toEqual([INVESTIGATION_A, 1]);
  });

  it('keeps work held where the covered investigation comes back closed, through what is done on it there', async () => {
    let status: 'open' | 'closed' = 'open';
    const { state, sync, open } = await changed({ covering: true, status: () => status });
    status = 'closed';
    expect(await open()).toMatchObject({ kind: 'shown' });
    expect(sync.waitingWork(INVESTIGATION_A)).toBeDefined();
    state.presentation.select(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    expect([sync.waitingWork(INVESTIGATION_A) !== undefined, sync.holdsUnsaved()]).toEqual([true, true]);
  });

  it('keeps work held where a later change of the investigation is written as it is left', async () => {
    let status: 'open' | 'closed' = 'open';
    const { state, sync, sent, writes, open } = await changed({ status: () => status });
    status = 'closed';
    await open();
    await sent();
    const record = state.investigation.getState().record;
    if (record === null) throw new Error('nothing shown');
    // open again in place
    state.describeInvestigation({ ...record, status: 'open', readOnly: false });
    state.hide(state.loadedGraph().nodes.map((node) => elementKey(node.ref)));
    const before = writes.length;
    // taken off the screen with no open that writes it first
    state.conceal(INVESTIGATION_A);
    await vi.waitFor(() => expect(writes.length).toBeGreaterThan(before));
    await sync.written(INVESTIGATION_A);
    expect(sync.waitingWork(INVESTIGATION_A)).toBeDefined();
  });

  it('holds no change of a closed investigation as work to be written', async () => {
    const { sync, open } = await changed({ status: () => 'closed' });
    expect(await open()).toMatchObject({ kind: 'shown' });
    expect([sync.holdsUnsaved(), sync.waitingWork(INVESTIGATION_A)]).toEqual([false, undefined]);
  });

  it('lets go of work held for new access once it is undone', async () => {
    const { state, sync } = await changed();
    sync.keepForNewAccess(INVESTIGATION_A);
    expect(sync.waitingWork(INVESTIGATION_A)).toBeDefined();
    state.presentation.showAllHidden();
    expect(sync.waitingWork(INVESTIGATION_A)).toBeUndefined();
  });

  it('is put back on what the new access shows, and written on the version it was made on', async () => {
    const { state, sync, sent, writes, stored, open } = await changed();
    expect(await open()).toMatchObject({ kind: 'shown', activation: 'fresh' });
    expect(state.presentation.view.getState().hidden.size).toBe(1);
    expect(sync.holdsUnsaved()).toBe(false);
    await sent();
    expect(writes).toHaveLength(2);
    expect(writes[1]).toEqual({ version: stored(), hidden: [true], nodes: ['A-1'] });
  });

  it('draws nothing the new access does not answer, and leaves what the stored draft holds in it', async () => {
    const { state, sent, writes, open } = await changed({ moved: 0 });
    expect(await open()).toMatchObject({ kind: 'shown', someMissing: true });
    expect(state.loadedGraph().nodes).toEqual([]);
    await sent();
    expect(writes[1]?.nodes).toEqual(['A-1']);
  });

  it('is written on the version it was made on where the draft was saved elsewhere since, so that the server can tell the conflict', async () => {
    const { sent, writes, stored, open } = await changed({ moved: 3 });
    await open();
    await sent();
    expect(writes[1]?.version).toBe(stored());
  });

  it('waits through a read under the new access that fails, and comes back with the one that succeeds', async () => {
    let answers = true;
    const { state, sync, open } = await changed({ answers: () => answers });
    answers = false;
    expect(await open()).toMatchObject({ kind: 'failed', failure: { code: 'SOURCE_BUSY' } });
    expect(state.loadedGraph().nodes).toEqual([]);
    expect(sync.holdsUnsaved()).toBe(true);
    answers = true;
    expect(await open()).toMatchObject({ kind: 'shown' });
    expect(state.presentation.view.getState().hidden.size).toBe(1);
  });

  it('is not put on an investigation that takes no writes', async () => {
    let status: 'open' | 'closed' = 'open';
    const { state, sync, sent, writes, open } = await changed({ status: () => status });
    status = 'closed';
    expect(await open()).toMatchObject({ kind: 'shown' });
    expect(state.presentation.view.getState().hidden.size).toBe(0);
    await sent();
    expect(writes).toHaveLength(1);
    expect(sync.holdsUnsaved()).toBe(true);
  });

  it('is let go where the investigation is gone, and where the person leaves it behind on signing out', async () => {
    let gone = false;
    const first = await changed({ gone: () => gone, answers: () => !gone });
    gone = true;
    expect(await first.open()).toMatchObject({ kind: 'failed', failure: { code: 'NOT_FOUND' } });
    expect(first.sync.holdsUnsaved()).toBe(false);

    let answers = true;
    const second = await changed({ answers: () => answers });
    answers = false;
    await second.open();
    second.sync.discardSources(new Set(['source-b']));
    expect(second.sync.holdsUnsaved()).toBe(true);
    second.sync.discardSources(new Set(['source-a']));
    expect(second.sync.holdsUnsaved()).toBe(false);

    answers = true;
    const third = await changed({ answers: () => answers });
    answers = false;
    await third.open();
    third.sync.dropUnsaved();
    expect(third.sync.holdsUnsaved()).toBe(false);
  });
});
