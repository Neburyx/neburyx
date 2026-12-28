import type { DraftWriteRequest, DraftWriteResponse, MeResponse } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { heldAccessOf, type Bound } from '../access/held-record.js';
import { SOURCE_UNCHECKED, type ApiFailure, type ApiResult } from '../api/client.js';
import { fakeClient } from '../api/fake-client.js';
import { me } from '../test-utils.js';
import { createClientState, type ClientState } from '../state/client-state.js';
import { elementKey } from '../state/keys.js';
import type { MappedPropertySets } from '../state/presentation-state.js';
import { key, ref, result } from '../state/test-data.js';
import { AUTOSAVE_DELAY_MS, PACE_FACTOR, PACE_LIMIT_MS, createDraftSync, unsavedChangesOf, KEEPALIVE_LIMIT_BYTES, RETRY_DELAYS_MS, RETRY_STEADY_MS, STALLED_AFTER_MS, type DraftSync } from './draft-sync.js';
import { carriedOf } from './draft-document.js';
import { droppedOf } from '../investigations/dropped.js';
import { signOutHere } from '../session/sign-out.js';

const ID = '0192f000-0000-7000-8000-0000000000a1';
const OK = (version: number, notes: string | null = null): ApiResult<DraftWriteResponse> => ({ ok: true, value: { version, save: { state: 'unsaved', savedAt: null }, notes } });
const fail = (failure: ApiFailure): ApiResult<DraftWriteResponse> => ({ ok: false, failure });
const SERVER_DOWN = fail({ code: 'INTERNAL_ERROR', message: 'x', retryable: true, traceId: 't' });
const CONFLICT = fail({ code: 'CONFLICTED_VIEW_VERSION', message: 'x', retryable: false, traceId: 't' });
const REFUSED = fail({ code: 'INVALID_REQUEST', message: 'x', retryable: false, traceId: 't' });
const GONE = fail({ code: 'NOT_FOUND', message: 'x', retryable: false, traceId: 't' });

interface Write {
  readonly version: number;
  readonly body: DraftWriteRequest;
  readonly keepalive: boolean | undefined;
}

class FakePage {
  readonly handlers = new Map<string, Set<(event: Event) => void>>();
  visibilityState = 'visible';
  addEventListener(type: string, listener: (event: Event) => void): void {
    this.handlers.set(type, (this.handlers.get(type) ?? new Set()).add(listener));
  }
  removeEventListener(type: string, listener: (event: Event) => void): void {
    this.handlers.get(type)?.delete(listener);
  }
  fire(type: string, event: Event = new Event(type, { cancelable: true })): Event {
    for (const listener of [...(this.handlers.get(type) ?? [])]) listener(event);
    return event;
  }
}

function rig(answers: (call: number) => ApiResult<DraftWriteResponse> = (call) => OK(call + 1), opened = true) {
  const writes: Write[] = [];
  const page = new FakePage();
  const state: ClientState = createClientState();
  state.bindSource('demo');
  const read = result('demo', ['A']);
  state.show({ id: ID, sourceId: 'demo', record: { title: 'T', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [key('demo')], nodeRefs: read.nodes.map((n) => n.ref), edgeRefs: [] }, [{ key: key('demo'), result: read }]);
  const client = fakeClient({
    saveDraft: async (_id, version, body, options) => {
      writes.push({ version, body, keepalive: options?.keepalive });
      return answers(writes.length);
    },
  });
  const sync: DraftSync = createDraftSync({ client, state, page, document: page });
  if (opened) sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true });
  const move = (x = 1): void => state.presentation.setPosition(elementKey(ref('demo', 'type-a', 'A')), { x, y: 0 });
  return { writes, page, state, sync, move };
}

beforeEach(() => vi.useFakeTimers({ now: Date.parse('2026-11-10T10:00:00.000Z') }));
afterEach(() => vi.useRealTimers());

describe('a write answered as of no such investigation, for a signed-in person', () => {
  /** A rig whose record lists the source with no access to compare, as it does where the server can decide none. */
  function undecided(answers: (call: number) => ApiResult<DraftWriteResponse>, record: ApiResult<MeResponse> = { ok: true, value: me({ identityMode: 'user_based' }) }) {
    const made = rig(answers, false);
    (heldAccessOf(made.state) as Bound).bind(async () => record);
    made.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, basis: 'b1', writable: true });
    return made;
  }

  const UNREADABLE: ApiResult<MeResponse> = { ok: false, failure: { code: 'NETWORK_UNAVAILABLE' } };

  it.each([['lists the source with no access', undefined], ['cannot be read', UNREADABLE]])('keeps the draft and sends it again where the record %s', async (_what, record) => {
    const { writes, state, move } = undecided((call) => (call === 1 ? GONE : OK(2)), record);
    move(4);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(state.holds(ID)).toBe(true);
    await vi.advanceTimersByTimeAsync(RETRY_DELAYS_MS[0] ?? 0);
    expect(writes).toHaveLength(2);
    expect(writes[1]?.body).toEqual(writes[0]?.body);
  });

  it.each([['lists the source with no access', undefined], ['cannot be read', UNREADABLE]])('keeps one sent as the investigation is left, and fails the open that waits for it, where the record %s', async (_what, record) => {
    const { state, sync, move } = undecided(() => GONE, record);
    move(4);
    state.conceal(ID);
    await vi.advanceTimersByTimeAsync(0);
    expect(await sync.written(ID)).toEqual(SOURCE_UNCHECKED);
    expect(state.holds(ID)).toBe(true);
  });
});

describe('the first viewport of a draft that held none', () => {
  it('is the drawing\'s own: it is not written, and nothing waits to be written for it', async () => {
    const { writes, state, sync } = rig();
    state.presentation.setViewport({ zoom: 1, x: 612, y: 318 });
    expect(sync.needsSettle()).toBe(false);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(writes).toHaveLength(0);
  });

  it('is the same when the viewport comes before the draft is adopted', async () => {
    const { writes, state, sync } = rig(undefined, false);
    state.presentation.setViewport({ zoom: 1, x: 612, y: 318 });
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true });
    expect(sync.needsSettle()).toBe(false);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(writes).toHaveLength(0);
  });

  it('is written with the next change, and a later move of the viewport is written alone', async () => {
    const { writes, state, move } = rig();
    state.presentation.setViewport({ zoom: 1, x: 612, y: 318 });
    move(4);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body.layout.viewport).toEqual({ zoom: 1, x: 612, y: 318 });
    state.presentation.setViewport({ zoom: 2, x: 600, y: 300 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(2);
    expect(writes[1]?.body.layout.viewport).toEqual({ zoom: 2, x: 600, y: 300 });
  });

  it('does not hide a move of the viewport made after the draft was adopted with one, nor a change that comes first', async () => {
    const stored = rig(undefined, false);
    stored.state.presentation.setViewport({ zoom: 1, x: 10, y: 10 });
    stored.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true });
    stored.state.presentation.setViewport({ zoom: 3, x: 0, y: 0 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(stored.writes).toHaveLength(1);
    const moved = rig();
    moved.move(5);
    moved.state.presentation.setViewport({ zoom: 1, x: 612, y: 318 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(moved.writes).toHaveLength(1);
    expect(moved.writes[0]?.body.layout.viewport).toEqual({ zoom: 1, x: 612, y: 318 });
  });
});

describe('the places and the viewport the drawing gives a draft that cannot be written', () => {
  function closed(entities: readonly string[], kept: readonly string[] = []) {
    const state: ClientState = createClientState();
    state.bindSource('demo');
    const read = result('demo', [...entities]);
    state.show({ id: ID, sourceId: 'demo', record: { title: 'T', caseRef: null, status: 'closed' as const, readOnly: true, version: 1, save: { kind: 'unsaved' } }, resultKeys: [key('demo')], nodeRefs: read.nodes.map((n) => n.ref), edgeRefs: [] }, [{ key: key('demo'), result: read }]);
    const sync = createDraftSync({ client: fakeClient({}), state, page: new FakePage(), document: new FakePage() });
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true, ...(kept.length === 0 ? {} : { kept: { nodes: kept.map((id) => ({ t: 'type-a', id, pinned: false, hidden: false, groupId: null })), edges: [] } }) });
    const place = (name: string, x: number): void => state.presentation.setPositions(new Map([[elementKey(ref('demo', 'type-a', name)), { x, y: 0 }]]));
    return { state, differs: () => unsavedChangesOf(state).getState(), place };
  }

  it('are not a change when the layout places every entity at once and the fit follows', () => {
    const { state, differs } = closed(['A', 'B']);
    state.presentation.setPositions(new Map([[elementKey(ref('demo', 'type-a', 'A')), { x: 1, y: 2 }], [elementKey(ref('demo', 'type-a', 'B')), { x: 3, y: 4 }]]));
    state.presentation.setViewport({ zoom: 1, x: 5, y: 6 });
    expect(differs()).toBe(false);
  });

  it('are not a change either when the draft keeps an entity the source no longer gives back, which the layout never places', () => {
    const { state, differs } = closed(['A', 'B'], ['GONE']);
    state.presentation.setPositions(new Map([[elementKey(ref('demo', 'type-a', 'A')), { x: 1, y: 2 }], [elementKey(ref('demo', 'type-a', 'B')), { x: 3, y: 4 }]]));
    state.presentation.setViewport({ zoom: 1, x: 5, y: 6 });
    expect(differs()).toBe(false);
  });

  it('are a change when only one of several entities is placed, and when an entity moves after the layout', () => {
    const one = closed(['A', 'B']);
    one.place('A', 9);
    expect(one.differs()).toBe(true);
    const later = closed(['A', 'B']);
    later.state.presentation.setPositions(new Map([[elementKey(ref('demo', 'type-a', 'A')), { x: 1, y: 2 }], [elementKey(ref('demo', 'type-a', 'B')), { x: 3, y: 4 }]]));
    later.state.presentation.setViewport({ zoom: 1, x: 5, y: 6 });
    later.place('A', 8);
    expect(later.differs()).toBe(true);
  });
});

