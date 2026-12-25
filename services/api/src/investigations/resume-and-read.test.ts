import { rmSync } from 'node:fs';
import { investigationResponseSchema, openInvestigationResponseSchema, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import type { ExecuteOutcome } from '../gate/executor.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { PolicyProvider } from '../seams/seams.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { LOCAL_IDENTITY, memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { entityCalls, entityRows, plainNode } from '../testing/entity-fixtures.js';
import { TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { initialDraftDocuments } from './draft.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = parseMapping(
  fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }, { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' }], relationships: [{ type: 'LINKS', from: 'widget', to: 'gizmo' }] })),
  'neburyx.yaml',
);
const [demo] = mapping.sources;
if (demo === undefined) throw new Error('the fixture has a source');

const missingSource = (): never => { throw new Error('the mapping has no source'); };
const WIDGET = plainNode(['Widget'], { widgetId: 'W-1' });
const ME = LOCAL_IDENTITY.principal.id;
const OTHER = '0192f000-0000-7000-8000-0000000000aa';
const body = (overrides: Record<string, unknown> = {}) => ({ sourceId: 'demo', entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, caseRef: 'CASE-1', ...overrides });

function row(overrides: Partial<InvestigationRow> = {}): InvestigationRow {
  return {
    id: '0192f000-0000-7000-8000-0000000000c1',
    sourceId: 'demo',
    sourceIdentityHash: identityHashOf(demo),
    ownerId: ME,
    title: 'Widget W-1',
    caseRef: 'CASE-1',
    startingEntityType: 'widget',
    startingStableId: 'W-1',
    status: 'open',
    createdAt: '2026-11-05T10:00:00.000Z',
    lastEditedAt: '2026-11-05T10:00:00.000Z', closedAt: null, archivedAt: null,
    version: 3,
    ...overrides,
  };
}

async function started(answer: ExecuteOutcome = entityRows(WIDGET), store: MemoryAppStore = memoryAppStore(), appMapping = mapping, readAudit?: AuditSink) {
  const executor = new TestExecutor(withOnlineIndexes(mapping.sources[0] ?? (() => { throw new Error('the mapping has no source'); })(), () => Promise.resolve(answer)));
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping: appMapping, gate: testSourceGate(appMapping, { executor }).gate, ...(readAudit === undefined ? {} : { seams: { ...communitySeams(), readAudit } }) });
  return { app, store, executor };
}

/** A durable writer that keeps what it takes, and refuses the opens of investigations while told to. */
function recordedOpens() {
  const state = { down: false, opens: [] as AuditEvent[] };
  const sink: AuditSink = {
    record: async (event) => {
      if (event.action !== 'investigation.open') return;
      if (state.down) throw new Error('the audit store is down');
      state.opens.push(event);
    },
  };
  return { state, sink };
}

const asOther = (store: MemoryAppStore): MemoryAppStore => ({ ...store, localPrincipal: () => Promise.resolve({ ...LOCAL_IDENTITY.principal, id: OTHER }) });

const draftFor = (investigationId: string, id: string) => {
  const documents = initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' });
  return { id, version: 1, notes: null, basedOnViewId: null, investigationId, layout: documents.layout, queryContext: documents.queryContext, mappingHash: demo.configHash };
};

const post = (app: Awaited<ReturnType<typeof started>>['app'], payload: object) => app.inject({ method: 'POST', url: '/v1/investigations', payload });

