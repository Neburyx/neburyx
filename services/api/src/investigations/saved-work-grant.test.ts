import { rmSync } from 'node:fs';
import type { AuditEvent, ExtensionRequest, ProfileExtension, ResolvedPrincipal } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import type { PolicyProvider } from '../seams/seams.js';
import { memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { DELETED_INVESTIGATION_ROUTES } from './deleted-routes.js';
import { contentHashOf, initialDraftDocuments } from './draft.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [{ type: 'LINKS', from: 'widget', to: 'widget' }] })), 'neburyx.yaml');
const [demo] = mapping.sources;
if (demo === undefined) throw new Error('the fixture has a source');

const ME = '0192f000-0000-7000-8000-000000000009';
const OTHER = '0192f000-0000-7000-8000-0000000000aa';
const ID = '0192f000-0000-7000-8000-0000000000c1';
const DELETED = '0192f000-0000-7000-8000-0000000000c2';
const UNKNOWN = '0192f000-0000-7000-8000-0000000000ee';
const VIEW = '0192f000-0000-7000-8000-0000000000e1';

const row = (id: string, overrides: Partial<InvestigationRow> = {}): InvestigationRow => ({ id, sourceId: 'demo', sourceIdentityHash: identityHashOf(demo), ownerId: ME, title: 'Widget W-1', caseRef: 'CASE-1', startingEntityType: 'widget', startingStableId: 'W-1', status: 'open', closedAt: null, archivedAt: null, createdAt: '2026-11-05T10:00:00.000Z', lastEditedAt: '2026-11-05T10:00:00.000Z', version: 1, ...overrides });

async function seeded(overrides: Partial<InvestigationRow>): Promise<MemoryAppStore> {
  const store = memoryAppStore();
  const documents = initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' });
  store.investigations.push(row(ID, overrides), row(DELETED, overrides));
  for (const [draft, investigationId] of [['0192f000-0000-7000-8000-0000000000d1', ID], ['0192f000-0000-7000-8000-0000000000d2', DELETED]] as const) {
    store.drafts.push({ id: draft, version: 1, notes: 'a private note', basedOnViewId: null, mappingHash: demo?.configHash ?? '', layout: documents.layout, queryContext: documents.queryContext, investigationId, contentHash: contentHashOf(documents) });
  }
  store.namedViews.push({ id: VIEW, investigationId: ID, name: 'Earlier look', notes: null, layout: documents.layout, queryContext: documents.queryContext, contentHash: contentHashOf(documents), mappingHash: demo?.configHash ?? '', createdAt: '2026-11-05T10:00:00.000Z', version: 1 });
  await store.deleteInvestigation({ investigationId: DELETED, ownerId: ME, expectedVersion: overrides.version ?? 1, retentionDays: async () => 36_500, beforeCommit: async () => undefined });
  return store;
}

interface Request {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly url: string;
  readonly headers?: Readonly<Record<string, string>>;
  readonly payload?: object;
}

const match = { 'if-match': '"1"' };
const documents = initialDraftDocuments({ entityType: 'widget', stableId: 'W-2' });

/** One valid request of each route of a saved investigation or a view of one, keyed as the routes are listed. */
const CASES: Readonly<Record<string, (id: string) => Request>> = {
  'GET /v1/investigations/:id': (id) => ({ method: 'GET', url: `/v1/investigations/${id}` }),
  'PUT /v1/investigations/:id': (id) => ({ method: 'PUT', url: `/v1/investigations/${id}`, payload: { title: 'Another title', expectedVersion: 1 } }),
  'DELETE /v1/investigations/:id': (id) => ({ method: 'DELETE', url: `/v1/investigations/${id}`, headers: match }),
  'PUT /v1/investigations/:id/draft': (id) => ({ method: 'PUT', url: `/v1/investigations/${id}/draft`, headers: match, payload: { notes: 'changed', layout: documents.layout, queryContext: documents.queryContext } }),
  'POST /v1/investigations/:id/status': (id) => ({ method: 'POST', url: `/v1/investigations/${id}/status`, payload: { status: 'closed', expectedVersion: 1 } }),
  'POST /v1/investigations/:id/restore': (id) => ({ method: 'POST', url: `/v1/investigations/${id === ID ? DELETED : id}/restore`, payload: { expectedVersion: 2 } }),
  'GET /v1/investigations/:id/views': (id) => ({ method: 'GET', url: `/v1/investigations/${id}/views` }),
  'POST /v1/investigations/:id/views': (id) => ({ method: 'POST', url: `/v1/investigations/${id}/views`, headers: match, payload: { name: 'First look', notes: null } }),
  'PUT /v1/investigations/:id/views/:viewId': (id) => ({ method: 'PUT', url: `/v1/investigations/${id}/views/${VIEW}`, headers: match, payload: { name: 'Second look' } }),
  'POST /v1/investigations/:id/views/:viewId/restore': (id) => ({ method: 'POST', url: `/v1/investigations/${id}/views/${VIEW}/restore`, headers: match }),
  'POST /v1/investigations/:id/views/:viewId/delete': (id) => ({ method: 'POST', url: `/v1/investigations/${id}/views/${VIEW}/delete`, headers: match, payload: {} }),
};

const person = (role: ResolvedPrincipal['role'], granted: boolean): ResolvedPrincipal => ({ id: ME, displayName: 'A person', role, grantsVersion: 1, grants: granted ? [{ sourceId: 'demo', viewSensitive: false }] : [] });

interface Options {
  readonly granted?: boolean;
  readonly role?: ResolvedPrincipal['role'];
  readonly policy?: PolicyProvider;
  readonly auditFails?: boolean;
  readonly stored?: Partial<InvestigationRow>;
  readonly extension?: ProfileExtension;
}

async function started(options: Options = {}) {
  const events: AuditEvent[] = [];
  const store = await seeded(options.stored ?? {});
  const record = async (event: AuditEvent): Promise<void> => {
    if (options.auditFails === true) throw new Error('the store is down');
    events.push(event);
  };
  const seams = { ...communitySeams(), policy: options.policy ?? createRolePolicy(), principals: { resolve: async () => person(options.role === undefined ? 'investigator' : options.role, options.granted ?? false) }, audit: { record } };
  const app = await buildApp({ ...(options.extension === undefined ? {} : { extension: options.extension }), webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping).gate, seams });
  const held = () => JSON.stringify([store.investigations, store.drafts, store.namedViews]);
  return { app, events, held };
}