describe('autosave', () => {
  it('writes once, with the current version, when the delay has passed without another change, and a burst of changes is one write', async () => {
    const { writes, move } = rig();
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1);
    expect(writes).toHaveLength(0);
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS - 1);
    move(3);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.version).toBe(1);
    expect(writes[0]?.body.layout.nodes[0]).toMatchObject({ x: 3, y: 0 });
  });

  it('sends the version of the last answer in the next write', async () => {
    const { writes, move } = rig((call) => OK(call + 10));
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.map((write) => write.version)).toEqual([1, 11]);
  });

  it('sends nothing when nothing in the draft changed, and a selection or panel is not a change', async () => {
    const { writes, state } = rig();
    state.presentation.select([elementKey(ref('demo', 'type-a', 'A'))]);
    state.presentation.setLegendOpen(true);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 3);
    expect(writes).toHaveLength(0);
  });

  it('sends nothing before the draft is adopted, and nothing for one that is not writable', async () => {
    const before = rig(undefined, false);
    before.move();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(before.writes).toHaveLength(0);
    before.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: false });
    before.move(9);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(before.writes).toHaveLength(0);
  });

  it('sets the save pill from the answer', async () => {
    const { state, move } = rig(() => ({ ok: true, value: { version: 2, save: { state: 'saved', savedAt: '2026-11-10T09:42:00.000Z' }, notes: null } }));
    move();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(state.investigation.getState().record?.save).toEqual({ kind: 'saved', at: '2026-11-10T09:42:00.000Z' });
  });

  it('writes back the note it last received', async () => {
    const { writes, move, sync } = rig();
    sync.adopt(ID, { version: 1, notes: 'seen before', basedOnViewId: null, writable: true });
    move();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes[0]?.body.notes).toBe('seen before');
  });
});

describe('a write that fails', () => {
  it('keeps the changes, says it is trying again, retries after 3, 6 and 12 s and then every 30 s, and goes quiet when a retry works', async () => {
    const { writes, move, sync } = rig((call) => (call <= 5 ? SERVER_DOWN : OK(6)));
    move();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(sync.status.getState()).toEqual({ kind: 'failing', stalled: false });
    await vi.advanceTimersByTimeAsync(3000);
    expect(writes).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(6000);
    expect(writes).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(12000);
    expect(writes).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(RETRY_STEADY_MS - 1);
    expect(writes).toHaveLength(4);
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toHaveLength(5);
    await vi.advanceTimersByTimeAsync(RETRY_STEADY_MS);
    expect(writes).toHaveLength(6);
    expect(sync.status.getState()).toEqual({ kind: 'idle' });
  });

  it('retries a network error and a 429 after the longer of its step and the wait the server gave', async () => {
    const wait = fail({ code: 'RATE_LIMITED', message: 'x', retryable: true, traceId: 't', details: { retryAfterMs: 20000 } });
    const { writes, move } = rig((call) => (call === 1 ? wait : call === 2 ? fail({ code: 'NETWORK_UNAVAILABLE' }) : OK(3)));
    move();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    await vi.advanceTimersByTimeAsync(19999);
    expect(writes).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(writes).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(6000);
    expect(writes).toHaveLength(3);
  });

  it('says the changes are still not saved after two minutes of failures, and goes on trying', async () => {
    const { writes, move, sync } = rig(() => SERVER_DOWN);
    move();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    await vi.advanceTimersByTimeAsync(STALLED_AFTER_MS);
    expect(sync.status.getState()).toEqual({ kind: 'failing', stalled: true });
    const before = writes.length;
    await vi.advanceTimersByTimeAsync(RETRY_STEADY_MS);
    expect(writes.length).toBeGreaterThan(before);
  });

  it('stops retrying on a refusal, says so plainly, and writes again when the person asks', async () => {
    const { writes, move, sync } = rig((call) => (call === 1 ? REFUSED : OK(2)));
    move();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(sync.status.getState()).toEqual({ kind: 'rejected' });
    await vi.advanceTimersByTimeAsync(RETRY_STEADY_MS * 3);
    expect(writes).toHaveLength(1);
    sync.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(2);
    expect(sync.status.getState()).toEqual({ kind: 'idle' });
  });

  it('goes to the conflict state on CONFLICTED_VIEW_VERSION, writes nothing more and leaves the canvas as it is', async () => {
    const { writes, move, sync, state } = rig(() => CONFLICT);
    move(7);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(sync.status.getState()).toEqual({ kind: 'conflict' });
    move(8);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 5);
    expect(writes).toHaveLength(1);
    expect(state.presentation.view.getState().positions.get(elementKey(ref('demo', 'type-a', 'A')))).toEqual({ x: 8, y: 0 });
  });

  it('sends the basis of the read with each write, takes the next one from the answer and never counts it as a change', async () => {
    const { writes, sync, move } = rig((call) => ({ ok: true, value: { version: call + 1, save: { state: 'unsaved', savedAt: null }, notes: null, basis: `basis-${call}` } }), false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, basis: 'basis-0', writable: true });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(writes).toHaveLength(0);
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.map((write) => write.body.basis)).toEqual(['basis-0', 'basis-1']);
    expect(sync.needsSettle()).toBe(false);
  });

  it('drops what it holds and asks the page to open again when the access differs from what was read, and writes nothing more', async () => {
    const { writes, state, sync, move } = rig(() => fail({ code: 'CONFLICT', message: 'x', retryable: true, traceId: 't', details: { reason: 'read-access-changed' } }));
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(state.holds(ID)).toBe(false);
    expect(state.investigation.getState().id).toBeNull();
    // what is kept beside the workspace, such as an AI panel's text, waits for the answer
    expect(state.investigation.getState().concealed).toBe(ID);
    expect(droppedOf(state).getState()).toEqual({ id: ID, times: 1 });
    expect(sync.status.getState()).toEqual({ kind: 'idle' });
    expect(sync.needsSettle()).toBe(false);
    await vi.advanceTimersByTimeAsync(RETRY_STEADY_MS * 2);
    expect(writes).toHaveLength(1);
  });

  it('only changes its status when the state changes, never on a retry', async () => {
    const { move, sync } = rig(() => SERVER_DOWN);
    const seen: string[] = [];
    sync.status.subscribe(() => seen.push(JSON.stringify(sync.status.getState())));
    move();
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + 3000 + 6000 + 12000 + RETRY_STEADY_MS);
    expect(seen).toEqual([JSON.stringify({ kind: 'failing', stalled: false })]);
  });
});