describe('POST /v1/investigations with a case reference', () => {
  it('creates an investigation with the reference stored when none matches, and returns the same one on the next open', async () => {
    const { app, store } = await started();
    const first = await post(app, body());
    expect(first.statusCode).toBe(201);
    expect(store.investigations[0]).toMatchObject({ caseRef: 'CASE-1' });
    const second = await post(app, body());
    expect(second.statusCode).toBe(200);
    const resumed = openInvestigationResponseSchema.parse(second.json());
    expect(resumed.created).toBe(false);
    expect(resumed.investigation.id).toBe(openInvestigationResponseSchema.parse(first.json()).investigation.id);
    expect(resumed).toMatchObject({ entity: { ref: { stableId: 'W-1' } } });
    expect(store.investigations).toHaveLength(1);
    expect(store.drafts).toHaveLength(1);
    await app.close();
  });

  it.each([
    ['another user’s', { ownerId: OTHER }],
    ['a closed', { status: 'closed' as const }],
    ['an archived', { status: 'archived' as const }],
    ['one with another starting entity', { startingStableId: 'W-2' }],
    ['one with another entity type', { startingEntityType: 'gizmo' }],
    ['one with another case reference', { caseRef: 'CASE-2' }],
  ])('creates a new investigation when the match is %s', async (_name, overrides) => {
    const store = memoryAppStore();
    store.investigations.push(row(overrides));
    const { app } = await started(entityRows(WIDGET), store);
    const response = await post(app, body());
    expect(response.statusCode).toBe(201);
    expect(store.investigations).toHaveLength(2);
    expect(store.investigations[1]).toMatchObject({ caseRef: 'CASE-1', ownerId: ME });
    await app.close();
  });

  it('answers a new investigation with no note and no view, and a resumed one with the note and the view its draft holds', async () => {
    const { app, store } = await started();
    const first = openInvestigationResponseSchema.parse((await post(app, body())).json());
    expect(first.draft).toEqual({ version: 1, notes: null, basedOnViewId: null });
    const [stored] = store.drafts;
    if (stored === undefined) throw new Error('the investigation has a draft');
    const VIEW = '0192f000-0000-7000-8000-0000000000a1';
    store.drafts[0] = { ...stored, notes: 'a note', basedOnViewId: VIEW };
    const resumed = openInvestigationResponseSchema.parse((await post(app, body())).json());
    expect(resumed.draft).toEqual({ version: 1, notes: 'a note', basedOnViewId: VIEW });
    await app.close();
  });

  it('gives each of two users their own investigation back when each calls, and a user who has none a new one, without touching the others', async () => {
    const mine = row({ id: '0192f000-0000-7000-8000-0000000000c1' });
    const theirs = row({ id: '0192f000-0000-7000-8000-0000000000c2', ownerId: OTHER });
    const store = memoryAppStore();
    store.investigations.push(mine, theirs);
    store.drafts.push(draftFor(mine.id, '0192f000-0000-7000-8000-0000000000d1'), draftFor(theirs.id, '0192f000-0000-7000-8000-0000000000d2'));
    const me = await started(entityRows(WIDGET), store);
    const other = await started(entityRows(WIDGET), asOther(store));
    const first = openInvestigationResponseSchema.parse((await post(me.app, body())).json());
    const second = openInvestigationResponseSchema.parse((await post(other.app, body())).json());
    expect([first.investigation.id, second.investigation.id]).toEqual([mine.id, theirs.id]);
    expect(store.investigations).toHaveLength(2);
    expect(store.drafts).toHaveLength(2);
    const third = await post(other.app, body({ caseRef: 'CASE-3' }));
    expect(third.statusCode).toBe(201);
    expect(store.investigations.map((investigation) => investigation.ownerId)).toEqual([ME, OTHER, OTHER]);
    expect(store.investigations.slice(0, 2)).toEqual([mine, theirs]);
    await me.app.close();
    await other.app.close();
  });

  it('makes no source read, creates nothing and answers with the investigation as it is when its source now points elsewhere', async () => {
    const store = memoryAppStore();
    store.investigations.push(row({ sourceIdentityHash: 'a-hash-of-another-database' }));
    store.drafts.push(draftFor(row().id, '0192f000-0000-7000-8000-0000000000d1'));
    const { app, executor } = await started(entityRows(WIDGET), store);
    const response = await post(app, body());
    expect(response.statusCode).toBe(200);
    const answer = openInvestigationResponseSchema.parse(response.json());
    expect(answer).toMatchObject({ created: false, investigation: { sourceState: 'repointed', id: '0192f000-0000-7000-8000-0000000000c1' } });
    expect(answer).not.toHaveProperty('entity');
    expect(entityCalls(executor.calls)).toEqual([]);
    expect(store.investigations).toHaveLength(1);
    await app.close();
  });

  it('answers the investigation as it is, without a read, when the mapping that replaced its source no longer has the entity type it started with', async () => {
    const replaced = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'gadget', label: 'Gadget', stable_id: 'gadgetId' }, { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' }], relationships: [{ type: 'LINKS', from: 'gadget', to: 'gizmo' }] })), 'neburyx.yaml');
    const store = memoryAppStore();
    store.investigations.push(row({ sourceIdentityHash: 'a-hash-of-another-database' }));
    store.drafts.push(draftFor(row().id, '0192f000-0000-7000-8000-0000000000d1'));
    const { app, executor } = await started(entityRows(WIDGET), store, replaced);
    const response = await post(app, body());
    expect(response.statusCode).toBe(200);
    expect(openInvestigationResponseSchema.parse(response.json())).toMatchObject({ created: false, investigation: { sourceState: 'repointed' } });
    expect(entityCalls(executor.calls)).toEqual([]);
    expect((await post(app, body({ caseRef: 'CASE-2' }))).statusCode).toBe(400);
    expect(store.investigations).toHaveLength(1);
    await app.close();
  });

  it('records who is answered with a stored investigation of a source that now points elsewhere, and answers nothing of it when that cannot be stored', async () => {
    const { state, sink } = recordedOpens();
    const store = memoryAppStore();
    store.investigations.push(row({ sourceIdentityHash: 'a-hash-of-another-database' }));
    store.drafts.push(draftFor(row().id, '0192f000-0000-7000-8000-0000000000d1'));
    const { app } = await started(entityRows(WIDGET), store, mapping, sink);
    state.down = true;
    const refused = await post(app, body());
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toEqual({ error: expect.objectContaining({ code: 'AUDIT_UNAVAILABLE' }) });
    state.down = false;
    const answered = await post(app, body());
    expect(answered.statusCode).toBe(200);
    expect(state.opens).toEqual([{ actorId: ME, actorRole: LOCAL_IDENTITY.principal.role, action: 'investigation.open', result: 'success', sourceId: 'demo', investigationId: row().id, traceId: answered.headers['x-trace-id'] }]);
    // a new investigation is read from the source, whose event says who saw it
    expect((await post(app, body({ caseRef: 'CASE-2' }))).statusCode).toBe(201);
    expect(state.opens).toHaveLength(1);
    await app.close();
  });

  const failures: readonly (readonly [string, ExecuteOutcome, number, string])[] = [
    ['the entity is gone', entityRows(), 404, 'NOT_FOUND'],
    ['the source is down', { status: 'unavailable', reason: 'unreachable' }, 503, 'SOURCE_UNAVAILABLE'],
  ];

  it.each(failures)('answers the failure and leaves the existing investigation and its draft unchanged when %s', async (_name, answer, status, code) => {
    const store = memoryAppStore();
    store.investigations.push(row());
    const { app } = await started(answer, store);
    const before = JSON.stringify([store.investigations, store.drafts]);
    const response = await post(app, body());
    expect(response.statusCode).toBe(status);
    expect(response.json().error.code).toBe(code);
    expect(JSON.stringify([store.investigations, store.drafts])).toBe(before);
    await app.close();
  });
});