const bodyOf = (answer: { json(): { error: object } }) => ({ ...answer.json().error, traceId: undefined });

it('has a case for every route of a saved investigation that reads or changes one', () => {
  const own = Object.entries(DELETED_INVESTIGATION_ROUTES).filter(([, reach]) => reach !== 'unavailable' && reach !== 'oversight').map(([route]) => route);
  expect(Object.keys(CASES).sort()).toEqual(own.sort());
});

describe.each(Object.entries(CASES))('%s and the grant on the source', (_route, request) => {
  it('answers a person who lost the grant as it answers an identifier that does not exist, changes nothing and records one refusal', async () => {
    const { app, events, held } = await started();
    const before = held();
    const refused = await app.inject(request(ID));
    expect(refused.statusCode, refused.body).toBe(404);
    expect(events).toEqual([{ actorId: ME, actorRole: 'investigator', action: 'investigation.open', result: 'denied', sourceId: 'demo', traceId: refused.headers['x-trace-id'] }]);
    events.length = 0;
    const unknown = await app.inject(request(UNKNOWN));
    expect(unknown.statusCode).toBe(404);
    expect(bodyOf(refused)).toEqual(bodyOf(unknown));
    expect(events).toEqual([]);
    expect(held()).toBe(before);
    await app.close();
  });

  it('asks the grant before the source state, the read-only status and the version', async () => {
    for (const stored of [{ sourceIdentityHash: 'another database' }, { status: 'closed' as const }, { version: 7 }]) {
      const { app, held } = await started({ stored });
      const before = held();
      const answer = await app.inject(request(ID));
      expect(answer.statusCode, JSON.stringify(stored)).toBe(404);
      expect(held()).toBe(before);
      await app.close();
    }
  });

  it('asks nothing of a person the policy cannot decide for, and sends nothing when the refusal cannot be recorded', async () => {
    const role = createRolePolicy();
    const unreadable: PolicyProvider = { ...role, decideSource: async () => ({ allowed: true }) as never };
    const throwing: PolicyProvider = { ...role, decideSource: () => Promise.reject(new Error('lookup failed')) };
    for (const [options, status] of [[{ granted: true, policy: unreadable }, 404], [{ granted: true, policy: throwing }, 500], [{ auditFails: true }, 503]] as const) {
      const { app, held } = await started(options);
      const before = held();
      const answer = await app.inject(request(ID));
      expect(answer.statusCode, answer.body).toBe(status);
      expect(answer.body).not.toContain('CASE-1');
      expect(answer.body).not.toContain('a private note');
      expect(held()).toBe(before);
      await app.close();
    }
  });

  it('refuses the route’s permission first, as before', async () => {
    const { app, events } = await started({ role: null });
    const answer = await app.inject(request(ID));
    expect(answer.statusCode).toBe(403);
    expect(events.map((event) => event.action)).not.toContain('investigation.open');
    await app.close();
  });

  it('answers another person’s investigation as unknown, without asking the grant', async () => {
    const { app, events } = await started({ granted: true, stored: { ownerId: OTHER } });
    expect((await app.inject(request(ID))).statusCode).toBe(404);
    expect(events.map((event) => event.action)).not.toContain('investigation.open');
    await app.close();
  });
});