describe('leaving the page', () => {
  it('writes at once when the page is hidden', async () => {
    const { writes, move, page } = rig();
    move();
    page.visibilityState = 'hidden';
    page.fire('visibilitychange');
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(1);
  });

  it('asks before the page is left while a change is waiting or not saved, and not otherwise', async () => {
    const { move, page } = rig();
    expect(page.fire('beforeunload').defaultPrevented).toBe(false);
    move();
    expect(page.fire('beforeunload').defaultPrevented).toBe(true);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(page.fire('beforeunload').defaultPrevented).toBe(false);
  });

  it('sends the waiting draft with keepalive when the page is left and the body is within the size the browser allows, and does not when it is larger', async () => {
    const small = rig();
    small.move();
    small.page.fire('pagehide');
    await vi.advanceTimersByTimeAsync(0);
    expect(small.writes).toHaveLength(1);
    expect(small.writes[0]?.keepalive).toBe(true);
    const large = rig();
    large.sync.adopt(ID, { version: 1, notes: 'n'.repeat(KEEPALIVE_LIMIT_BYTES + 1), basedOnViewId: null, writable: true });
    large.move();
    large.page.fire('pagehide');
    await vi.advanceTimersByTimeAsync(0);
    expect(large.writes).toHaveLength(0);
  });
});

describe('another investigation taking the place of the one shown', () => {
  it('writes the draft that was waiting once, for the investigation it belongs to', async () => {
    const { writes, move, state } = rig();
    move(5);
    const other = '0192f000-0000-7000-8000-0000000000b1';
    const read = result('demo', ['B']);
    state.show({ id: other, sourceId: 'demo', record: { title: 'U', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [key('demo', 'other')], nodeRefs: read.nodes.map((n) => n.ref), edgeRefs: [] }, [{ key: key('demo', 'other'), result: read }]);
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body.layout.nodes[0]).toMatchObject({ id: 'A', x: 5 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 3);
    expect(writes).toHaveLength(1);
  });
});

describe('the filters of a stored draft', () => {
  it('are written as they were while the mapping of the source is not known, and put on the view once it is', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    const filters = { entityTypes: ['type-a'], relTypes: [], time: null, properties: [] };
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters, writable: true });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes[0]?.body.queryContext.filters).toEqual(filters);
    state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b'], relationshipTypes: [] });
    expect(state.presentation.view.getState().typeFilter.offEntityTypes.has('type-b')).toBe(true);
  });
});

describe('the parts of a stored draft the web does not edit', () => {
  const stored = {
    layout: { schemaVersion: 1 as const, layout: 'force', nodes: [{ t: 'type-a', id: 'A', pinned: false, hidden: false, groupId: 'g1' }], edges: [], groups: [{ id: 'g1', label: 'One', by: 'manual', members: [{ t: 'type-a', id: 'A' }] }] },
    queryContext: { schemaVersion: 1 as const, loaded: { nodes: [], edges: [] }, expansions: [{ from: { t: 'type-a', id: 'A' }, relTypes: ['rel-a'], neighborTypes: [], window: null, sort: 'default', pages: 2 }], filters: { entityTypes: [], relTypes: [], time: { from: '2024-01-01' }, properties: [{ key: 'prop-x', op: 'gte', values: ['10'] }] } },
  };
  const carried = { ...carriedOf(stored, 'force', true), time: stored.queryContext.filters.time, expansions: stored.queryContext.expansions };
  const filters = { entityTypes: ['type-a'], relTypes: [], time: carried.time, properties: [] };

  it('are still in the first write after the mapping is known, and in the ones that follow a change of a type filter', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters, carried, writable: true });
    state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b'], relationshipTypes: [] });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes[0]?.body.queryContext.filters.time).toEqual(carried.time);
    expect(writes[0]?.body.queryContext.expansions).toEqual(carried.expansions);
    state.setEntityTypeOff('type-b', false);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    const last = writes[writes.length - 1]?.body.queryContext;
    expect(last?.filters.properties).toEqual([]);
    expect(last?.expansions).toEqual(carried.expansions);
  });
});

describe('a layout name of a stored draft that the web does not offer', () => {
  it('is written back until the person picks another layout, and not again when they pick the one shown at the open', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    const stored = { layout: { schemaVersion: 1 as const, layout: 'an-unoffered-layout', nodes: [], edges: [], groups: [] }, queryContext: { schemaVersion: 1 as const, loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } } };
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, carried: carriedOf(stored, state.presentation.view.getState().layout, false), writable: true });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.layout.layout).toBe('an-unoffered-layout');
    state.presentation.setLayout('radial');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.layout.layout).toBe('radial');
    state.presentation.setLayout('force');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.layout.layout).toBe('force');
  });
});

describe('the type filters of a stored draft that name a type the mapping no longer has', () => {
  it('are written back with the types left on, so the type has its saved state when the mapping has it again', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: { entityTypes: ['type-a', 'type-gone'], relTypes: ['rel-gone'], time: null, properties: [] }, writable: true });
    state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b'], relationshipTypes: ['rel-a'] });
    expect(state.presentation.view.getState().typeFilter.offEntityTypes.has('type-b')).toBe(true);
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.entityTypes).toEqual(['type-a', 'type-gone']);
    expect(writes.at(-1)?.body.queryContext.filters.relTypes).toEqual(['rel-gone']);
  });

  it('write the layout the drawing made of a draft that held none whether the mapping comes after the drawing or before it, and the filters they apply are no change', async () => {
    const late = rig(undefined, false);
    late.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: { entityTypes: ['type-a', 'type-b'], relTypes: ['rel-a'], time: null, properties: [] }, writable: true });
    late.state.presentation.setPositions(new Map([[elementKey(ref('demo', 'type-a', 'A')), { x: 5, y: 6 }]]));
    late.state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b'], relationshipTypes: ['rel-a'] });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(late.writes).toHaveLength(1);
    expect(late.writes[0]?.body.layout.nodes[0]).toMatchObject({ x: 5, y: 6 });
    const early = rig(undefined, false);
    early.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: { entityTypes: ['type-a', 'type-b'], relTypes: ['rel-a'], time: null, properties: [] }, writable: true });
    early.state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b'], relationshipTypes: ['rel-a'] });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(early.writes).toHaveLength(0);
    early.state.presentation.setPositions(new Map([[elementKey(ref('demo', 'type-a', 'A')), { x: 5, y: 6 }]]));
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(early.writes).toHaveLength(1);
    expect(early.writes[0]?.body.layout.nodes[0]).toMatchObject({ x: 5, y: 6 });
  });

  it('keep the saved list as a list when the type that was off is the one the mapping dropped, and stop keeping it once the person changes a type filter', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: { entityTypes: ['type-a', 'type-b'], relTypes: ['rel-a'], time: null, properties: [] }, writable: true });
    state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b'], relationshipTypes: ['rel-a'] });
    expect(state.presentation.view.getState().typeFilter.offEntityTypes.size).toBe(0);
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters).toMatchObject({ entityTypes: ['type-a', 'type-b'], relTypes: ['rel-a'] });
    state.setEntityTypeOff('type-b', true);
    move(4);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.entityTypes).toEqual(['type-a']);
    state.setEntityTypeOff('type-b', false);
    move(5);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.entityTypes).toEqual([]);
  });

  it('bring an entity type that was off back off when the mapping has it again', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: { entityTypes: ['type-a', 'type-b'], relTypes: [], time: null, properties: [] }, writable: true });
    state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b'], relationshipTypes: [] });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    const written = writes.at(-1)?.body.queryContext.filters;
    const again = rig(undefined, false);
    again.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: written, writable: true });
    again.state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b', 'type-gone'], relationshipTypes: [] });
    expect(again.state.presentation.view.getState().typeFilter.offEntityTypes.has('type-gone')).toBe(true);
  });

  it('bring a relationship type that was off back off when the mapping has it again', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: { entityTypes: [], relTypes: ['rel-a'], time: null, properties: [] }, writable: true });
    state.presentation.setMappedTypes({ entityTypes: ['type-a'], relationshipTypes: ['rel-a'] });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.relTypes).toEqual(['rel-a']);
    const again = rig(undefined, false);
    again.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: writes.at(-1)?.body.queryContext.filters, writable: true });
    again.state.presentation.setMappedTypes({ entityTypes: ['type-a'], relationshipTypes: ['rel-a', 'rel-gone'] });
    expect(again.state.presentation.view.getState().typeFilter.offRelationshipTypes.has('rel-gone')).toBe(true);
  });

  it('write a stored list as it was when every type in it is mapped', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: { entityTypes: ['type-a', 'type-gone'], relTypes: [], time: null, properties: [] }, writable: true });
    state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-gone'], relationshipTypes: [] });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.entityTypes).toEqual(['type-a', 'type-gone']);
  });
});