describe('GET /v1/investigations/{id}', () => {
  async function opened() {
    const parts = await started();
    const created = openInvestigationResponseSchema.parse((await post(parts.app, body())).json());
    return { ...parts, id: created.investigation.id };
  }

  it('gives nothing of an investigation whose open cannot be recorded, and records who saw it once it can', async () => {
    const { state, sink } = recordedOpens();
    const { app } = await started(entityRows(WIDGET), memoryAppStore(), mapping, sink);
    const { id } = openInvestigationResponseSchema.parse((await post(app, body())).json()).investigation;
    state.down = true;
    const refused = await app.inject({ method: 'GET', url: `/v1/investigations/${id}` });
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toEqual({ error: expect.objectContaining({ code: 'AUDIT_UNAVAILABLE' }) });
    expect(refused.headers['etag']).toBeUndefined();
    state.down = false;
    const answered = await app.inject({ method: 'GET', url: `/v1/investigations/${id}` });
    expect(answered.statusCode).toBe(200);
    expect(state.opens).toEqual([{ actorId: ME, actorRole: LOCAL_IDENTITY.principal.role, action: 'investigation.open', result: 'success', sourceId: 'demo', investigationId: id, traceId: answered.headers['x-trace-id'] }]);
    await app.close();
  });

  it('records no open of an investigation that is not there to be seen', async () => {
    const { state, sink } = recordedOpens();
    const { app } = await started(entityRows(WIDGET), memoryAppStore(), mapping, sink);
    expect((await app.inject({ method: 'GET', url: '/v1/investigations/0192f000-0000-7000-8000-0000000000ee' })).statusCode).toBe(404);
    expect(state.opens).toEqual([]);
    await app.close();
  });

  it('answers the investigation and the caller’s draft, with the version as the ETag, and reads no source', async () => {
    const { app, id, executor } = await opened();
    const before = executor.calls.length;
    const response = await app.inject({ method: 'GET', url: `/v1/investigations/${id}` });
    expect(response.statusCode).toBe(200);
    expect(response.headers['etag']).toBe('"1"');
    const answer = investigationResponseSchema.parse(response.json());
    expect(answer.investigation).toMatchObject({ id, sourceId: 'demo', caseRef: 'CASE-1', status: 'open', sourceState: 'available', startingEntity: { entityType: 'widget', stableId: 'W-1' } });
    expect(answer.draft.layout.nodes).toHaveLength(1);
    expect(answer.draft.version).toBe(1);
    expect(executor.calls.length).toBe(before);
    await app.close();
  });

  it('answers the draft as unsaved for a new investigation, and as saved with the view time while the draft equals the view it is based on', async () => {
    const { app, id, store } = await opened();
    const read = async () => investigationResponseSchema.parse((await app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json()).save;
    expect(await read()).toEqual({ state: 'unsaved', savedAt: null });
    const [stored] = store.drafts;
    if (stored === undefined) throw new Error('the investigation has a draft');
    const VIEW = '0192f000-0000-7000-8000-0000000000a1';
    store.namedViews.push({ id: VIEW, investigationId: id, name: 'A view', notes: null, layout: initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' }).layout, queryContext: initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' }).queryContext, contentHash: 'same', createdAt: '2026-11-08T09:30:00.000Z', version: 1 });
    store.drafts[0] = { ...stored, basedOnViewId: VIEW, contentHash: 'same' };
    expect(await read()).toEqual({ state: 'saved', savedAt: '2026-11-08T09:30:00.000Z' });
    store.drafts[0] = { ...stored, basedOnViewId: VIEW, contentHash: 'changed' };
    expect(await read()).toEqual({ state: 'unsaved', savedAt: null });
    store.namedViews.length = 0;
    store.drafts[0] = { ...stored, basedOnViewId: VIEW, contentHash: 'same' };
    expect(await read()).toEqual({ state: 'unsaved', savedAt: null });
    await app.close();
  });

  it('answers the note and the view the draft is based on, null for a new investigation', async () => {
    const { app, id, store } = await opened();
    const fresh = investigationResponseSchema.parse((await app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json());
    expect(fresh.draft).toMatchObject({ notes: null, basedOnViewId: null });
    const VIEW = '0192f000-0000-7000-8000-0000000000a1';
    const [stored] = store.drafts;
    if (stored === undefined) throw new Error('the investigation has a draft');
    store.drafts[0] = { ...stored, notes: 'a note', basedOnViewId: VIEW };
    const held = investigationResponseSchema.parse((await app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json());
    expect(held.draft).toMatchObject({ notes: 'a note', basedOnViewId: VIEW });
    await app.close();
  });

  it.each([
    ['an identifier that does not exist', '0192f000-0000-7000-8000-0000000000ee'],
    ['an identifier that is not a UUID', 'not-a-uuid'],
    ['a UUID with the wrong shape', '0192f000-0000-7000-8000-00000000ee'],
  ])('answers the same NOT_FOUND for %s', async (_name, id) => {
    const { app } = await opened();
    const response = await app.inject({ method: 'GET', url: `/v1/investigations/${id}` });
    expect(response.statusCode).toBe(404);
    expect(response.json().error.code).toBe('NOT_FOUND');
    await app.close();
  });

  it('answers the same NOT_FOUND for another user’s investigation', async () => {
    const store = memoryAppStore();
    const { app, id } = await (async () => {
      const parts = await started(entityRows(WIDGET), store);
      const created = openInvestigationResponseSchema.parse((await post(parts.app, body())).json());
      return { app: parts.app, id: created.investigation.id };
    })();
    const [mine] = store.investigations;
    if (mine === undefined) throw new Error('the investigation was not stored');
    store.investigations[0] = { ...mine, ownerId: OTHER };
    const missing = await app.inject({ method: 'GET', url: '/v1/investigations/0192f000-0000-7000-8000-0000000000ee' });
    const foreign = await app.inject({ method: 'GET', url: `/v1/investigations/${id}` });
    expect(foreign.statusCode).toBe(404);
    expect({ ...foreign.json().error, traceId: undefined }).toEqual({ ...missing.json().error, traceId: undefined });
    await app.close();
  });

  it('reports a source that is no longer configured as removed and one that points elsewhere as repointed, without reading either', async () => {
    const store = memoryAppStore();
    store.investigations.push(row({ id: '0192f000-0000-7000-8000-0000000000d1', sourceId: 'gone' }), row({ id: '0192f000-0000-7000-8000-0000000000d2', sourceIdentityHash: 'other-database' }));
    const initial = initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' });
    for (const [id, investigationId] of [['0192f000-0000-7000-8000-0000000000e1', '0192f000-0000-7000-8000-0000000000d1'], ['0192f000-0000-7000-8000-0000000000e2', '0192f000-0000-7000-8000-0000000000d2']] as const) {
      store.drafts.push({ id, version: 1, notes: null, basedOnViewId: null, investigationId, layout: initial.layout, queryContext: initial.queryContext, mappingHash: demo.configHash });
    }
    const { app, executor } = await started(entityRows(WIDGET), store);
    const removed = investigationResponseSchema.parse((await app.inject({ method: 'GET', url: '/v1/investigations/0192f000-0000-7000-8000-0000000000d1' })).json());
    const repointed = investigationResponseSchema.parse((await app.inject({ method: 'GET', url: '/v1/investigations/0192f000-0000-7000-8000-0000000000d2' })).json());
    expect(removed.investigation.sourceState).toBe('removed');
    expect(repointed.investigation.sourceState).toBe('repointed');
    expect(executor.calls).toEqual([]);
    await app.close();
  });

  it('answers INVALID_REQUEST for a query parameter', async () => {
    const { app, id } = await opened();
    const response = await app.inject({ method: 'GET', url: `/v1/investigations/${id}?x=1` });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
    await app.close();
  });
});

describe('GET /v1/investigations/{id} for a signed-in person and the grant on its source', () => {
  const ID = '0192f000-0000-7000-8000-0000000000c1';
  const MISSING = '0192f000-0000-7000-8000-0000000000ee';

  async function signedIn(options: { readonly granted: () => boolean; readonly policy?: PolicyProvider; readonly auditFails?: boolean }) {
    const store = memoryAppStore();
    store.investigations.push(row({ id: ID }));
    store.drafts.push(draftFor(ID, '0192f000-0000-7000-8000-0000000000d1'));
    const events: AuditEvent[] = [];
    const seams = {
      ...communitySeams(),
      policy: options.policy ?? createRolePolicy(),
      principals: { resolve: async () => ({ id: ME, displayName: 'A person', role: 'investigator' as const, grantsVersion: 1, grants: options.granted() ? [{ sourceId: 'demo', viewSensitive: false }] : [] }) },
      audit: { record: async (event: AuditEvent) => { if (options.auditFails === true) throw new Error('the store is down'); events.push(event); } },
    };
    const executor = new TestExecutor(withOnlineIndexes(demo ?? missingSource(), () => Promise.resolve(entityRows(WIDGET))));
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping, { executor }).gate, seams });
    const read = (id: string) => app.inject({ method: 'GET', url: `/v1/investigations/${id}` });
    return { app, store, events, executor, read };
  }

  it('answers it while the grant is held, and once it is removed answers as for an identifier that does not exist, with one denied event naming the source', async () => {
    let granted = true;
    const { app, events, executor, read } = await signedIn({ granted: () => granted });
    expect((await read(ID)).statusCode).toBe(200);
    granted = false;
    events.length = 0;
    const refused = await read(ID);
    const unknown = await read(MISSING);
    expect(refused.statusCode).toBe(unknown.statusCode);
    expect({ ...refused.json().error, traceId: undefined }).toEqual({ ...unknown.json().error, traceId: undefined });
    expect(refused.json().error.code).toBe('NOT_FOUND');
    expect(refused.headers['etag']).toBeUndefined();
    expect(events).toEqual([{ actorId: ME, actorRole: 'investigator', action: 'investigation.open', result: 'denied', sourceId: 'demo', traceId: refused.headers['x-trace-id'] }]);
    expect(executor.calls).toEqual([]);
    await app.close();
  });

  it('answers as if the grant were removed when the policy answers what the application cannot honor', async () => {
    const role = createRolePolicy();
    const decideSource = role.decideSource;
    if (decideSource === undefined) throw new Error('the role policy decides sources');
    const policy: PolicyProvider = { ...role, decideSource: async (request) => { const decision = await decideSource(request); return decision.allowed ? { ...decision, policyVersion: 'another' } : decision; } };
    const { app, events, read } = await signedIn({ granted: () => true, policy });
    const refused = await read(ID);
    expect(refused.statusCode).toBe(404);
    expect(events).toEqual([expect.objectContaining({ action: 'investigation.open', result: 'denied', sourceId: 'demo' })]);
    await app.close();
  });

  it('answers INTERNAL_ERROR when the policy throws and AUDIT_UNAVAILABLE when the refusal cannot be recorded, with nothing of the investigation', async () => {
    const role = createRolePolicy();
    const throwing: PolicyProvider = { ...role, decideSource: () => Promise.reject(new Error('lookup failed')) };
    for (const [options, status, code] of [[{ granted: () => true, policy: throwing }, 500, 'INTERNAL_ERROR'], [{ granted: () => false, auditFails: true }, 503, 'AUDIT_UNAVAILABLE']] as const) {
      const { app, read } = await signedIn(options);
      const answer = await read(ID);
      expect(answer.statusCode, code).toBe(status);
      expect(answer.json().error.code).toBe(code);
      expect(answer.body).not.toContain('CASE-1');
      await app.close();
    }
  });
});

