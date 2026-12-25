import { rmSync } from 'node:fs';
import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import { LOCAL_IDENTITY, memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { contentHashOf, initialDraftDocuments } from './draft.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [{ type: 'LINKS', from: 'widget', to: 'widget' }] })), 'neburyx.yaml');
const [demo] = mapping.sources;
if (demo === undefined) throw new Error('the fixture has a source');
const { configHash } = demo;
const identityHash = identityHashOf(demo);

const ME = LOCAL_IDENTITY.principal.id;
const ID = '0192f000-0000-7000-8000-0000000000c1';
const VIEW = '0192f000-0000-7000-8000-0000000000b1';
const UNKNOWN = '0192f000-0000-7000-8000-0000000000ff';
const documents = initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' });
const path = `/v1/investigations/${ID}`;

function seeded(): MemoryAppStore {
  const store = memoryAppStore();
  store.investigations.push({ id: ID, sourceId: 'demo', sourceIdentityHash: identityHash, ownerId: ME, title: 'Widget W-1', caseRef: null, startingEntityType: 'widget', startingStableId: 'W-1', status: 'open', closedAt: null, archivedAt: null, createdAt: '2026-11-05T10:00:00.000Z', lastEditedAt: '2026-11-05T10:00:00.000Z', version: 1 });
  store.drafts.push({ id: '0192f000-0000-7000-8000-0000000000d1', version: 3, notes: 'MARKER_DRAFT_NOTE', basedOnViewId: null, mappingHash: configHash, layout: documents.layout, queryContext: documents.queryContext, investigationId: ID, contentHash: contentHashOf(documents) });
  store.namedViews.push({ id: VIEW, investigationId: ID, name: 'MARKER_VIEW', notes: 'MARKER_VIEW_NOTE', layout: documents.layout, queryContext: documents.queryContext, contentHash: contentHashOf(documents), createdAt: '2026-11-08T09:30:00.000Z', version: 1 });
  return store;
}

async function started(store: MemoryAppStore, failing: (event: AuditEvent) => boolean = () => false) {
  const events: AuditEvent[] = [];
  const sink: AuditSink = { record: (event) => (failing(event) ? Promise.reject(new Error('the audit store is down')) : (events.push(event), Promise.resolve())) };
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping, { referenceKeys: TEST_REFERENCE_KEYS }).gate, referenceKeys: TEST_REFERENCE_KEYS, seams: { ...communitySeams(), audit: sink, privilegedAudit: sink, readAudit: sink } });
  return { app, events };
}

type App = Awaited<ReturnType<typeof started>>['app'];
const matching = (version: number) => ({ 'if-match': `"${version}"` });
const save = (app: App, version = 3) => app.inject({ method: 'POST', url: `${path}/views`, headers: matching(version), payload: { name: 'MARKER_NEW_VIEW', notes: 'MARKER_NEW_NOTE' } });
const rename = (app: App, version = 1, viewId = VIEW) => app.inject({ method: 'PUT', url: `${path}/views/${viewId}`, headers: matching(version), payload: { name: 'MARKER_RENAMED' } });
const remove = (app: App, version = 1) => app.inject({ method: 'POST', url: `${path}/views/${VIEW}/delete`, headers: matching(version), payload: { note: 'MARKER_WHY' } });
const restore = (app: App, version = 3, viewId = VIEW) => app.inject({ method: 'POST', url: `${path}/views/${viewId}/restore`, headers: matching(version) });

const eventOf = (action: string, viewId: string) => ({ actorId: ME, actorRole: LOCAL_IDENTITY.principal.role, action, result: 'success', sourceId: 'demo', investigationId: ID, resourceType: 'view', resourceRef: viewId, traceId: expect.any(String) });

describe('the events of a change to a named view', () => {
  it.each([
    ['investigation.view.save', save, 201],
    ['investigation.view.rename', rename, 200],
    ['investigation.view.delete', remove, 200],
    ['investigation.view.restore', restore, 200],
  ] as const)('writes one %s event with the IDs and no name or note', async (action, call, status) => {
    const store = seeded();
    const { app, events } = await started(store);
    const response = await call(app);
    expect(response.statusCode).toBe(status);
    const viewId = action === 'investigation.view.save' ? (response.json() as { view: { id: string } }).view.id : VIEW;
    expect(events).toEqual([eventOf(action, viewId)]);
    expect(JSON.stringify(events)).not.toContain('MARKER');
    await app.close();
  });

  it.each([
    ['a save', save, 201, (store: MemoryAppStore) => store.namedViews.length, 2],
    ['a rename', rename, 200, (store: MemoryAppStore) => store.namedViews[0]?.name, 'MARKER_RENAMED'],
    ['a delete', remove, 200, (store: MemoryAppStore) => store.namedViews[0]?.deletionNote, 'MARKER_WHY'],
  ] as const)('keeps %s when the queue rejects its event', async (_name, call, status, held, expected) => {
    const store = seeded();
    const { app } = await started(store, () => true);
    expect((await call(app)).statusCode).toBe(status);
    expect(held(store)).toBe(expected);
    await app.close();
  });

  it.each([
    ['a save with a stale version', (app: App) => save(app, 2)],
    ['a rename with a stale version', (app: App) => rename(app, 2)],
    ['a rename of an unknown view', (app: App) => rename(app, 1, UNKNOWN)],
    ['a delete with a stale version', (app: App) => remove(app, 2)],
    ['a restore with a stale draft version', (app: App) => restore(app, 2)],
    ['a restore of an unknown view', (app: App) => restore(app, 3, UNKNOWN)],
  ] as const)('writes nothing for %s', async (_name, call) => {
    const { app, events } = await started(seeded());
    expect((await call(app)).statusCode).toBeGreaterThanOrEqual(400);
    expect(events).toEqual([]);
    await app.close();
  });

  it('leaves the draft as it was and answers nothing of the view when the event of a restore cannot be written', async () => {
    const store = seeded();
    const draft = JSON.stringify(store.drafts);
    const investigations = JSON.stringify(store.investigations);
    const { app, events } = await started(store, (event) => event.action === 'investigation.view.restore');
    const response = await restore(app);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(response.body).not.toContain('MARKER');
    expect(response.body).not.toContain('W-1');
    expect(JSON.stringify(store.drafts)).toBe(draft);
    expect(JSON.stringify(store.investigations)).toBe(investigations);
    expect(events).toEqual([]);
    await app.close();
  });

  it('writes no event for a rename of the investigation itself', async () => {
    const store = seeded();
    const { app, events } = await started(store);
    const response = await app.inject({ method: 'PUT', url: path, payload: { title: 'MARKER_TITLE', expectedVersion: 1 } });
    expect(response.statusCode).toBe(200);
    expect(store.investigations[0]?.title).toBe('MARKER_TITLE');
    expect(events).toEqual([]);
    await app.close();
  });

  it('writes no event for an autosave of the draft', async () => {
    const { app, events } = await started(seeded());
    const response = await app.inject({ method: 'PUT', url: `${path}/draft`, headers: matching(3), payload: { ...documents, notes: 'typed' } });
    expect(response.statusCode).toBe(200);
    expect(events).toEqual([]);
    await app.close();
  });
});