describe('a draft too large to send as the page is left', () => {
  it('is measured in bytes, so text of two-byte characters is not taken for half its size', async () => {
    const wide = rig();
    wide.sync.adopt(ID, { version: 1, notes: 'é'.repeat(KEEPALIVE_LIMIT_BYTES / 2), basedOnViewId: null, writable: true });
    wide.move();
    wide.page.fire('pagehide');
    await vi.advanceTimersByTimeAsync(0);
    expect(wide.writes).toHaveLength(0);
  });
});

describe('two tabs of one person', () => {
  it('lets the first write win and sends the second to the conflict state, with the first tab\'s draft kept', async () => {
    let stored = 1;
    const answer = (_id: string, version: number): ApiResult<DraftWriteResponse> => {
      if (version !== stored) return CONFLICT;
      stored += 1;
      return OK(stored);
    };
    const make = () => {
      const state: ClientState = createClientState();
      state.bindSource('demo');
      const read = result('demo', ['A']);
      state.show({ id: ID, sourceId: 'demo', record: { title: 'T', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [key('demo')], nodeRefs: read.nodes.map((n) => n.ref), edgeRefs: [] }, [{ key: key('demo'), result: read }]);
      const sync = createDraftSync({ client: fakeClient({ saveDraft: async (id, version) => answer(id, version) }), state, page: new FakePage(), document: new FakePage() });
      sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true });
      return { state, sync };
    };
    const first = make();
    const second = make();
    first.state.presentation.setPosition(elementKey(ref('demo', 'type-a', 'A')), { x: 1, y: 1 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    second.state.presentation.setPosition(elementKey(ref('demo', 'type-a', 'A')), { x: 2, y: 2 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(first.sync.status.getState()).toEqual({ kind: 'idle' });
    expect(second.sync.status.getState()).toEqual({ kind: 'conflict' });
    expect(stored).toBe(2);
  });
});

describe('another investigation taking the place of one whose writes were failing or in flight', () => {
  const other = '0192f000-0000-7000-8000-0000000000b1';
  const showOther = (state: ClientState): void => {
    const read = result('demo', ['B']);
    state.show({ id: other, sourceId: 'demo', record: { title: 'U', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [key('demo', 'other')], nodeRefs: read.nodes.map((n) => n.ref), edgeRefs: [] }, [{ key: key('demo', 'other'), result: read }]);
  };

  it('writes the new investigation after its delay, though the old one was failing, and clears the status', async () => {
    const { writes, move, state, sync } = rig((call) => (call <= 1 ? SERVER_DOWN : OK(call + 1)));
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(sync.status.getState().kind).toBe('failing');
    showOther(state);
    sync.adopt(other, { version: 1, notes: null, basedOnViewId: null, writable: true });
    expect(sync.status.getState()).toEqual({ kind: 'idle' });
    state.presentation.setPosition(elementKey(ref('demo', 'type-a', 'B')), { x: 4, y: 4 });
    const before = writes.length;
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.length).toBeGreaterThan(before);
    expect(writes.at(-1)?.body.layout.nodes[0]).toMatchObject({ id: 'B', x: 4 });
  });

  it('remembers a conflict on the old draft, and goes to the conflict state when it is shown again', async () => {
    const { writes, move, state, sync } = rig((call) => (call === 1 ? CONFLICT : OK(call)));
    move(2);
    showOther(state);
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(1);
    state.show({ id: ID, sourceId: 'demo', record: { title: 'T', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [key('demo')], nodeRefs: [ref('demo', 'type-a', 'A')], edgeRefs: [] }, []);
    move(3);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(writes).toHaveLength(1);
  });

  it('sends what the old investigation changed during its own write once that write is over', async () => {
    const writes: Write[] = [];
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const state: ClientState = createClientState();
    state.bindSource('demo');
    const read = result('demo', ['A']);
    state.show({ id: ID, sourceId: 'demo', record: { title: 'T', caseRef: null, status: 'open' as const, readOnly: false, version: 1, save: { kind: 'unsaved' } }, resultKeys: [key('demo')], nodeRefs: read.nodes.map((n) => n.ref), edgeRefs: [] }, [{ key: key('demo'), result: read }]);
    const client = fakeClient({
      saveDraft: async (_id, version, body) => {
        writes.push({ version, body, keepalive: undefined });
        if (writes.length === 1) await held;
        return OK(version + 1);
      },
    });
    const page = new FakePage();
    const sync = createDraftSync({ client, state, page, document: page });
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true });
    state.presentation.setPosition(elementKey(ref('demo', 'type-a', 'A')), { x: 1, y: 0 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    state.presentation.setPosition(elementKey(ref('demo', 'type-a', 'A')), { x: 2, y: 0 });
    showOther(state);
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(writes).toHaveLength(2);
    expect(writes[1]?.version).toBe(2);
    expect(writes[1]?.body.layout.nodes[0]).toMatchObject({ id: 'A', x: 2 });
  });
});


describe('settling the draft before another investigation is opened', () => {
  it('answers at once, writing nothing, when nothing is waiting', async () => {
    const { writes, sync } = rig();
    expect(sync.needsSettle()).toBe(false);
    await expect(sync.settle()).resolves.toBe(true);
    expect(writes).toHaveLength(0);
    expect(sync.leaving.getState()).toBe(false);
  });

  it('writes what is waiting without the delay, and answers when it is saved', async () => {
    const { writes, sync, move } = rig();
    move(5);
    expect(sync.needsSettle()).toBe(true);
    await expect(sync.settle()).resolves.toBe(true);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body.layout.nodes[0]).toMatchObject({ x: 5 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(writes, 'the waiting timer was cancelled, nothing is written twice').toHaveLength(1);
  });

  it('waits for a write that is already going on, then writes what changed meanwhile', async () => {
    let release: (() => void) | undefined;
    const { writes, sync, move, state } = rig();
    const slow = fakeClient({
      saveDraft: async (_id, version, body) => {
        writes.push({ version, body, keepalive: undefined });
        if (writes.length === 1) await new Promise<void>((resolve) => (release = resolve));
        return OK(writes.length + 1);
      },
    });
    sync.dispose();
    const second = createDraftSync({ client: slow, state, page: new FakePage(), document: new FakePage() });
    second.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true });
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    move(2);
    const settled = second.settle();
    release?.();
    await expect(settled).resolves.toBe(true);
    expect(writes.map((write) => write.body.layout.nodes[0]?.x)).toEqual([1, 2]);
  });

  it('holds the person when the write fails, and goes on once a retry of theirs saves it', async () => {
    let up = false;
    const { writes, sync, move } = rig(() => (up ? OK(2) : SERVER_DOWN));
    move();
    let answer: boolean | undefined;
    void sync.settle().then((leave) => (answer = leave));
    await vi.advanceTimersByTimeAsync(0);
    expect(answer, 'held').toBeUndefined();
    expect(sync.leaving.getState()).toBe(true);
    expect(sync.status.getState()).toEqual({ kind: 'failing', stalled: false });
    up = true;
    sync.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(answer).toBe(true);
    expect(sync.leaving.getState()).toBe(false);
    expect(writes.length).toBeGreaterThanOrEqual(2);
  });

  it('holds the person when the server refuses the write, since that is lost work too', async () => {
    const { sync, move } = rig(() => REFUSED);
    move();
    let answer: boolean | undefined;
    void sync.settle().then((leave) => (answer = leave));
    await vi.advanceTimersByTimeAsync(0);
    expect(answer).toBeUndefined();
    expect(sync.leaving.getState()).toBe(true);
    expect(sync.status.getState().kind).toBe('rejected');
  });

  it('goes on when the person chooses to leave, and the changes of the investigation left are tried once more where it is shown no more', async () => {
    const { sync, move } = rig(() => SERVER_DOWN);
    move();
    let answer: boolean | undefined;
    void sync.settle().then((leave) => (answer = leave));
    await vi.advanceTimersByTimeAsync(0);
    sync.leaveAnyway();
    await vi.advanceTimersByTimeAsync(0);
    expect(answer).toBe(true);
    expect(sync.leaving.getState()).toBe(false);
  });

  it('does not hold the person for a conflict: that has its own state, and the changes cannot be saved', async () => {
    const { sync, move } = rig(() => CONFLICT);
    move();
    await expect(sync.settle()).resolves.toBe(true);
    expect(sync.status.getState()).toEqual({ kind: 'conflict' });
    expect(sync.leaving.getState()).toBe(false);
  });

  it('lets go when the open is cancelled while it waits', async () => {
    const { sync, move } = rig(() => SERVER_DOWN);
    move();
    const controller = new AbortController();
    const settled = sync.settle(controller.signal);
    await vi.advanceTimersByTimeAsync(0);
    expect(sync.leaving.getState()).toBe(true);
    controller.abort();
    await expect(settled).resolves.toBe(false);
    expect(sync.leaving.getState()).toBe(false);
  });

  it('answers false at once for an open that was cancelled before it asked, and a second open takes the place of the first', async () => {
    const { sync, move } = rig(() => SERVER_DOWN);
    move();
    const cancelled = new AbortController();
    cancelled.abort();
    await expect(sync.settle(cancelled.signal)).resolves.toBe(false);
    expect(sync.leaving.getState()).toBe(false);
    const first = sync.settle();
    await vi.advanceTimersByTimeAsync(0);
    const second = sync.settle();
    await expect(first).resolves.toBe(false);
    sync.leaveAnyway();
    await expect(second).resolves.toBe(true);
  });

  it('lets the person go on when a conflict is found while they are held', async () => {
    let call = 0;
    const { sync, move } = rig(() => (++call === 1 ? SERVER_DOWN : CONFLICT));
    move();
    let answer: boolean | undefined;
    void sync.settle().then((leave) => (answer = leave));
    await vi.advanceTimersByTimeAsync(0);
    expect(sync.leaving.getState()).toBe(true);
    sync.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(answer).toBe(true);
    expect(sync.leaving.getState()).toBe(false);
    expect(sync.status.getState()).toEqual({ kind: 'conflict' });
  });

  it('does not hold the person when the writes succeed but more changes keep coming', async () => {
    const { sync, move, state } = rig();
    let x = 10;
    const busy = fakeClient({
      saveDraft: async () => {
        move(x++);
        return OK(x);
      },
    });
    sync.dispose();
    const second = createDraftSync({ client: busy, state, page: new FakePage(), document: new FakePage() });
    second.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true });
    move(1);
    await expect(second.settle()).resolves.toBe(true);
    expect(second.leaving.getState()).toBe(false);
  });
});

describe('a write refused because the draft would be too large to read again', () => {
  it('says that the latest changes are not saved', async () => {
    const why = 'There is too much here to save. Your latest changes are not saved.';
    const { move, sync } = rig(() => fail({ code: 'INVALID_REQUEST', message: why, retryable: false, traceId: 't', details: { reason: 'draft-over-read-limit' } }));
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(sync.status.getState()).toEqual({ kind: 'rejected', why });
  });

  it('is told until a save succeeds, and leaving the page asks first', async () => {
    const why = 'There is too much here to save. Your latest changes are not saved.';
    let full = true;
    const { move, sync, page } = rig((call) => (full ? fail({ code: 'INVALID_REQUEST', message: why, retryable: false, traceId: 't', details: { reason: 'draft-over-read-limit' } }) : OK(call + 1)));
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    move(2);
    expect(sync.status.getState()).toEqual({ kind: 'rejected', why });
    expect(page.fire('beforeunload').defaultPrevented).toBe(true);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(sync.status.getState()).toEqual({ kind: 'rejected', why });
    full = false;
    move(3);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(sync.status.getState()).toEqual({ kind: 'idle' });
    expect(page.fire('beforeunload').defaultPrevented).toBe(false);
  });
});

describe('a write that finds no investigation, for a signed-in person', () => {
  it('takes what is drawn off the screen and has the page ask again, since the grant may be what is gone', async () => {
    const { writes, move, state, sync } = rig(() => GONE, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, basis: 'b1', writable: true });
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(state.investigation.getState().id).toBeNull();
    expect(state.loadedGraph().nodes).toEqual([]);
    expect(state.holds(ID)).toBe(false);
    expect(droppedOf(state).getState()?.id).toBe(ID);
    expect(sync.status.getState()).toEqual({ kind: 'idle' });
  });
});

