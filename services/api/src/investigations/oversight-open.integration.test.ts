import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { createRolePolicy } from '@neburyx/ee-policy';
import { oversightOpenResponseSchema } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createAppStore, type AppStore } from '../app-store.js';
import { uuidv7 } from '../identity/uuid.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Principal, Seams } from '../seams/seams.js';
import { runCli } from '../testing/cli.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { rows } from '../testing/database.js';
import { TestExecutor, rowsOf } from '../testing/gate.js';
import { ruleDigestForTest } from '../testing/hidden-types-fixtures.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { testSourceGate } from '../testing/source-gate.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { webRoot } from '../testing/start-api.js';
import { initialDraftDocuments } from './draft.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const entities = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', title: '{holder}', pii: [{ property: 'holder', class: 'name' }], filterable: ['grade'] },
  { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId' },
];
const relationships = [{ type: 'LINKS', from: 'widget', to: 'gadget' }];
const sourceOf = (id: string) => baseSource({ id, uri: `neo4j+s://${id}.example.test:7687`, entities, relationships });
const sources = ['demo', 'secret'].map(sourceOf);
const mapping = parseMapping(fileOf(...sources), 'neburyx.yaml');
const withRetired = parseMapping(fileOf(...sources, sourceOf('retired')), 'neburyx.yaml');
const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['LINKS']), ruleDigestOf: ruleDigestForTest });

let postgres: TestPostgres;
const stores: AppStore[] = [];

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await postgres.stop();
  rmSync(webRoot, { recursive: true, force: true });
});