describe('GET /v1/investigations/{id} and whether the caller has a saved checked list', () => {
  async function openedWith(hasSavedCheckedList?: (investigationId: string) => Promise<boolean | undefined>, store: MemoryAppStore = memoryAppStore(), logged: string[] = []) {
    const executor = new TestExecutor(withOnlineIndexes(demo, () => Promise.resolve(entityRows(WIDGET))));
    const extension = { name: 'saved-lists', routeGroups: [], ...(hasSavedCheckedList === undefined ? {} : { hasSavedCheckedList }) };
    const app = await buildApp({ webRoot, logger: createLogger({ write: (line) => void logged.push(String(line)) }), store, mapping, gate: testSourceGate(mapping, { executor }).gate, extension });
    const created = openInvestigationResponseSchema.parse((await post(app, body())).json());
    return { app, store, id: created.investigation.id };
  }
  const read = async (app: Awaited<ReturnType<typeof openedWith>>['app'], id: string) => app.inject({ method: 'GET', url: `/v1/investigations/${id}` });

  it('says so, as the extension answers it for the investigation read, and says nothing more', async () => {
    const asked: boolean[] = [];
    for (const has of [true, false]) {
      const { app, id } = await openedWith(async (investigationId) => {
        asked.push(investigationId === id);
        return has;
      });
      const response = await read(app, id);
      expect(response.statusCode).toBe(200);
      expect(investigationResponseSchema.parse(response.json()).savedCheckedList).toBe(has);
      await app.close();
    }
    expect(asked).toEqual([true, true]);
  });

  it('leaves the field out with no extension, an extension that cannot tell, or one whose store fails, which is logged, and answers the investigation all the same', async () => {
    const plain = await started();
    const id = openInvestigationResponseSchema.parse((await post(plain.app, body())).json()).investigation.id;
    const answers = [await plain.app.inject({ method: 'GET', url: `/v1/investigations/${id}` })];
    await plain.app.close();
    const warnings: number[] = [];
    for (const hook of [undefined, async () => undefined, async () => Promise.reject(new Error('down'))]) {
      const logged: string[] = [];
      const rig = await openedWith(hook, memoryAppStore(), logged);
      answers.push(await read(rig.app, rig.id));
      await rig.app.close();
      warnings.push(logged.filter((line) => line.includes('saved-list.presence_failed')).length);
    }
    expect(warnings).toEqual([0, 0, 1]);
    expect(answers.map((response) => response.statusCode)).toEqual([200, 200, 200, 200]);
    expect(answers.map((response) => 'savedCheckedList' in response.json())).toEqual([false, false, false, false]);
  });

  it('asks nothing for an investigation the caller cannot read', async () => {
    const asked: string[] = [];
    const { app, store, id } = await openedWith(async (investigationId) => {
      asked.push(investigationId);
      return true;
    });
    await app.close();
    const other = await openedWith(async (investigationId) => {
      asked.push(investigationId);
      return true;
    }, asOther(store));
    asked.length = 0;
    const response = await read(other.app, id);
    expect(response.statusCode).toBe(404);
    expect(asked).toEqual([]);
    await other.app.close();
  });
});