describe('a draft taken off the screen while it waited to be written', () => {
  it('is written before anything else is asked, kept while the write reaches no answer, and sent again', async () => {
    let down = true;
    const { writes, move, state, sync, page } = rig((call) => (down ? SERVER_DOWN : OK(call + 1)), false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, basis: 'b1', writable: true });
    move(1);
    state.conceal(ID);
    expect(await sync.written(ID)).toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(writes).toHaveLength(1);
    // the page asks before it is closed with the edit held
    expect(page.fire('beforeunload').defaultPrevented).toBe(true);
    down = false;
    expect(await sync.written(ID)).toBeUndefined();
    expect(writes).toHaveLength(2);
    expect(writes[1]?.body).toEqual(writes[0]?.body);
    expect(page.fire('beforeunload').defaultPrevented).toBe(false);
    expect(await sync.written(ID)).toBeUndefined();
    expect(writes).toHaveLength(2);
  });

  const signedInRig = (answers: (call: number) => ApiResult<DraftWriteResponse>) => {
    const made = rig(answers, false);
    made.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, basis: 'b1', writable: true });
    const asks = () => made.page.fire('beforeunload').defaultPrevented;
    return { ...made, asks };
  };

  it('asks before the page is closed while the write of it is on its way', async () => {
    let answer: (result: ApiResult<DraftWriteResponse>) => void = () => undefined;
    const waiting = new Promise<ApiResult<DraftWriteResponse>>((resolve) => {
      answer = resolve;
    });
    const { move, state, sync, asks } = signedInRig(() => waiting as unknown as ApiResult<DraftWriteResponse>);
    move(1);
    state.conceal(ID);
    expect(asks()).toBe(true);
    answer(OK(2));
    expect(await sync.written(ID)).toBeUndefined();
    expect(asks()).toBe(false);
  });

  it('asks before the page is closed also once another investigation is on screen, until the person says to go on without it', async () => {
    const { move, state, sync, asks } = signedInRig(() => SERVER_DOWN);
    move(1);
    state.conceal(ID);
    await sync.written(ID);
    state.bindSource('demo');
    expect(state.investigation.getState().concealed).toBeUndefined();
    expect([asks(), sync.holdsUnsaved()]).toEqual([true, true]);
    sync.dropUnsaved();
    expect([asks(), sync.holdsUnsaved()]).toEqual([false, false]);
  });

  it('tells a person who signs out of later work too, once what they were told of is written', async () => {
    let down = true;
    const { writes, move, state, sync } = signedInRig((call) => (down ? SERVER_DOWN : OK(call + 1)));
    const api = fakeClient({ signOut: async () => 'ended' as const });
    const order: string[] = [];
    const signOut = () => signOutHere({ client: api, draft: sync, principalId: 'p', atProvider: false, channel: { tell: () => undefined }, leave: () => order.push(`left after ${String(writes.length)}`) });
    move(1);
    state.conceal(ID);
    await sync.written(ID);
    expect(await signOut()).toBe('unsaved');
    down = false;
    expect(await sync.written(ID)).toBeUndefined();
    state.resume(ID);
    const before = writes.length;
    move(2);
    expect(await signOut()).toBe('left');
    expect(order).toEqual([`left after ${String(before + 1)}`]);
  });

  it.each([
    ['the investigation is discarded', (sync: DraftSync) => sync.discard(ID)],
    ['its source is one the person may no longer read', (sync: DraftSync) => sync.discardSources(new Set(['demo']))],
  ] as const)('is held no more once %s', async (_name, drop) => {
    const { move, state, sync, asks } = signedInRig(() => SERVER_DOWN);
    move(1);
    state.conceal(ID);
    await sync.written(ID);
    expect(sync.holdsUnsaved()).toBe(true);
    drop(sync);
    expect([asks(), sync.holdsUnsaved()]).toEqual([false, false]);
  });

  it('holds the person back again for a change made after they chose to go on without saving', async () => {
    const { move, state, sync, asks } = signedInRig(() => SERVER_DOWN);
    move(1);
    sync.leaveAnyway();
    move(2);
    state.conceal(ID);
    await sync.written(ID);
    expect([asks(), sync.holdsUnsaved()]).toEqual([true, true]);
  });

  it('keeps the newest of work refused as too much, also where the newer one is refused for another reason', async () => {
    const tooMuch = fail({ code: 'INVALID_REQUEST', message: 'Too much.', retryable: false, traceId: 't', details: { reason: 'draft-over-read-limit' } });
    const other = fail({ code: 'INVALID_REQUEST', message: 'No.', retryable: false, traceId: 't' });
    const { move, state, sync } = signedInRig((call) => (call === 1 ? tooMuch : other));
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    move(2);
    state.conceal(ID);
    await sync.written(ID);
    const work = sync.refusedWork(ID, state.accessOf(ID) as string, 'b1', false);
    expect(work?.layout.nodes.map((node) => node.x)).toEqual([2]);
  });

  it('writes the filters of work that is shown again, although nothing else of it differs', async () => {
    const { writes, state, sync } = signedInRig((call) => OK(call + 1));
    state.presentation.setMappedTypes({ entityTypes: ['type-a', 'type-b'], relationshipTypes: [] });
    sync.restoreRefused(ID, { version: 1, notes: null, basedOnViewId: null }, { entityTypes: ['type-a'], relTypes: [], time: null, properties: [] }, 'b1');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.map((write) => write.body.queryContext.filters.entityTypes)).toEqual([['type-a']]);
  });

  it('takes up refused work on the version of the answer, where another write moved the version and left the items', async () => {
    const tooMuch = fail({ code: 'INVALID_REQUEST', message: 'Too much.', retryable: false, traceId: 't', details: { reason: 'draft-over-read-limit' } });
    const moved = fail({ code: 'CONFLICTED_VIEW_VERSION', message: 'x', retryable: false, traceId: 't' });
    const { writes, move, state, sync } = signedInRig((call) => (call === 1 ? tooMuch : call === 2 ? moved : OK(6)));
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(sync.status.getState()).toEqual({ kind: 'conflict' });
    const work = sync.refusedWork(ID, state.accessOf(ID) as string, 'b1', false);
    expect(work?.layout.nodes.map((node) => node.x)).toEqual([2]);
    sync.restoreRefused(ID, { version: 5, notes: null, basedOnViewId: null }, { entityTypes: [], relTypes: [], time: null, properties: [] }, 'b1');
    expect(sync.status.getState()).toEqual({ kind: 'idle' });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.version).toBe(5);
  });

  it('lets go of the investigation where the write sent off the screen finds it gone, so that it opens as new', async () => {
    const { move, state, sync } = signedInRig(() => GONE);
    move(1);
    state.conceal(ID);
    expect(await sync.written(ID)).toBeUndefined();
    expect([state.holds(ID), state.investigation.getState().concealed, sync.stateOf(ID)]).toEqual([false, ID, undefined]);
  });

  it('is answered once a write that was going on has ended', async () => {
    const { writes, move, state, sync } = rig();
    move(1);
    sync.flush();
    move(2);
    state.conceal(ID);
    expect(await sync.written(ID)).toBeUndefined();
    expect(writes.map((write) => write.version)).toEqual([1, 2]);
  });

  it('keeps what is held beside it when the write is refused for other access', async () => {
    const refused = fail({ code: 'CONFLICT', message: 'x', retryable: false, traceId: 't', details: { reason: 'read-access-changed' } });
    const { move, state, sync } = rig(() => refused);
    const forgot = vi.spyOn(state, 'forget');
    move(1);
    state.conceal(ID);
    expect(await sync.written(ID)).toBeUndefined();
    expect(forgot).toHaveBeenCalledWith(ID, { keepConcealed: true });
    expect(state.investigation.getState().concealed).toBe(ID);
  });
});