describe.each(Object.entries(CASES))('%s on another person’s investigation, asked by a person without the grant', (_route, request) => {
  it('answers as for an identifier that does not exist, and records no refusal on the source', async () => {
    const { app, events, held } = await started({ granted: false, stored: { ownerId: OTHER } });
    const before = held();
    const theirs = await app.inject(request(ID));
    const unknown = await app.inject(request(UNKNOWN));
    expect([theirs.statusCode, bodyOf(theirs)]).toEqual([404, bodyOf(unknown)]);
    expect(events).toEqual([]);
    expect(held()).toBe(before);
    await app.close();
  });
});

type NotesCall = (notes: NonNullable<ExtensionRequest['aiNotes']>, investigationId: string) => Promise<unknown>;

/** The AI notes are reached by an extension only; each call of them is a route of this one. */
const NOTES_CALLS: Readonly<Record<string, NotesCall>> = {
  append: (notes, investigationId) => notes.append({ investigationId, expectedVersion: 1, entry: { tokenId: 'note-1', sentences: [], inputRefs: [] }, maxRefs: 10 }),
  check: (notes, investigationId) => notes.canWrite(investigationId),
  read: (notes, investigationId) => notes.read(investigationId),
};

const notesRoutes: ProfileExtension = {
  name: 'probe',
  routeGroups: [{
    routes: Object.entries(NOTES_CALLS).map(([name, call]) => ({
      url: `/v1/probe/${name}` as const,
      method: 'POST' as const,
      permission: 'principal' as const,
      responseSchema: z.unknown(),
      handler: async (request: ExtensionRequest) => call(request.aiNotes ?? (() => { throw new Error('the request has no notes'); })(), ID),
    })),
  }],
};

const EVERY_CALL: Readonly<Record<string, (id: string) => Request>> = {
  ...CASES,
  ...Object.fromEntries(Object.keys(NOTES_CALLS).map((name) => [`AI notes ${name}`, (): Request => ({ method: 'POST', url: `/v1/probe/${name}`, payload: {} })])),
};

describe.each(Object.entries(EVERY_CALL))('%s of a source that is no longer configured, asked without a grant on it', (_route, request) => {
  it('is answered as unknown, changes nothing and records one refusal on that source', async () => {
    const { app, events, held } = await started({ granted: true, stored: { sourceId: 'removed' }, extension: notesRoutes });
    const before = held();
    const refused = await app.inject(request(ID));
    expect(refused.statusCode, refused.body).toBe(404);
    expect(events).toEqual([{ actorId: ME, actorRole: 'investigator', action: 'investigation.open', result: 'denied', sourceId: 'removed', traceId: refused.headers['x-trace-id'] }]);
    expect(held()).toBe(before);
    await app.close();
  });
});