async function running({ restricted = [] }: { readonly restricted?: readonly string[] } = {}) {
  const database = await postgres.newDatabase();
  expect((await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done).code).toBe(0);
  const opened = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  // the application closes its store when it closes, and the pool can be ended only once
  let closing: Promise<void> | undefined;
  const store: AppStore = { ...opened, close: () => (closing ??= opened.close()) };
  stores.push(store);
  await store.initialize();
  await store.syncSources(withRetired.sources);
  await store.syncSources(mapping.sources);
  let adminId = '';
  const events: AuditEvent[] = [];
  const principal = (): Principal => ({ id: adminId, displayName: 'A name held by the session', role: 'administrator', grantsVersion: 1, grants: ['demo', 'retired'].map((sourceId) => ({ sourceId, viewSensitive: true })) });
  const roles = createRolePolicy();
  const policy: Seams['policy'] = {
    ...roles,
    decideSource: async (request) => {
      const decision = await roles.decideSource?.(request);
      if (decision === undefined) throw new Error('the role policy decides sources');
      return decision.allowed && restricted.length > 0 ? { ...decision, restrictedEntityTypes: [...restricted] } : decision;
    },
  };
  const seams: Seams = {
    ...communitySeams(),
    policy,
    principals: { resolve: () => Promise.resolve(principal()) },
    readAudit: { record: (event) => Promise.resolve(void events.push(event)) },
  };
  const source = mapping.sources[0];
  if (source === undefined) throw new Error('the mapping has a source');
  // a batched read answers a row for each reference it holds, with the position of the reference in the list
  const executor = new TestExecutor(withOnlineIndexes(source, (call) => {
    const refs = call.parameters['refs'];
    if (call.templateId !== 'entity-load-many' || !Array.isArray(refs)) return Promise.resolve(rowsOf(0));
    return Promise.resolve({ status: 'rows', rows: refs.map((_ref, i) => ({ i, dup: false, n: plainNode(['Gadget'], { gadgetId: 'gadget-one' }) })) });
  }));
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, declaredTypesOf, gate: testSourceGate(mapping, { executor, seams, declaredTypesOf }).gate });
  const [admin] = await rows(database.ownerUrl, `SELECT id FROM users WHERE issuer = 'local'`);
  adminId = String(admin?.['id']);
  const otherId = uuidv7();
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'issuer', 'second', 'Maya Chen')`, [otherId]);

  const documentsOf = (stableId: string) => initialDraftDocuments({ entityType: 'widget', stableId });
  async function add(sourceId: string, documents = documentsOf('in-the-draft')): Promise<string> {
    const id = uuidv7();
    const source = withRetired.sources.find((candidate) => candidate.id === sourceId);
    if (source === undefined) throw new Error(`no source ${sourceId}`);
    await store.createInvestigation({ id, sourceId, sourceIdentityHash: identityHashOf(source), ownerId: otherId, title: 'Widget W-1', caseRef: 'REF-1', startingEntityType: 'widget', startingStableId: 'W-1', draft: { id: uuidv7(), ...documents, mappingHash: source.configHash, contentHash: 'c1', nodeCount: 1, edgeCount: 0, countsPolicyVersion: 'none' } });
    return id;
  }
  async function view(investigationId: string, stableId: string, createdAt: string, deletedAt: string | null = null): Promise<void> {
    const documents = documentsOf(stableId);
    await rows(
      database.ownerUrl,
      `INSERT INTO saved_views (id, investigation_id, kind, name, notes, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, created_at, deleted_at, deleted_by)
       VALUES ($1, $2, 'named', 'A name nobody else sees', 'a note nobody else sees', $3, $4, $5, 'c2', 1, 0, 'none', $6, $7, $8, $9)`,
      [uuidv7(), investigationId, JSON.stringify(documents.layout), JSON.stringify(documents.queryContext), mapping.sources[0]?.configHash, otherId, createdAt, deletedAt, deletedAt === null ? null : otherId],
    );
  }
  const get = async (id: string) => {
    const response = await app.inject({ method: 'GET', url: `/v1/investigations/${id}/oversight` });
    return { status: response.statusCode, text: response.body };
  };
  const shownOf = async (id: string) => {
    const answer = await get(id);
    expect(answer.status, answer.text).toBe(200);
    return oversightOpenResponseSchema.parse(JSON.parse(answer.text));
  };
  const stored = () => Promise.all([rows(database.ownerUrl, 'SELECT * FROM investigations ORDER BY id'), rows(database.ownerUrl, 'SELECT * FROM saved_views ORDER BY id')]);
  return { database, app, events, executor, adminId, otherId, add, view, get, shownOf, stored };
}

describe('the oversight open against Postgres', () => {
  it('shows the newest named view that is not deleted, else the draft, with the owner named from the users, and writes nothing', async () => {
    const { app, events, adminId, otherId, add, view, get, shownOf, stored } = await running();
    const id = await add('demo');
    /** The entities of both documents of the answer, which name the draft or view they were taken from. */
    const takenFrom = async () => {
      const { layout, queryContext } = await shownOf(id);
      return [layout.nodes.map((node) => node.id), queryContext.loaded.nodes.map((node) => node.id)];
    };
    const only = (stableId: string) => [[stableId], [stableId]];
    expect(await takenFrom()).toEqual(only('in-the-draft'));
    await view(id, 'older', '2026-11-06T10:00:00Z');
    await view(id, 'deleted', '2026-11-08T10:00:00Z', '2026-11-09T10:00:00Z');
    expect(await takenFrom()).toEqual(only('older'));
    await view(id, 'newer', '2026-11-07T10:00:00Z');
    const before = await stored();
    const shown = await shownOf(id);
    expect(await takenFrom()).toEqual(only('newer'));
    expect(shown.investigation).toMatchObject({ id, access: 'oversight', owner: { name: 'Maya Chen' }, caseRef: 'REF-1' });
    expect((await get(id)).text).not.toMatch(/nobody else sees/);
    expect(await stored()).toEqual(before);
    expect(events.at(-1)).toMatchObject({ actorId: adminId, action: 'investigation.open.oversight', result: 'success', sourceId: 'demo', investigationId: id, resourceRef: otherId });
    await app.close();
  });

  it('answers a deleted investigation and one on a source without a grant as it answers an unknown ID, records each and changes nothing', async () => {
    const { database, app, events, add, get, stored } = await running();
    const deleted = await add('demo');
    await rows(database.ownerUrl, `UPDATE investigations SET deleted_at = now(), purge_after = now() + interval '30 days' WHERE id = $1`, [deleted]);
    const ungranted = await add('secret');
    const before = await stored();
    const errorOf = async (id: string) => {
      const answer = await get(id);
      const { error } = JSON.parse(answer.text) as { error: Record<string, unknown> };
      return { status: answer.status, error: { ...error, traceId: undefined } };
    };
    const unknown = await errorOf(uuidv7());
    expect(unknown.status).toBe(404);
    expect([await errorOf(deleted), await errorOf(ungranted)]).toEqual([unknown, unknown]);
    expect(await stored()).toEqual(before);
    expect(events.map(({ action, result, sourceId }) => [action, result, sourceId])).toEqual([
      ['investigation.open.oversight', 'refused', undefined],
      ['investigation.open.oversight', 'refused', undefined],
      ['investigation.open.oversight', 'denied', 'secret'],
    ]);
    await app.close();
  });
});

/** A saved view of one widget and one gadget, with the filters, an expansion from the widget and a filter on the widget's personal data. */
function fullDocuments(): ReturnType<typeof initialDraftDocuments> {
  const documents = initialDraftDocuments({ entityType: 'widget', stableId: 'W-77' });
  const gadget = { t: 'gadget', id: 'gadget-one' };
  return {
    layout: { ...documents.layout, nodes: [...documents.layout.nodes, { ...gadget, pinned: false, hidden: false, groupId: null }] },
    queryContext: {
      ...documents.queryContext,
      loaded: { nodes: [{ t: 'widget', id: 'W-77' }, gadget], edges: [{ t: 'LINKS', from: { t: 'widget', id: 'W-77' }, to: gadget, id: 'r-1' }] },
      expansions: [{ from: { t: 'widget', id: 'W-77' }, relTypes: ['LINKS'], neighborTypes: ['gadget'], window: null, sort: 'relevance', pages: 1 }],
      filters: {
        entityTypes: ['widget', 'gadget'],
        relTypes: ['LINKS'],
        time: null,
        properties: [
          { key: 'holder', op: 'in', values: ['Sam Rivera'], on: 'entity', type: 'widget', kind: 'text' },
          { key: 'grade', op: 'in', values: ['amber'], on: 'entity', type: 'widget', kind: 'text' },
        ],
      },
    },
  };
}

describe('what an oversight open holds, against Postgres', () => {
  it('holds nothing of a type restricted for the reader, and nothing that says something was left out', async () => {
    const { app, add, get, shownOf } = await running({ restricted: ['widget'] });
    const id = await add('demo', fullDocuments());
    const shown = await shownOf(id);
    expect(shown.investigation).toMatchObject({ title: 'Investigation', startingEntity: null, caseRef: 'REF-1' });
    expect(shown.queryContext.loaded.nodes).toEqual([{ t: 'gadget', id: 'gadget-one' }]);
    expect((await get(id)).text).not.toMatch(/widget|W-77|LINKS|r-1|holder|grade|amber|Sam Rivera|restrict|hidden types|withheld/i);
    await app.close();
  });

  it('leaves out a stored filter on personal data, lists nothing as dropped, and keeps the other filters', async () => {
    const { app, add, get, shownOf } = await running();
    const id = await add('demo', fullDocuments());
    const shown = await shownOf(id);
    expect(shown.queryContext.filters.properties.map((entry) => entry.key)).toEqual(['grade']);
    expect(shown.mappingChange).toBeUndefined();
    expect((await get(id)).text).not.toMatch(/holder|Sam Rivera/);
    await app.close();
  });

  it('holds only the source state, the case reference and a plain title for a source that was removed or re-pointed, and reads nothing from it', async () => {
    const { database, app, executor, add, get, shownOf } = await running();
    const removed = await add('retired', fullDocuments());
    const repointed = await add('demo', fullDocuments());
    await rows(database.ownerUrl, `UPDATE investigations SET source_identity_hash = 'another database' WHERE id = $1`, [repointed]);
    for (const [id, sourceState] of [[removed, 'removed'], [repointed, 'repointed']] as const) {
      const shown = await shownOf(id);
      expect(shown.investigation).toMatchObject({ sourceState, title: 'Investigation', caseRef: 'REF-1', startingEntity: null });
      expect([shown.layout.nodes, shown.queryContext.loaded, shown.queryContext.expansions, shown.queryContext.filters.properties]).toEqual([[], { nodes: [], edges: [] }, [], []]);
      expect((await get(id)).text).not.toMatch(/W-77|gadget-one|Sam Rivera|amber/);
    }
    expect(executor.calls).toEqual([]);
    await app.close();
  });

  it('holds no note, AI note or deleted view of the investigation', async () => {
    const { database, app, add, view, get } = await running();
    const id = await add('demo');
    await view(id, 'from-a-deleted-view', '2026-11-08T10:00:00Z', '2026-11-09T10:00:00Z');
    await view(id, 'from-an-older-view', '2026-11-06T10:00:00Z');
    await view(id, 'kept', '2026-11-07T10:00:00Z');
    await rows(database.ownerUrl, `UPDATE saved_views SET notes = 'a note nobody else sees', ai_notes = $2 WHERE investigation_id = $1`, [id, JSON.stringify([{ text: 'an AI note nobody else sees' }])]);
    const { text, status } = await get(id);
    expect(status).toBe(200);
    expect(text).not.toMatch(/nobody else sees|deleted|older-view|in-the-draft/);
    await app.close();
  });
});