describe('an investigation that was deleted in another tab', () => {
  it('says so, stops retrying, sends nothing more however the canvas changes, and does not hold the person back from leaving', async () => {
    const { writes, move, sync } = rig(() => GONE);
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(1);
    expect(sync.status.getState()).toEqual({ kind: 'deleted' });
    await vi.advanceTimersByTimeAsync(RETRY_STEADY_MS * 3);
    expect(writes).toHaveLength(1);
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(writes).toHaveLength(1);
    expect(await sync.settle()).toBe(true);
  });
});

describe('discarding the draft of a deleted investigation', () => {
  it('drops the changes that wait and sends nothing, neither on the timer nor as the investigation is left', async () => {
    const { writes, move, sync, state } = rig();
    move(1);
    sync.discard(ID);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 3);
    state.forget(ID);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(0);
  });
});


describe('the time window of a stored draft', () => {
  const adoptWith = (time: unknown, writable = true) => {
    const made = rig(undefined, false);
    const stored = { layout: { schemaVersion: 1 as const, layout: 'force', nodes: [], edges: [], groups: [] }, queryContext: { schemaVersion: 1 as const, loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time, properties: [] } } };
    made.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: stored.queryContext.filters, carried: carriedOf(stored, 'force', true), writable });
    return made;
  };
  const dated = [{ type: 'rel-a', from: 'type-a', to: 'type-a' }];
  const mapped = { entityTypes: ['type-a'], relationshipTypes: ['rel-a'], datedRelationships: dated };

  it('is put on the view once the mapping is known, and written back as it was', async () => {
    const { writes, move, state } = adoptWith({ days: 30 });
    state.presentation.setMappedTypes(mapped);
    expect(state.presentation.view.getState().typeFilter.time).toEqual({ window: { days: 30 }, rows: dated });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.time).toEqual({ days: 30 });
  });

  it('is written as dates when the person chooses dates, and as null once it is reset', async () => {
    const { writes, state } = adoptWith(null);
    state.presentation.setMappedTypes(mapped);
    state.setTimeWindow({ from: '2026-10-21', to: '2026-10-28' });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.time).toEqual({ from: '2026-10-21', to: '2026-10-28' });
    state.setTimeWindow(undefined);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.time).toBeNull();
  });

  it('is not put on the view when it is not a valid window, opens the investigation, and is written back until the person sets a window', async () => {
    const stored = { from: '2024-01-01' };
    const { writes, move, state } = adoptWith(stored);
    state.presentation.setMappedTypes(mapped);
    expect(state.presentation.view.getState().typeFilter.time).toBeUndefined();
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.time).toEqual(stored);
    state.setTimeWindow({ days: 7 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.time).toEqual({ days: 7 });
    state.setTimeWindow(undefined);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.time).toBeNull();
  });

  it('stays in the draft and filters nothing while the mapping has no dated relationship', async () => {
    const { writes, move, state } = adoptWith({ days: 7 });
    state.presentation.setMappedTypes({ entityTypes: ['type-a'], relationshipTypes: ['rel-a'] });
    expect(state.presentation.view.getState().typeFilter.time).toEqual({ window: { days: 7 }, rows: [] });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.time).toEqual({ days: 7 });
    expect(state.visibleGraph().nodes).toHaveLength(1);
  });

  it('filters a view the person may not write and writes nothing', async () => {
    const { writes, state } = adoptWith(null, false);
    state.presentation.setMappedTypes(mapped);
    state.setTimeWindow({ days: 7 });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(state.presentation.view.getState().typeFilter.time?.window).toEqual({ days: 7 });
    expect(writes).toHaveLength(0);
  });
});

