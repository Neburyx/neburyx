import { rmSync } from 'node:fs';
import type { AuditEvent, PolicyProvider, ResolvedPrincipal } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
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
const THEIRS = '0192f000-0000-7000-8000-0000000000c3';
const VIEW = '0192f000-0000-7000-8000-0000000000e1';

const person = (role: ResolvedPrincipal['role']): ResolvedPrincipal => ({ id: ME, displayName: 'A person', role, grantsVersion: 0, grants: [{ sourceId: 'demo', viewSensitive: false }] });

const row = (id: string, overrides: Partial<InvestigationRow> = {}): InvestigationRow => ({ id, sourceId: 'demo', sourceIdentityHash: identityHashOf(demo), ownerId: ME, title: 'Widget W-1', caseRef: null, startingEntityType: 'widget', startingStableId: 'W-1', status: 'open', closedAt: null, archivedAt: null, createdAt: '2026-11-05T10:00:00.000Z', lastEditedAt: '2026-11-05T10:00:00.000Z', version: 1, ...overrides });

async function seeded(): Promise<MemoryAppStore> {
  const store = memoryAppStore();
  const documents = initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' });
  store.investigations.push(row(ID), row(DELETED), row(THEIRS, { ownerId: OTHER }));
  store.drafts.push({ id: '0192f000-0000-7000-8000-0000000000d1', version: 1, notes: null, basedOnViewId: null, mappingHash: demo.configHash, layout: documents.layout, queryContext: documents.queryContext, investigationId: ID, contentHash: contentHashOf(documents) });
  store.drafts.push({ id: '0192f000-0000-7000-8000-0000000000d2', version: 1, notes: null, basedOnViewId: null, mappingHash: demo.configHash, layout: documents.layout, queryContext: documents.queryContext, investigationId: DELETED, contentHash: contentHashOf(documents) });
  store.namedViews.push({ id: VIEW, investigationId: ID, name: 'Earlier look', notes: null, layout: documents.layout, queryContext: documents.queryContext, contentHash: contentHashOf(documents), mappingHash: demo.configHash, createdAt: '2026-11-05T10:00:00.000Z', version: 1 });
  await store.deleteInvestigation({ investigationId: DELETED, ownerId: ME, expectedVersion: 1, retentionDays: async () => 36_500, beforeCommit: async () => undefined });
  return store;
}

const match = { 'if-match': '"1"' };
const CHANGES = [
  ['writes the draft of', ID, { method: 'PUT', url: `/v1/investigations/${ID}/draft`, headers: match, payload: { notes: 'changed', layout: initialDraftDocuments({ entityType: 'widget', stableId: 'W-2' }).layout, queryContext: initialDraftDocuments({ entityType: 'widget', stableId: 'W-2' }).queryContext } }],
  ['renames', ID, { method: 'PUT', url: `/v1/investigations/${ID}`, payload: { title: 'Another title', expectedVersion: 1 } }],
  ['closes', ID, { method: 'POST', url: `/v1/investigations/${ID}/status`, payload: { status: 'closed', expectedVersion: 1 } }],
  ['deletes', ID, { method: 'DELETE', url: `/v1/investigations/${ID}`, headers: match }],
  ['restores a deleted', DELETED, { method: 'POST', url: `/v1/investigations/${DELETED}/restore`, payload: { expectedVersion: 2 } }],
  ['saves a view of', ID, { method: 'POST', url: `/v1/investigations/${ID}/views`, headers: match, payload: { name: 'First look', notes: null } }],
  ['renames a view of', ID, { method: 'PUT', url: `/v1/investigations/${ID}/views/${VIEW}`, headers: match, payload: { name: 'Second look' } }],
  ['deletes a view of', ID, { method: 'POST', url: `/v1/investigations/${ID}/views/${VIEW}/delete`, headers: match, payload: {} }],
  ['restores a view of', ID, { method: 'POST', url: `/v1/investigations/${ID}/views/${VIEW}/restore`, headers: match }],
] as const;

async function started(options: { readonly role?: ResolvedPrincipal['role']; readonly policy?: PolicyProvider; readonly auditFails?: boolean } = {}) {
  const events: AuditEvent[] = [];
  const store = await seeded();
  const seams = {
    ...communitySeams(),
    policy: options.policy ?? createRolePolicy(),
    principals: { resolve: async () => person(options.role === undefined ? 'viewer' : options.role) },
    audit: { record: async (event: AuditEvent) => { events.push(event); if (options.auditFails === true) throw new Error('the store is down'); } },
  };
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping).gate, seams });
  const held = () => JSON.stringify([store.investigations, store.drafts, store.namedViews]);
  return { app, store, events, held };
}

describe.each(CHANGES)('a request that %s an investigation', (_name, _id, request) => {
  it('is refused for a Viewer, changes nothing and records it', async () => {
    const { app, events, held } = await started();
    const before = held();
    const response = await app.inject(request);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'ACCESS_DENIED' } });
    expect(held()).toBe(before);
    expect(events).toEqual([{ actorId: ME, actorRole: 'viewer', action: 'access.denied', result: 'denied', sourceId: 'demo', traceId: response.headers['x-trace-id'] }]);
    await app.close();
  });

  it('is refused and changes nothing when the event cannot be written, when the person has no role and when the policy cannot answer', async () => {
    const unable: PolicyProvider = { ...createRolePolicy(), decidePerson: () => Promise.reject(new Error('lookup failed')) };
    for (const [options, status] of [[{ auditFails: true }, 403], [{ role: null }, 403], [{ policy: unable, role: 'investigator' }, 500]] as const) {
      const { app, held } = await started(options);
      const before = held();
      expect((await app.inject(request)).statusCode).toBe(status);
      expect(held()).toBe(before);
      await app.close();
    }
  });

  it('is made for an Investigator', async () => {
    const { app, events, held } = await started({ role: 'investigator' });
    const before = held();
    // a signed-in person's draft save says which read of the draft it was made from
    const basis = request.url.endsWith('/draft') ? (await app.inject({ method: 'GET', url: `/v1/investigations/${ID}` })).json<{ basis: string }>().basis : undefined;
    const response = await app.inject(basis === undefined || !('payload' in request) ? request : { ...request, payload: { ...request.payload, basis } });
    expect(response.statusCode, response.body).toBeLessThan(300);
    expect(held()).not.toBe(before);
    expect(events.filter((event) => event.action === 'access.denied')).toEqual([]);
    await app.close();
  });
});

describe('what a Viewer may still read', () => {
  it.each([`/v1/investigations/${ID}`, `/v1/investigations/${ID}/views`, '/v1/investigations', '/v1/views'])('answers %s', async (url) => {
    const { app } = await started();
    expect((await app.inject({ url })).statusCode).toBe(200);
    await app.close();
  });

  it('reads another person’s investigation as one that is not there, and names no source when refusing to change it', async () => {
    const { app, events } = await started();
    expect((await app.inject({ url: `/v1/investigations/${THEIRS}` })).statusCode).toBe(404);
    expect((await app.inject({ method: 'PUT', url: `/v1/investigations/${THEIRS}`, payload: { title: 'Mine', expectedVersion: 1 } })).statusCode).toBe(403);
    expect(events.at(-1)).not.toHaveProperty('sourceId');
    await app.close();
  });
});