describe('a change of the masking setting', () => {
  it('writes only the draft as it was before the change while the view is read again, then the draft of the view as it is, with no masking flag', async () => {
    const { writes, state, move, page } = rig();
    move(4);
    state.setMask(true);
    move(5);
    page.fire('pagehide');
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS * 2);
    expect(writes).toHaveLength(1);
    expect(writes[0]?.body.layout.nodes[0]).toMatchObject({ x: 4 });
    const held = key('demo', 'again');
    state.finishMaskRead({ key: { ...held, mask: true }, result: result('demo', ['A']), nodeRefs: [ref('demo', 'type-a', 'A')], edgeRefs: [] });
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes).toHaveLength(2);
    expect(writes[1]?.body.layout.nodes[0]).toMatchObject({ x: 5 });
    expect(JSON.stringify(writes[1]?.body)).not.toContain('mask');
  });
});

describe('the property filters of a stored draft', () => {
  const entry = (type: string, over: Record<string, unknown> = {}) => ({ on: 'entity' as const, type, key: 'score', kind: 'text' as const, op: 'in', values: ['a'], ...over });
  const linkEntry = { on: 'relationship' as const, type: 'rel-a', key: 'weight', kind: 'number' as const, op: 'between', values: [], from: '9007199254740993' };
  const properties = { entity: { 'type-a': { filterable: ['score'], kinds: {}, pii: [] }, 'type-b': { filterable: ['score'], kinds: {}, pii: [] } }, relationship: { 'rel-a': { filterable: ['weight'], kinds: { weight: 'number' as const }, pii: [] } } };
  const mapped = (over: Partial<MappedPropertySets> = {}) => ({ entityTypes: ['type-a', 'type-b'], relationshipTypes: ['rel-a'], properties: { ...properties, ...over } });
  const filtersOf = (...stored: object[]) => ({ entityTypes: [], relTypes: [], time: null, properties: stored as never });

  it('are held unchanged until the mapping is known, then applied to the view, each to its own type, and written back as the view holds them', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: filtersOf(entry('type-a'), entry('type-b', { values: ['b'] }), linkEntry), writable: true });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes[0]?.body.queryContext.filters.properties).toEqual([entry('type-a'), entry('type-b', { values: ['b'] }), linkEntry]);
    state.presentation.setMappedTypes(mapped());
    expect(state.presentation.view.getState().typeFilter.properties.map((condition) => [condition.on, condition.type, condition.op])).toEqual([['entity', 'type-a', 'in'], ['entity', 'type-b', 'in'], ['relationship', 'rel-a', 'between']]);
    move(3);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.properties).toEqual([entry('type-a'), entry('type-b', { values: ['b'] }), linkEntry]);
  });

  it('keep a filter whose type has no loaded item, and drop the next write of one the mapping no longer supports', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: filtersOf(entry('type-a'), entry('type-b', { key: 'gone' })), writable: true });
    state.presentation.setMappedTypes(mapped());
    expect(state.presentation.view.getState().typeFilter.properties).toHaveLength(1);
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.properties).toEqual([entry('type-a')]);
  });

  it('are never written for a personal-data property of their type, and a stored entry of the older shape is not written back', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: filtersOf({ key: 'score', op: 'eq', values: ['x'] }, entry('type-a')), writable: true });
    state.presentation.setMappedTypes(mapped({ entity: { ...properties.entity, 'type-a': { filterable: ['score'], kinds: {}, pii: ['score'] } } }));
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(writes.at(-1)?.body.queryContext.filters.properties).toEqual([]);
  });
});

describe('a filter on a personal-data property', () => {
  it('is never in a draft write, with masking off, and is not restored after a reload', async () => {
    const { writes, move, sync, state } = rig(undefined, false);
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, writable: true });
    const mappedSets = { entity: { 'type-a': { filterable: ['score', 'secret_a'], kinds: {}, pii: ['secret_a'] } }, relationship: {} };
    state.presentation.setMappedTypes({ entityTypes: ['type-a'], relationshipTypes: [], properties: mappedSets });
    const secret = { on: 'entity', type: 'type-a', property: 'secret_a' } as const;
    state.setPropertyCondition(secret, { ...secret, kind: 'text', op: 'in', values: ['SECRET-1'] });
    expect(state.presentation.view.getState().typeFilter.properties).toHaveLength(1);
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(JSON.stringify(writes.map((write) => write.body))).not.toContain('SECRET-1');
    expect(writes.at(-1)?.body.queryContext.filters.properties).toEqual([]);
    const reloaded = rig(undefined, false);
    reloaded.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, filters: { entityTypes: [], relTypes: [], time: null, properties: [{ on: 'entity', type: 'type-a', key: 'secret_a', kind: 'text', op: 'in', values: ['SECRET-1'] }] }, writable: true });
    reloaded.state.presentation.setMappedTypes({ entityTypes: ['type-a'], relationshipTypes: [], properties: mappedSets });
    expect(reloaded.state.presentation.view.getState().typeFilter.properties).toHaveLength(0);
  });
});

describe('the draft of a person something is hidden from', () => {
  const SHOWED_NOTHING = fail({ code: 'CONFLICTED_VIEW_VERSION', message: 'x', retryable: false, traceId: 't', details: { reason: 'read-showed-nothing' } });

  /** A rig whose writes take `took` each, over a draft adopted from a read of a person something is hidden from. */
  function paced(took: number, answers: (call: number) => ApiResult<DraftWriteResponse> = (call) => OK(call + 1), options: { readonly paced?: boolean; readonly readEmpty?: boolean; readonly rehash?: boolean } = { paced: true }) {
    const made = rig(undefined, false);
    const started: number[] = [];
    const client = fakeClient({
      saveDraft: async () => {
        started.push(Date.now());
        if (took > 0) await new Promise((resolve) => setTimeout(resolve, took));
        return answers(started.length);
      },
    });
    const state = createClientState();
    state.bindSource('demo');
    const shown = made.state.investigation.getState();
    state.show({ id: ID, sourceId: 'demo', record: shown.record as NonNullable<typeof shown.record>, resultKeys: [key('demo')], nodeRefs: [...shown.nodeRefs], edgeRefs: [] }, [{ key: key('demo'), result: result('demo', ['A']) }]);
    const page = new FakePage();
    const sync = createDraftSync({ client, state, page, document: page });
    sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, basis: 'b1', writable: true, ...options });
    const move = (x: number): void => state.presentation.setPosition(elementKey(ref('demo', 'type-a', 'A')), { x, y: 0 });
    /** One autosave of a change, run to its end. */
    const write = async (): Promise<void> => {
      move(1);
      await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS + took);
      expect(started).toHaveLength(1);
    };
    return { state, sync, page, started, move, write, asks: () => page.fire('beforeunload').defaultPrevented };
  }

  it.each([
    ['five times as long as a slow write took', 4_000, 4_000 * PACE_FACTOR],
    ['no longer than two minutes', 40_000, PACE_LIMIT_MS],
    ['no sooner than usual after a quick one', 100, AUTOSAVE_DELAY_MS],
  ])('waits %s before the next autosave', async (_name, took, wait) => {
    const { write, move, started } = paced(took);
    await write();
    move(2);
    await vi.advanceTimersByTimeAsync(wait - 1);
    expect(started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toHaveLength(2);
  });

  it('keeps the usual delay where nothing is hidden from the person', async () => {
    const { write, move, started } = paced(20_000, undefined, {});
    await write();
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(started).toHaveLength(2);
  });

  it('waits as long before a retry of a slow write that failed', async () => {
    const { write, started } = paced(10_000, () => SERVER_DOWN);
    await write();
    await vi.advanceTimersByTimeAsync(10_000 * PACE_FACTOR - 1);
    expect(started).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(started).toHaveLength(2);
  });

  it.each([
    ['Save', (made: ReturnType<typeof paced>) => made.sync.flush()],
    ['leaving the investigation', (made: ReturnType<typeof paced>) => void made.sync.settle()],
    ['hiding the page', (made: ReturnType<typeof paced>) => {
      made.page.visibilityState = 'hidden';
      made.page.fire('visibilitychange');
    }],
    ['closing the page', (made: ReturnType<typeof paced>) => void made.page.fire('pagehide')],
  ])('does not wait on %s', async (_name, act) => {
    const made = paced(20_000);
    await made.write();
    made.move(2);
    act(made);
    await vi.advanceTimersByTimeAsync(0);
    expect(made.started).toHaveLength(2);
  });

  it('holds up no other draft', async () => {
    const { state, sync, write, move, started } = paced(20_000);
    await write();
    const other = '0192f000-0000-7000-8000-0000000000b2';
    const shown = state.investigation.getState();
    state.show({ id: other, sourceId: 'demo', record: shown.record as NonNullable<typeof shown.record>, resultKeys: [key('demo')], nodeRefs: [...shown.nodeRefs], edgeRefs: [] }, [{ key: key('demo'), result: result('demo', ['A']) }]);
    sync.adopt(other, { version: 1, notes: null, basedOnViewId: null, basis: 'b1', writable: true, paced: true });
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(started).toHaveLength(2);
  });

  it('does not wait on the write a changed mapping releases', async () => {
    const { sync, write, started } = paced(20_000, undefined, { paced: true, rehash: true });
    await write();
    sync.releaseRehash(ID);
    await vi.advanceTimersByTimeAsync(0);
    expect(started).toHaveLength(2);
  });

  it('keeps the person held where a retry, while they wait to leave, finds the read showed nothing', async () => {
    const { sync, move } = paced(0, (call) => (call === 1 ? SERVER_DOWN : SHOWED_NOTHING), { paced: true, readEmpty: true });
    move(1);
    let answer: boolean | undefined;
    void sync.settle().then((leave) => (answer = leave));
    await vi.advanceTimersByTimeAsync(0);
    sync.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect([sync.status.getState().kind, sync.leaving.getState(), answer]).toEqual(['conflict', true, undefined]);
  });

  it('holds the person who leaves work made from a read that showed nothing, until they say to go on without it', async () => {
    const { sync, move, asks } = paced(0, () => SHOWED_NOTHING, { paced: true, readEmpty: true });
    move(1);
    let answer: boolean | undefined;
    void sync.settle().then((leave) => (answer = leave));
    await vi.advanceTimersByTimeAsync(0);
    expect([sync.status.getState().kind, sync.leaving.getState(), answer]).toEqual(['conflict', true, undefined]);
    expect([asks(), sync.holdsUnsaved(), sync.needsSettle()]).toEqual([true, true, true]);
    sync.retry();
    await vi.advanceTimersByTimeAsync(0);
    expect(sync.leaving.getState()).toBe(true);
    sync.leaveAnyway();
    await vi.advanceTimersByTimeAsync(0);
    expect([answer, sync.holdsUnsaved(), sync.needsSettle()]).toEqual([true, false, false]);
  });

  it('holds what is drawn after such a conflict, for when the investigation is opened again', async () => {
    const { state, sync, move } = paced(0, () => SHOWED_NOTHING, { paced: true, readEmpty: true });
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    move(2);
    const access = state.accessOf(ID) as string;
    expect(sync.refusedWork(ID, access, 'b1', false)?.layout.nodes.map((node) => node.x)).toEqual([2]);
    expect(sync.refusedWork(ID, access, 'b2', false)?.layout.nodes.map((node) => node.x)).toEqual([2]);
  });

  it('gives work back for another read that shows nothing, as after a check that ran out of time again', async () => {
    const { state, sync, move } = paced(0, () => fail({ code: 'INVALID_REQUEST', message: 'Too much.', retryable: false, traceId: 't', details: { reason: 'draft-over-read-limit' } }));
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    const access = state.accessOf(ID) as string;
    expect(sync.refusedWork(ID, access, 'b2', true)?.layout.nodes.map((node) => node.x)).toEqual([1]);
    expect(sync.refusedWork(ID, access, 'b2', false)).toBeUndefined();
    expect(sync.refusedWork(ID, 'another', 'b1', true)).toBeUndefined();
  });

  it('keeps holding work shown again when its next write is a conflict of another kind', async () => {
    const { sync, move, asks } = paced(0, (call) => (call === 1 ? SHOWED_NOTHING : CONFLICT), { paced: true, readEmpty: true });
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    sync.restoreRefused(ID, { version: 5, notes: null, basedOnViewId: null }, { entityTypes: [], relTypes: [], time: null, properties: [] }, 'b2');
    move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect([sync.status.getState().kind, sync.holdsUnsaved(), asks()]).toEqual(['conflict', true, true]);
  });

  it('lets go once what was drawn is taken back, and holds again a change made after the person went on', async () => {
    const { state, sync, move, asks } = paced(0, () => SHOWED_NOTHING, { paced: true, readEmpty: true });
    const node = elementKey(ref('demo', 'type-a', 'A'));
    state.presentation.pin([node]);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(sync.holdsUnsaved()).toBe(true);
    state.presentation.unpin([node]);
    expect([sync.holdsUnsaved(), sync.needsSettle(), asks()]).toEqual([false, false, false]);
    state.presentation.pin([node]);
    expect(sync.holdsUnsaved()).toBe(true);
    sync.leaveAnyway();
    expect(sync.holdsUnsaved()).toBe(false);
    move(2);
    expect(sync.holdsUnsaved()).toBe(true);
  });

  it('does not give work back for another read where the draft it was drawn on showed something', async () => {
    const { state, sync, move } = paced(0, () => SHOWED_NOTHING);
    move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    expect(sync.refusedWork(ID, state.accessOf(ID) as string, 'b2', false)).toBeUndefined();
  });

  it('writes held work on the version it was read at where the read is another, so that the server judges it', async () => {
    const versions: number[] = [];
    const made = rig((call) => (call === 1 ? SHOWED_NOTHING : OK(9)), false);
    made.sync.adopt(ID, { version: 1, notes: null, basedOnViewId: null, basis: 'b1', writable: true, paced: true, readEmpty: true });
    made.move(1);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    made.sync.restoreRefused(ID, { version: 5, notes: null, basedOnViewId: null }, { entityTypes: [], relTypes: [], time: null, properties: [] }, 'b2');
    made.move(2);
    await vi.advanceTimersByTimeAsync(AUTOSAVE_DELAY_MS);
    versions.push(...made.writes.map((write) => write.version));
    expect(versions).toEqual([1, 1]);
  });

  it('does not hold the person for a conflict of another kind', async () => {
    const { sync, move, asks } = paced(0, () => CONFLICT);
    move(1);
    await expect(sync.settle()).resolves.toBe(true);
    expect([sync.holdsUnsaved(), sync.needsSettle(), asks()]).toEqual([false, false, false]);
  });
});
