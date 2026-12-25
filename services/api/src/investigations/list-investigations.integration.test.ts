import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { investigationListResponseSchema, oversightListResponseSchema, ownedViewListResponseSchema } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { encodeStored } from '../reference/stored-text.js';
import { buildApp } from '../app.js';
import { createAppStore, type AppStore } from '../app-store.js';
import { uuidv7 } from '../identity/uuid.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { createRolePolicy } from '@neburyx/ee-policy';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditSink, Principal, Seams } from '../seams/seams.js';
import { runCli } from '../testing/cli.js';
import { rows } from '../testing/database.js';
import { TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { testSourceGate } from '../testing/source-gate.js';
import { webRoot } from '../testing/start-api.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { initialDraftDocuments } from './draft.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const entities = [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }, { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' }];
const relationships = [{ type: 'LINKS', from: 'widget', to: 'gizmo' }];
const sources = ['demo', 'other', 'secret'].map((id) => baseSource({ id, uri: `neo4j+s://${id}.example.test:7687`, entities, relationships }));
const withRetired = parseMapping(fileOf(...sources, baseSource({ id: 'retired', uri: 'neo4j+s://retired.example.test:7687', entities, relationships })), 'neburyx.yaml');
const mapping = parseMapping(fileOf(...sources), 'neburyx.yaml');
const modelOf = (id: string) => withRetired.sources.find((source) => source.id === id) ?? (() => { throw new Error(`no source ${id}`); })();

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

interface Session {
  readonly role: 'administrator' | 'investigator' | 'viewer';
  readonly grants: readonly string[];
  /** The user signing in; absent, the installation's first one. */
  readonly userId?: string;
}

const principalOf = (session: Session, ownerId: string, grantsVersion: number): Principal => ({ id: session.userId ?? ownerId, displayName: 'A name held by the session', role: session.role, grantsVersion, grants: session.grants.map((sourceId) => ({ sourceId, viewSensitive: false })) });

const policyThatMayFail = (policy: Seams['policy'], fails: (() => boolean) | undefined): Seams['policy'] => {
  const decideSource = policy.decideSource;
  if (fails === undefined || decideSource === undefined) return policy;
  return { ...policy, decideSource: (request) => (fails() ? Promise.reject(new Error('the policy could not answer')) : decideSource(request)) };
};

async function running(refused: readonly string[] = ['secret'], hooks: { afterDiscovery?: () => Promise<unknown>; betweenReads?: () => Promise<unknown>; connectionTimeoutMs?: number; readAudit?: AuditSink; signedIn?: Session; policyFails?: () => boolean } = {}) {
  const database: TestDatabase = await postgres.newDatabase();
  expect((await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done).code).toBe(0);
  const opened = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED, ...(hooks.connectionTimeoutMs === undefined ? {} : { connectionTimeoutMs: hooks.connectionTimeoutMs }) });
  let closing: Promise<void> | undefined;
  // the hook runs after the rows are read and before the counts, inside the snapshot of the list
  const store: AppStore = {
    ...opened,
    readLibrary: (read) => opened.readLibrary((reader) => read({ ...reader, listInvestigations: async (query) => { const listed = await reader.listInvestigations(query); await hooks.betweenReads?.(); return listed; } })),
    close: () => (closing ??= opened.close()),
  };
  stores.push(store);
  await store.initialize();
  await store.syncSources(withRetired.sources);
  await store.syncSources(mapping.sources);
  const open: Seams = { ...communitySeams(), policy: { authorizeSource: async ({ sourceId }) => {
      await hooks.afterDiscovery?.();
      return refused.includes(sourceId) ? { allowed: false, reason: 'not permitted' } : { allowed: true };
    } } };
  let ownerId = '';
  const person = hooks.signedIn;
  let session = person;
  let grantsVersion = 1;
  const seams: Seams = { ...(person === undefined ? open : { ...open, policy: policyThatMayFail(createRolePolicy(), hooks.policyFails), principals: { resolve: () => Promise.resolve(principalOf(session ?? person, ownerId, grantsVersion)) } }), ...(hooks.readAudit === undefined ? {} : { readAudit: hooks.readAudit }) };
  const executor = new TestExecutor(withOnlineIndexes(mapping.sources[0] ?? (() => { throw new Error('the mapping has no source'); })(), () => Promise.resolve(entityRows(plainNode(['Widget'], { widgetId: 'W-1' })))));
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, gate: testSourceGate(mapping, { executor, seams }).gate });
  const [owner] = await rows(database.ownerUrl, `SELECT id FROM users WHERE issuer = 'local'`);
  ownerId = String(owner?.['id']);
  const list = async (query = '') => {
    const response = await app.inject({ method: 'GET', url: `/v1/investigations${query}` });
    return { status: response.statusCode, body: investigationListResponseSchema.parse(response.json()) };
  };
  async function add(sourceId: string, editedAt: string, overrides: { owner?: string; id?: string; status?: string; deleted?: boolean; model?: string } = {}): Promise<string> {
    const id = overrides.id ?? uuidv7();
    const documents = initialDraftDocuments({ entityType: 'widget', stableId: id.slice(-6) });
    await store.createInvestigation({
      id,
      sourceId,
      sourceIdentityHash: identityHashOf(modelOf(overrides.model ?? sourceId)),
      ownerId: overrides.owner ?? ownerId,
      title: `Widget ${id.slice(-6)}`,
      caseRef: null,
      startingEntityType: 'widget',
      startingStableId: id.slice(-6),
      draft: { id: uuidv7(), ...documents, mappingHash: 'm', contentHash: 'c1', nodeCount: 1, edgeCount: 0, countsPolicyVersion: 'none' },
    });
    await rows(database.ownerUrl, `UPDATE investigations SET last_edited_at = $2, created_at = $3, status = $4, deleted_at = $5 WHERE id = $1`, [id, editedAt, '2026-11-05T09:00:00Z', overrides.status ?? 'open', overrides.deleted === true ? '2026-11-05T11:00:00Z' : null]);
    return id;
  }
  /** Who the next requests are made by: another person, or the same one with other grants. */
  const signIn = (next: Session) => {
    session = next;
    grantsVersion += 1;
  };
  return { database, app, store, executor, ownerId, list, add, signIn };
}

const at = (minute: number): string => new Date(Date.UTC(2026, 10, 5, 12, minute)).toISOString();

describe('the list of investigations against Postgres', () => {
  it('names the owner of every row of a signed-in person as the store holds the name at that read, on every list, search and page', async () => {
    const { database, app, add, list, ownerId } = await running([], { signedIn: { role: 'investigator', grants: ['demo'] } });
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'issuer', 'second', 'Maya Chen')`, [uuidv7()]);
    await rows(database.ownerUrl, `UPDATE users SET display_name = 'Avery Quinn' WHERE id = $1`, [ownerId]);
    await add('demo', at(1));
    await add('demo', at(2));
    await add('demo', at(3), { status: 'closed' });
    await add('demo', at(4), { status: 'archived' });
    const owners = async (query: string) => (await list(query)).body.items.map((item) => item.owner);
    for (const query of ['?status=closed', '?status=archived', '?q=widget']) expect(await owners(query)).toEqual(query === '?q=widget' ? [{ name: 'Avery Quinn' }, { name: 'Avery Quinn' }] : [{ name: 'Avery Quinn' }]);
    const first = await list('?limit=1');
    expect(first.body.items.map((item) => item.owner)).toEqual([{ name: 'Avery Quinn' }]);
    await rows(database.ownerUrl, `UPDATE users SET display_name = 'Avery Quinn-Lee' WHERE id = $1`, [ownerId]);
    expect(await owners(`?limit=1&cursor=${encodeURIComponent(first.body.nextCursor ?? '')}`)).toEqual([{ name: 'Avery Quinn-Lee' }]);
    await app.close();
  });

  it('lists the owner\'s open investigations newest first, with the larger id first between equal times, and nobody else\'s', async () => {
    const { database, app, add, list } = await running();
    const [other] = await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'issuer', 'second', 'Second') RETURNING id`, [uuidv7()]);
    const older = await add('demo', at(1));
    const tieLow = await add('other', at(5), { id: '0192f000-0000-7000-8000-000000000a01' });
    const tieHigh = await add('demo', at(5), { id: '0192f000-0000-7000-8000-000000000a02' });
    const newest = await add('other', at(9));
    await add('demo', at(7), { owner: String(other?.['id']) });
    const answer = await list('?limit=5&sort=lastEdited');
    expect(answer.status).toBe(200);
    expect(investigationListResponseSchema.safeParse(answer.body).success).toBe(true);
    expect(answer.body.items.map((item) => item.id)).toEqual([newest, tieHigh, tieLow, older]);
    expect(answer.body.items.map((item) => item.sourceId)).toEqual(['other', 'demo', 'other', 'demo']);
    expect(answer.body.nextCursor).toBeNull();
    expect(await list()).toEqual(answer);
    await app.close();
  });

  it('never lists a closed, archived or deleted investigation', async () => {
    const { app, add, list } = await running();
    const wanted = await add('demo', at(1));
    await add('demo', at(2), { status: 'closed' });
    await add('demo', at(3), { status: 'archived' });
    await add('demo', at(4), { deleted: true });
    expect((await list()).body.items.map((item) => item.id)).toEqual([wanted]);
    await app.close();
  });

  it('cuts the list at the limit and says there is more only when an eligible investigation lies beyond it', async () => {
    const { app, add, list } = await running();
    for (const minute of [1, 2, 3, 4, 5]) await add('demo', at(minute));
    expect((await list('?limit=5')).body).toMatchObject({ nextCursor: null });
    await add('demo', at(6));
    const answer = await list('?limit=5');
    expect(answer.body.items).toHaveLength(5);
    expect(answer.body.nextCursor).not.toBeNull();
    expect((await list('?limit=25')).body.items).toHaveLength(6);
    await app.close();
  });

  it('reads the saved state from the draft: unsaved with no named view or a different content, saved with the time of the view when the content is the same', async () => {
    const { database, app, add, list } = await running();
    const plain = await add('demo', at(1));
    const stale = await add('demo', at(2));
    const saved = await add('demo', at(3));
    const nameView = async (investigationId: string, contentHash: string): Promise<string> => {
      const viewId = uuidv7();
      await rows(
        database.ownerUrl,
        `INSERT INTO saved_views (id, investigation_id, kind, name, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, created_at)
         SELECT $1, investigation_id, 'named', 'A view', layout, query_context, mapping_hash, $3, node_count, edge_count, counts_policy_version, created_by, '2026-11-05T12:30:00Z' FROM saved_views WHERE investigation_id = $2 AND kind = 'draft'`,
        [viewId, investigationId, contentHash],
      );
      await rows(database.ownerUrl, `UPDATE saved_views SET based_on_view_id = $1 WHERE investigation_id = $2 AND kind = 'draft'`, [viewId, investigationId]);
      return viewId;
    };
    await nameView(stale, 'c-other');
    await nameView(saved, 'c1');
    const byId = new Map((await list()).body.items.map((item) => [item.id, item.save]));
    expect(byId.get(plain)).toEqual({ state: 'unsaved', savedAt: null });
    expect(byId.get(stale)).toEqual({ state: 'unsaved', savedAt: null });
    expect(byId.get(saved)).toEqual({ state: 'saved', savedAt: '2026-11-05T12:30:00.000Z' });
    await app.close();
  });

  it('lists the rows of a source taken out of the configuration with the alias the product stored, and of a source whose database changed', async () => {
    const { database, app, add, list } = await running();
    await rows(database.ownerUrl, `UPDATE sources SET alias = 'Retired books' WHERE id = 'retired'`);
    const gone = await add('retired', at(3));
    const moved = await add('demo', at(2), { model: 'other' });
    const kept = await add('demo', at(1));
    const answer = await list();
    expect(answer.body.items.map((item) => [item.id, item.sourceState, item.sourceAlias])).toEqual([[gone, 'removed', 'Retired books'], [moved, 'repointed', 'demo'], [kept, 'available', 'demo']]);
    await app.close();
  });

  it('leaves out the rows of a source the policy refuses, however new, and lists the readable ones up to the limit', async () => {
    const { app, add, list } = await running(['secret']);
    const readable = [await add('demo', at(1)), await add('other', at(2)), await add('demo', at(3))];
    await add('secret', at(20));
    await add('secret', at(21));
    const answer = await list('?limit=3');
    expect(answer.body.items.map((item) => item.id)).toEqual([...readable].reverse());
    expect(answer.body.nextCursor).toBeNull();
    await add('demo', at(4));
    expect((await list('?limit=3')).body.nextCursor).not.toBeNull();
    await app.close();
  });
});

describe('the oversight list against Postgres', () => {
  const SECOND = uuidv7();
  const oversightOf = async (app: Awaited<ReturnType<typeof running>>['app'], query = '') => {
    const response = await app.inject({ method: 'GET', url: `/v1/investigations?oversight=true${query}` });
    return { status: response.statusCode, body: response.json() as unknown };
  };

  it('lists everyone\'s on the granted sources at one snapshot, leaves another\'s deleted and an ungranted source out of every number, and records the page', async () => {
    const events: Parameters<AuditSink['record']>[0][] = [];
    const { database, app, add, executor, ownerId } = await running([], { signedIn: { role: 'administrator', grants: ['demo', 'other'] }, readAudit: { record: async (event) => void events.push(event) } });
    await rows(database.ownerUrl, `UPDATE users SET display_name = 'Avery Quinn' WHERE id = $1`, [ownerId]);
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'issuer', 'second', 'Maya Chen')`, [SECOND]);
    const mine = await add('demo', at(5));
    const theirs = await add('other', at(4), { owner: SECOND });
    const moved = await add('demo', at(3), { owner: SECOND, model: 'other' });
    await add('demo', at(2), { owner: SECOND, status: 'closed' });
    await add('demo', at(7), { owner: SECOND, deleted: true });
    await add('secret', at(8), { owner: SECOND });
    await add('retired', at(9), { owner: SECOND });
    const answer = oversightListResponseSchema.parse((await oversightOf(app)).body);
    expect(answer.items.map((item) => [item.id, item.owner.name, item.access, item.sourceState])).toEqual([
      [mine, 'Avery Quinn', 'owner', 'available'],
      [theirs, 'Maya Chen', 'oversight', 'available'],
      [moved, 'Maya Chen', 'oversight', 'repointed'],
    ]);
    expect(answer.items[2]).toMatchObject({ title: 'Investigation', startingEntity: null });
    expect([answer.matching.value, answer.counts.investigations.value, answer.counts.sources.value, answer.counts.all?.value]).toEqual([3, 3, 2, 1]);
    const searched = oversightListResponseSchema.parse((await oversightOf(app, '&q=investigation')).body);
    expect([searched.items.map((item) => item.id), searched.matching.value, searched.counts.investigations.value]).toEqual([[moved], 1, 3]);
    expect(oversightListResponseSchema.parse((await oversightOf(app, '&source=secret')).body).items).toEqual([]);
    expect(events.map((event) => [event.action, event.sourceId, event.detail])).toEqual([3, 1, 0].map((count) => ['investigation.list.oversight', undefined, { oversightList: { status: 'open', rows: count } }]));
    expect(executor.calls).toEqual([]);
    await app.close();
  });

  it('answers AUDIT_UNAVAILABLE with no row and no count when the page cannot be recorded', async () => {
    const { app, add } = await running([], { signedIn: { role: 'administrator', grants: ['demo'] }, readAudit: { record: () => Promise.reject(new Error('the store is down')) } });
    await add('demo', at(1));
    const answer = await oversightOf(app);
    expect(answer.status).toBe(503);
    expect(Object.keys(answer.body as object)).toEqual(['error']);
    await app.close();
  });
});

describe('the list of investigations under more concurrent calls than the pool has connections', () => {
  it('answers every call when the policy reads the store, none holding a connection while it waits for another', async () => {
    let held: AppStore | undefined;
    const { app, store, add } = await running(['secret'], { connectionTimeoutMs: 2_000, afterDiscovery: () => (held ?? (() => { throw new Error('the store is not set'); })()).hasActiveSource('demo') });
    held = store;
    await add('demo', at(1));
    await add('other', at(2));
    const answers = await Promise.all(Array.from({ length: 12 }, () => app.inject({ method: 'GET', url: '/v1/investigations' })));
    expect(answers.map((answer) => answer.statusCode)).toEqual(Array.from({ length: 12 }, () => 200));
    for (const answer of answers) expect(investigationListResponseSchema.parse(answer.json()).items).toHaveLength(2);
    await app.close();
  });
});

describe('the deleted list under more concurrent calls than the pool has connections', () => {
  it('answers every call when the policy reads the store, none holding a connection while it waits for another', async () => {
    let held: AppStore | undefined;
    const { app, store, add, database } = await running(['secret'], { connectionTimeoutMs: 2_000, afterDiscovery: () => (held ?? (() => { throw new Error('the store is not set'); })()).hasActiveSource('demo') });
    held = store;
    for (const [source, minute] of [['demo', 1], ['other', 2]] as const) {
      const id = await add(source, at(minute), { deleted: true });
      await rows(database.ownerUrl, `UPDATE investigations SET purge_after = now() + interval '30 days', deleted_by = owner_id WHERE id = $1`, [id]);
    }
    const answers = await Promise.all(Array.from({ length: 12 }, () => app.inject({ method: 'GET', url: '/v1/investigations?deleted=true' })));
    expect(answers.map((answer) => answer.statusCode)).toEqual(Array.from({ length: 12 }, () => 200));
    for (const answer of answers) expect(investigationListResponseSchema.parse(answer.json()).items).toHaveLength(2);
    await app.close();
  });
});

describe('the counts of the list against Postgres', () => {
  const counts = (investigations: number, sources: number) => ({ investigations: { value: investigations, quality: 'exact', scope: 'investigations' }, sources: { value: sources, quality: 'exact', scope: 'investigation-sources' }, savedViews: { count: { value: 0, quality: 'exact', scope: 'named-views' }, lastEditedAt: null } });

  it('counts every investigation the person may list and the sources they are on, whatever the limit', async () => {
    const { app, add, list } = await running();
    await add('demo', at(1));
    await add('demo', at(2));
    await add('other', at(3));
    const answer = await list('?limit=1');
    expect(answer.body.items).toHaveLength(1);
    expect(answer.body.counts).toEqual(counts(3, 2));
    expect((await list('?limit=25')).body.counts).toEqual(counts(3, 2));
    await app.close();
  });

  it('counts an investigation of a source taken out of the configuration, and its source', async () => {
    const { app, add, list } = await running();
    await add('demo', at(1));
    await add('retired', at(2));
    expect((await list()).body.counts).toEqual(counts(2, 2));
    await app.close();
  });

  it('counts nothing of a source the policy refuses', async () => {
    const { app, add, list } = await running(['secret']);
    await add('demo', at(1));
    await add('secret', at(2));
    await add('secret', at(3));
    const answer = await list();
    expect(answer.body.items).toHaveLength(1);
    expect(answer.body.counts).toEqual(counts(1, 1));
    await app.close();
  });

  it('counts no closed, archived, deleted or other person\'s investigation', async () => {
    const { database, app, add, list } = await running();
    const [other] = await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'issuer', 'second', 'Second') RETURNING id`, [uuidv7()]);
    await add('demo', at(1));
    await add('demo', at(2), { status: 'closed' });
    await add('other', at(3), { status: 'archived' });
    await add('other', at(4), { deleted: true });
    await add('other', at(5), { owner: String(other?.['id']) });
    expect((await list()).body.counts).toEqual(counts(1, 1));
    await app.close();
  });

  it('says zero and exact for a person with no investigation', async () => {
    const { app, list } = await running();
    expect((await list()).body.counts).toEqual(counts(0, 0));
    await app.close();
  });

  it('answers wholly as of the first read when an investigation is created between two of the reads, with the rows, the counts and the next cursor agreeing, and counts it at the next call', async () => {
    const hooks: { betweenReads?: () => Promise<unknown> } = {};
    const { app, add, list } = await running(['secret'], hooks);
    await add('demo', at(1));
    await add('demo', at(2));
    let created = false;
    hooks.betweenReads = async () => {
      if (created) return;
      created = true;
      await add('demo', at(9));
    };
    const during = await list('?limit=2');
    expect(created).toBe(true);
    expect(during.body.items).toHaveLength(2);
    expect(during.body.counts).toEqual(counts(2, 1));
    expect(during.body.nextCursor).toBeNull();
    const after = await list('?limit=2');
    expect(after.body.items).toHaveLength(2);
    expect(after.body.counts).toEqual(counts(3, 1));
    expect(after.body.nextCursor).not.toBeNull();
    await app.close();
  });
});

describe('the named view counts of the list against Postgres', () => {
  const zero = { count: { value: 0, quality: 'exact', scope: 'named-views' }, lastEditedAt: null };
  const views = (value: number, lastEditedAt: string) => ({ count: { value, quality: 'exact', scope: 'named-views' }, lastEditedAt });
  type Running = Awaited<ReturnType<typeof running>>;

  async function nameView(database: Running['database'], investigationId: string, updatedAt: string, contentHash?: string): Promise<string> {
    const viewId = uuidv7();
    await rows(
      database.ownerUrl,
      `INSERT INTO saved_views (id, investigation_id, kind, name, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, updated_at)
       SELECT $1, investigation_id, 'named', 'A view', layout, query_context, mapping_hash, COALESCE($4, content_hash), node_count, edge_count, counts_policy_version, created_by, $3 FROM saved_views WHERE investigation_id = $2 AND kind = 'draft'`,
      [viewId, investigationId, updatedAt, contentHash ?? null],
    );
    return viewId;
  }

  it('says zero and no time for investigations that hold no named view, whatever their drafts', async () => {
    const { app, add, list } = await running();
    await add('demo', at(1));
    await add('other', at(2));
    expect((await list()).body.counts.savedViews).toEqual(zero);
    await app.close();
  });

  it('counts every named view of the counted investigations, adds nothing to the investigation or source counts, and gives the newest time', async () => {
    const { database, app, add, list } = await running();
    const first = await add('demo', at(1));
    const second = await add('other', at(2));
    await nameView(database, first, '2026-11-05T12:10:00Z');
    await nameView(database, first, '2026-11-05T12:40:00Z');
    await nameView(database, second, '2026-11-05T12:20:00Z');
    const { counts } = (await list()).body;
    expect(counts.savedViews).toEqual(views(3, '2026-11-05T12:40:00.000Z'));
    expect([counts.investigations.value, counts.sources.value]).toEqual([2, 2]);
    await app.close();
  });

  it('counts a named view of an investigation on a source taken out of the configuration', async () => {
    const { database, app, add, list } = await running();
    const gone = await add('retired', at(1));
    await nameView(database, gone, '2026-11-05T12:15:00Z');
    expect((await list()).body.counts.savedViews).toEqual(views(1, '2026-11-05T12:15:00.000Z'));
    await app.close();
  });

  it('counts the named views of closed and archived investigations too, and no draft and no view of a deleted, other person\'s or refused-source investigation, and lets none of those set the time', async () => {
    const { database, app, add, list } = await running(['secret']);
    const [other] = await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'issuer', 'second', 'Second') RETURNING id`, [uuidv7()]);
    const counted = await add('demo', at(1));
    await nameView(database, counted, '2026-11-05T12:10:00Z');
    await nameView(database, await add('demo', at(2), { status: 'closed' }), '2026-11-05T12:20:00Z');
    await nameView(database, await add('demo', at(3), { status: 'archived' }), '2026-11-05T12:30:00Z');
    for (const hidden of [await add('demo', at(4), { deleted: true }), await add('demo', at(5), { owner: String(other?.['id']) }), await add('secret', at(6))]) {
      await nameView(database, hidden, '2026-11-05T13:00:00Z');
    }
    expect((await list()).body.counts.savedViews).toEqual(views(3, '2026-11-05T12:30:00.000Z'));
    await app.close();
  });

  it('answers wholly before or wholly after a named view that is saved between two of the reads, with the row\'s saved state and the count agreeing', async () => {
    const hooks: { betweenReads?: () => Promise<unknown> } = {};
    const { database, app, add, list } = await running(['secret'], hooks);
    const target = await add('demo', at(1));
    let saved = false;
    hooks.betweenReads = async () => {
      if (saved) return;
      saved = true;
      await rows(
        database.ownerUrl,
        `WITH made AS (
           INSERT INTO saved_views (id, investigation_id, kind, name, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, updated_at)
           SELECT $1, investigation_id, 'named', 'A view', layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, '2026-11-05T12:30:00Z' FROM saved_views WHERE investigation_id = $2 AND kind = 'draft'
           RETURNING id
         )
         UPDATE saved_views SET based_on_view_id = (SELECT id FROM made) WHERE investigation_id = $2 AND kind = 'draft'`,
        [uuidv7(), target],
      );
    };
    const during = await list();
    expect(saved).toBe(true);
    expect(during.body.items[0]?.save.state).toBe('unsaved');
    expect(during.body.counts.savedViews).toEqual(zero);
    const after = await list();
    expect(after.body.items[0]?.save.state).toBe('saved');
    expect(after.body.counts.savedViews.count.value).toBe(1);
    await app.close();
  });
});

describe('paging, filters and counts of the list against Postgres', () => {
  type Running = Awaited<ReturnType<typeof running>>;
  const rename = (database: Running['database'], id: string, title: string, caseRef: string | null) => rows(database.ownerUrl, `UPDATE investigations SET title = $2, case_ref = $3 WHERE id = $1`, [id, title, caseRef]);

  it('pages 60 investigations 25 at a time and reaches each once, also when one is created or edited between two calls', async () => {
    const { database, app, add, list } = await running();
    const made: string[] = [];
    for (let minute = 0; minute < 60; minute += 1) made.push(await add(minute % 2 === 0 ? 'demo' : 'other', new Date(Date.UTC(2026, 10, 5, 12, 0, minute)).toISOString()));
    const first = await list();
    expect(first.body.items).toHaveLength(25);
    expect(first.body.matching.value).toBe(60);
    await add('demo', new Date(Date.UTC(2026, 10, 5, 13)).toISOString());
    await rows(database.ownerUrl, `UPDATE investigations SET last_edited_at = '2026-11-05T13:05:00Z' WHERE id = $1`, [made[3]]);
    const seen = first.body.items.map((item) => item.id);
    let cursor = first.body.nextCursor;
    while (cursor !== null) {
      const page = await list(`?cursor=${encodeURIComponent(cursor)}`);
      seen.push(...page.body.items.map((item) => item.id));
      cursor = page.body.nextCursor;
    }
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen.length).toBeGreaterThanOrEqual(58);
    expect(seen.slice(0, 25)).toEqual(first.body.items.map((item) => item.id));
    await app.close();
  });

  it('follows a page boundary through rows with equal edit times in id order', async () => {
    const { app, add, list } = await running();
    const ids: string[] = [];
    for (let index = 0; index < 7; index += 1) ids.push(await add('demo', at(5), { id: `0192f000-0000-7000-8000-000000000b0${index}` }));
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const page: Awaited<ReturnType<typeof list>> = await list(`?limit=3${cursor === null ? '' : `&cursor=${encodeURIComponent(cursor)}`}`);
      seen.push(...page.body.items.map((item) => item.id));
      cursor = page.body.nextCursor;
    } while (cursor !== null);
    expect(seen).toEqual([...ids].reverse());
    await app.close();
  });

  it('lists closed and archived rows of every readable source, narrows to a source, and answers empty for an unknown or refused one', async () => {
    const { app, add, list } = await running(['secret']);
    const open = await add('demo', at(1));
    const closed = await add('other', at(2), { status: 'closed' });
    const archived = await add('retired', at(3), { status: 'archived', model: 'retired' });
    await add('secret', at(4), { status: 'closed' });
    const ids = async (query: string) => (await list(query)).body.items.map((item) => item.id);
    expect(await ids('')).toEqual([open]);
    expect(await ids('?status=closed')).toEqual([closed]);
    expect(await ids('?status=archived')).toEqual([archived]);
    expect(await ids('?status=closed&source=other')).toEqual([closed]);
    expect(await ids('?status=closed&source=secret')).toEqual([]);
    expect((await list('?source=nowhere')).body.matching.value).toBe(0);
    await app.close();
  });

  it('finds a fragment of a title or a case reference whatever the case, and matches %, _ and a backslash as themselves', async () => {
    const { database, app, add, list } = await running();
    const percent = await add('demo', at(1));
    const underscore = await add('demo', at(2));
    const plain = await add('demo', at(3));
    const slash = await add('demo', at(4));
    const reference = await add('demo', at(5));
    await rename(database, percent, 'Rate 5%x', null);
    await rename(database, underscore, 'File a_b', null);
    await rename(database, plain, 'File axb', null);
    await rename(database, slash, 'Path c\\d', null);
    await rename(database, reference, 'Other', 'REF-2026-0042');
    const ids = async (query: string) => (await list(query)).body.items.map((item) => item.id);
    expect(await ids('?q=5%25')).toEqual([percent]);
    expect(await ids('?q=a_b')).toEqual([underscore]);
    expect(await ids('?q=c%5Cd')).toEqual([slash]);
    expect(await ids('?q=FILE')).toEqual([plain, underscore]);
    expect(await ids('?q=26-00')).toEqual([reference]);
    expect(await ids('?q=ref-2026')).toEqual([reference]);
    expect((await list('?q=file')).body.matching.value).toBe(2);
    await app.close();
  });

  it('matches a search, counts and pages against the plain title where a generated one is withheld, and against the stored title otherwise', async () => {
    const { database, app, store, ownerId, add } = await running();
    const made = await add('demo', at(1));
    const typed = await add('demo', at(2));
    const older = await add('demo', at(3));
    const gone = await add('retired', at(4));
    const elsewhere = await add('other', at(5), { model: 'demo' });
    await rows(database.ownerUrl, `UPDATE investigations SET title = 'Widget Alder', title_source = 'generated' WHERE id = ANY($1::uuid[])`, [[made, gone, elsewhere]]);
    await rows(database.ownerUrl, `UPDATE investigations SET title = 'Alder plan', title_source = 'typed' WHERE id = $1`, [typed]);
    await rows(database.ownerUrl, `UPDATE investigations SET title = 'Widget Birch', title_source = NULL, deleted_at = now(), purge_after = now() + interval '1 day' WHERE id = $1`, [older]);
    const current = mapping.sources.map((source) => ({ sourceId: source.id, identityHash: identityHashOf(source) }));
    const found = (text: string, withheld: { sourceIds: readonly string[]; current?: typeof current }) =>
      store.readLibrary(async (reader) => {
        const filters = { ownerId, sourceIds: ['demo', 'other', 'retired'], status: 'open' as const, sourceId: undefined, text, withheld };
        const listed = await reader.listInvestigations({ ...filters, limit: 10, after: undefined });
        expect(await reader.countMatching(filters)).toBe(listed.length);
        return listed.map((row) => row.id);
      });
    // nothing withheld: the stored titles
    expect(await found('alder', { sourceIds: [] })).toEqual([elsewhere, gone, typed, made]);
    // one source restricted: its generated title is the plain one, a typed one stays
    expect(await found('alder', { sourceIds: ['demo'] })).toEqual([elsewhere, gone, typed]);
    expect(await found('investigation', { sourceIds: ['demo'] })).toEqual([made]);
    // a signed-in person: also a source no longer configured, or pointing elsewhere since
    expect(await found('alder', { sourceIds: [], current })).toEqual([typed, made]);
    expect(await found('investigation', { sourceIds: [], current })).toEqual([elsewhere, gone]);
    const deleted = (text: string) =>
      store.readLibrary(async (reader) => {
        const filters = { ownerId, sourceIds: ['demo'], sourceId: undefined, text, withheld: { sourceIds: ['demo'] } };
        expect(await reader.countDeletedMatching(filters)).toBe((await reader.listDeletedInvestigations({ ...filters, limit: 10, after: undefined })).length);
        return reader.countDeletedMatching(filters);
      });
    expect([await deleted('birch'), await deleted('investigation')]).toEqual([0, 1]);
    const first = await store.readLibrary((reader) => reader.listInvestigations({ ownerId, sourceIds: ['demo', 'other', 'retired'], status: 'open', sourceId: undefined, text: 'investigation', withheld: { sourceIds: [], current }, limit: 1, after: undefined }));
    const [top] = first;
    if (top === undefined) throw new Error('there is a row');
    const rest = await store.readLibrary((reader) => reader.listInvestigations({ ownerId, sourceIds: ['demo', 'other', 'retired'], status: 'open', sourceId: undefined, text: 'investigation', withheld: { sourceIds: [], current }, limit: 10, after: { editedKey: top.lastEditedKey, id: top.id } }));
    expect([...first, ...rest].map((row) => row.id)).toEqual([elsewhere, gone]);
    await app.close();
  });

  it('matches the name of the type, not the title, where a generated title holds an ID that is personal data now', async () => {
    const { database, app, store, ownerId, add } = await running();
    const [older, typed, clear, cut, short, middle, encoded] = [await add('demo', at(1)), await add('demo', at(2)), await add('demo', at(3)), await add('demo', at(4)), await add('demo', at(5)), await add('demo', at(6)), await add('demo', at(7))];
    const stored = (id: string, title: string, source: string | null, stableId = '555-0100') => rows(database.ownerUrl, `UPDATE investigations SET title = $2, title_source = $3, starting_entity_type = 'phone', starting_stable_id = $4 WHERE id = $1`, [id, title, source, stableId]);
    await stored(older, 'Call box 555-0100', 'generated');
    await stored(typed, 'Call box 555-0100', 'typed');
    await stored(clear, 'Call box spare', 'generated');
    // a generated title is cut at the limit; a shorter one that ends in an ellipsis was written by a person
    await stored(cut, `Call ${'x'.repeat(200 - 13)} 555-01…`, 'generated');
    await stored(short, 'Call box 555…', null);
    await stored(middle, 'Call 555-0100 review', null);
    // an ID that starts like the stored form of one is stored encoded, while its title holds it as it is
    await stored(encoded, 'Call box ~e1:9', 'generated', encodeStored('~e1:9'));
    const keyed = [{ sourceId: 'demo', entityType: 'phone', name: 'Handle' }];
    const found = (text: string, withheld: { sourceIds: readonly string[]; keyed?: typeof keyed }) =>
      store.readLibrary(async (reader) => {
        const filters = { ownerId, sourceIds: ['demo'], status: 'open' as const, sourceId: undefined, text, withheld };
        const listed = await reader.listInvestigations({ ...filters, limit: 10, after: undefined });
        expect(await reader.countMatching(filters)).toBe(listed.length);
        return listed.map((row) => row.id);
      });
    expect(await found('555', { sourceIds: [] })).toEqual([middle, short, cut, typed, older]);
    expect(await found('555', { sourceIds: [], keyed })).toEqual([middle, short, typed]);
    expect(await found('e1:', { sourceIds: [], keyed })).toEqual([]);
    expect(await found('call box', { sourceIds: [], keyed })).toEqual([short, clear, typed]);
    expect(await found('handle', { sourceIds: [], keyed })).toEqual([encoded, cut, older]);
    // a source that is withheld shows the plain title, and no type's name
    expect(await found('handle', { sourceIds: ['demo'], keyed })).toEqual([]);
    await app.close();
  });

  it('can use the trigram indexes of the title and the case reference for a fragment of 3 or more characters over 5,000 rows, when the other indexes are not there to be chosen', async () => {
    const { database, app, store, ownerId } = await running();
    await rows(
      database.ownerUrl,
      `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title, case_ref, status)
       SELECT gen_random_uuid(), 'demo', 'h', $1, 'Title ' || n, 'REF-' || n, 'open' FROM generate_series(1, 5000) AS n`,
      [ownerId],
    );
    await rows(database.ownerUrl, 'DROP INDEX investigations_owner_edited, investigations_source_edited, investigations_open_case_ref');
    await rows(database.ownerUrl, 'ANALYZE investigations');
    const client = new pg.Client({ connectionString: database.ownerUrl });
    await client.connect();
    try {
      await client.query('SET enable_seqscan = off');
      const plan = await client.query(`EXPLAIN SELECT i.id FROM investigations i WHERE i.owner_id = $1 AND i.status = 'open' AND i.deleted_at IS NULL AND (i.title ILIKE $2 OR i.case_ref ILIKE $2)`.replace('$1', `'${ownerId}'`).replace(/\$2/g, `'%REF-4242%'`));
      const text = plan.rows.map((row) => String(row['QUERY PLAN'])).join('\n');
      expect(text).toMatch(/investigations_title_trigram/);
      expect(text).toMatch(/investigations_case_ref_trigram/);
      for (const withheld of [{ sourceIds: ['other'] }, { sourceIds: ['other'], keyed: [{ sourceId: 'demo', entityType: 'phone', name: 'Handle' }] }]) {
        const sent = vi.spyOn(pg.Client.prototype, 'query');
        await store.readLibrary((reader) => reader.countMatching({ ownerId: null, sourceIds: ['demo'], status: 'open', sourceId: undefined, text: 'REF-4242', withheld }));
        const [statement, values] = (sent.mock.calls as unknown as [unknown, unknown[]][]).find(([candidate]) => String(candidate).includes('ILIKE')) ?? ['', []];
        sent.mockRestore();
        const real = (await client.query(`EXPLAIN ${String(statement)}`, values)).rows.map((row) => String(row['QUERY PLAN'])).join('\n');
        expect(real, JSON.stringify(withheld)).toMatch(/investigations_title_trigram/);
        expect(real, JSON.stringify(withheld)).toMatch(/investigations_case_ref_trigram/);
      }
    } finally {
      await client.end();
    }
    await app.close();
  });

  it('carries the counts of the caller\'s draft, and null when they were made under another policy version', async () => {
    const { database, app, add, list } = await running();
    const made = await add('demo', at(1));
    expect((await list()).body.items[0]).toMatchObject({ nodeCount: 1, edgeCount: 0 });
    await rows(database.ownerUrl, `UPDATE saved_views SET counts_policy_version = 'another' WHERE investigation_id = $1 AND kind = 'draft'`, [made]);
    expect((await list()).body.items[0]).toMatchObject({ nodeCount: null, edgeCount: null });
    await app.close();
  });

  it('counts the rows the filters select exactly, apart from the library counts', async () => {
    const { database, app, add, list } = await running();
    for (let minute = 0; minute < 6; minute += 1) {
      const made = await add('demo', at(minute), minute === 5 ? { status: 'closed' } : {});
      await rename(database, made, minute < 4 ? `Match ${minute}` : `Other ${minute}`, null);
    }
    const filtered = await list('?limit=2&q=match');
    const plain = await list();
    expect(filtered.body.matching).toEqual({ value: 4, quality: 'exact', scope: 'investigations-matching' });
    expect(filtered.body.counts).toEqual(plain.body.counts);
    expect(plain.body.counts.investigations.value).toBe(5);
    await app.close();
  });
});

describe('the named views across investigations against Postgres', () => {
  type Running = Awaited<ReturnType<typeof running>>;

  async function addView(database: Running['database'], investigationId: string, name: string, createdAt: string, id = uuidv7()): Promise<string> {
    await rows(
      database.ownerUrl,
      `INSERT INTO saved_views (id, investigation_id, kind, name, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, created_at, updated_at)
       SELECT $1, investigation_id, 'named', $3, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, $4, $4 FROM saved_views WHERE investigation_id = $2 AND kind = 'draft'`,
      [id, investigationId, name, createdAt],
    );
    return id;
  }

  const views = async (app: Running['app'], query = '') => {
    const response = await app.inject({ method: 'GET', url: `/v1/views${query}` });
    return { status: response.statusCode, body: response.json() };
  };

  it('lists the views of every status newest first with their investigation, and the Home card counts the same views', async () => {
    const { database, app, add, list } = await running(['secret']);
    const [other] = await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'issuer', 'second', 'Second') RETURNING id`, [uuidv7()]);
    const open = await add('demo', at(1));
    const closed = await add('other', at(2), { status: 'closed' });
    const archived = await add('retired', at(3), { status: 'archived', model: 'retired' });
    const oldest = await addView(database, open, 'Oldest', '2026-11-05T13:00:01Z');
    const middle = await addView(database, closed, 'Middle', '2026-11-05T13:00:02Z');
    const newest = await addView(database, archived, 'Newest', '2026-11-05T13:00:03Z');
    await addView(database, await add('demo', at(4), { deleted: true }), 'Deleted', '2026-11-05T13:00:04Z');
    await addView(database, await add('demo', at(5), { owner: String(other?.['id']) }), 'Not mine', '2026-11-05T13:00:05Z');
    await addView(database, await add('secret', at(6)), 'Refused', '2026-11-05T13:00:06Z');
    const answer = ownedViewListResponseSchema.parse((await views(app)).body);
    expect(answer.items.map((item) => item.id)).toEqual([newest, middle, oldest]);
    expect(answer.items.map((item) => item.investigation.status)).toEqual(['archived', 'closed', 'open']);
    expect(answer.items[0]?.investigation).toMatchObject({ sourceId: 'retired', sourceAlias: 'retired' });
    expect(answer.count).toEqual({ value: 3, quality: 'exact', scope: 'named-views' });
    expect((await list()).body.counts.savedViews.count.value).toBe(answer.count.value);
    await app.close();
  });

  it('pages 30 views 25 at a time and reaches each once, also when a view is added between two calls', async () => {
    const { database, app, add } = await running();
    const owner = await add('demo', at(1));
    for (let second = 0; second < 30; second += 1) await addView(database, owner, `View ${second}`, new Date(Date.UTC(2026, 10, 5, 13, 0, second)).toISOString());
    const first = ownedViewListResponseSchema.parse((await views(app)).body);
    expect(first.items).toHaveLength(25);
    await addView(database, owner, 'Late', '2026-11-05T14:00:00Z');
    const second = ownedViewListResponseSchema.parse((await views(app, `?cursor=${encodeURIComponent(first.nextCursor ?? '')}`)).body);
    const ids = [...first.items, ...second.items].map((item) => item.id);
    expect(second.nextCursor).toBeNull();
    expect(new Set(ids).size).toBe(30);
    await app.close();
  });

  it('has the index of named views, uses it for the first page, and answers the same without it', async () => {
    const { database, app, add } = await running();
    const owner = await add('demo', at(1));
    for (let second = 0; second < 40; second += 1) await addView(database, owner, `View ${second}`, new Date(Date.UTC(2026, 10, 5, 13, 0, second)).toISOString());
    expect(await rows(database.ownerUrl, `SELECT indexname FROM pg_indexes WHERE indexname = 'saved_views_named_created'`)).toHaveLength(1);
    const client = new pg.Client({ connectionString: database.ownerUrl });
    await client.connect();
    try {
      await client.query('SET enable_seqscan = off');
      const plan = await client.query(`EXPLAIN SELECT v.id FROM saved_views v WHERE v.kind = 'named' ORDER BY v.created_at DESC, v.id DESC LIMIT 26`);
      expect(plan.rows.map((row) => String(row['QUERY PLAN'])).join('\n')).toMatch(/saved_views_named_created/);
    } finally {
      await client.end();
    }
    const before = ownedViewListResponseSchema.parse((await views(app)).body);
    await rows(database.ownerUrl, 'DROP INDEX saved_views_named_created');
    const without = ownedViewListResponseSchema.parse((await views(app)).body);
    expect({ items: without.items, count: without.count }).toEqual({ items: before.items, count: before.count });
    await app.close();
  });
});

describe('the lists of signed-in people against Postgres', () => {
  type Running = Awaited<ReturnType<typeof running>>;

  async function secondUser(database: Running['database']): Promise<string> {
    const id = uuidv7();
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'issuer', 'second', 'Maya Chen')`, [id]);
    return id;
  }

  /** One investigation in each of the four lists, each with a named view, all titled "Widget ...". */
  async function work(at: Running, sourceId: string, owner: string, from: number) {
    const ids: Record<'open' | 'closed' | 'archived' | 'deleted', string> = { open: '', closed: '', archived: '', deleted: '' };
    const viewIds: string[] = [];
    for (const [index, kind] of (['open', 'closed', 'archived', 'deleted'] as const).entries()) {
      const id = await at.add(sourceId, new Date(Date.UTC(2026, 10, 5, 12, from + index)).toISOString(), { owner, status: kind === 'deleted' ? 'open' : kind });
      const viewId = uuidv7();
      await rows(
        at.database.ownerUrl,
        `INSERT INTO saved_views (id, investigation_id, kind, name, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, created_at, updated_at)
         SELECT $1, investigation_id, 'named', 'A view', layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, $3, $3 FROM saved_views WHERE investigation_id = $2 AND kind = 'draft'`,
        [viewId, id, new Date(Date.UTC(2026, 10, 5, 13, from + index)).toISOString()],
      );
      if (kind === 'deleted') await rows(at.database.ownerUrl, `UPDATE investigations SET deleted_at = now(), purge_after = now() + interval '30 days', deleted_by = owner_id WHERE id = $1`, [id]);
      else viewIds.unshift(viewId);
      ids[kind] = id;
    }
    return { ids, viewIds };
  }

  const viewsAnswer = async (app: Running['app'], query = '') => {
    const response = await app.inject({ method: 'GET', url: `/v1/views${query}` });
    return { status: response.statusCode, body: response.json() };
  };
  const listedViews = async (app: Running['app']) => ownedViewListResponseSchema.parse((await viewsAnswer(app)).body);

  /** What the four lists, a search and the saved views show. */
  async function everything(at: Running) {
    const shown: Record<string, unknown> = {};
    for (const [name, query] of [['open', ''], ['closed', '?status=closed'], ['archived', '?status=archived'], ['deleted', '?deleted=true'], ['search', '?q=widget']] as const) {
      const { body } = await at.list(query);
      shown[name] = { ids: body.items.map((item) => item.id), matching: body.matching.value };
      shown[`${name} counts`] = [body.counts.investigations.value, body.counts.sources.value, body.counts.savedViews.count.value];
    }
    const views = await listedViews(at.app);
    return { ...shown, views: views.items.map((view) => view.id), viewCount: views.count.value };
  }

  const ownOnly = (made: Awaited<ReturnType<typeof work>>, sources = 1) => {
    const { ids, viewIds } = made;
    const counts = [1, sources, viewIds.length];
    const one = (id: string) => ({ ids: [id], matching: 1 });
    return { open: one(ids.open), closed: one(ids.closed), archived: one(ids.archived), deleted: one(ids.deleted), search: one(ids.open), 'open counts': counts, 'closed counts': counts, 'archived counts': counts, 'deleted counts': counts, 'search counts': counts, views: viewIds, viewCount: viewIds.length };
  };

  it('show an administrator and an investigator of one source only their own work', async () => {
    const at = await running([], { signedIn: { role: 'administrator', grants: ['demo'] } });
    const second = await secondUser(at.database);
    const mine = await work(at, 'demo', at.ownerId, 0);
    const theirs = await work(at, 'demo', second, 10);
    expect(await everything(at)).toEqual(ownOnly(mine));
    at.signIn({ role: 'investigator', grants: ['demo'], userId: second });
    expect(await everything(at)).toEqual(ownOnly(theirs));
    await at.app.close();
  });

  it('keep the investigations of a person who is now a viewer', async () => {
    const at = await running([], { signedIn: { role: 'investigator', grants: ['demo'] } });
    const mine = await work(at, 'demo', at.ownerId, 0);
    at.signIn({ role: 'viewer', grants: ['demo'] });
    expect(await everything(at)).toEqual(ownOnly(mine));
    await at.app.close();
  });

  it.each([
    ['a configured source', 'other', undefined],
    ['a source taken out of the configuration', 'retired', undefined],
    ['a source that now points elsewhere', 'other', 'demo'],
  ] as const)('leave out everything of %s once its grant is removed, and end the pages minted before', async (_name, sourceId, madeOn) => {
    const at = await running([], { signedIn: { role: 'investigator', grants: ['demo', sourceId] } });
    const kept = await work(at, 'demo', at.ownerId, 0);
    const lost = await at.add(sourceId, new Date(Date.UTC(2026, 10, 5, 12, 30)).toISOString(), madeOn === undefined ? {} : { model: madeOn });
    await rows(
      at.database.ownerUrl,
      `INSERT INTO saved_views (id, investigation_id, kind, name, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, created_at, updated_at)
       SELECT $1, investigation_id, 'named', 'A view', layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by, $3, $3 FROM saved_views WHERE investigation_id = $2 AND kind = 'draft'`,
      [uuidv7(), lost, '2026-11-05T14:00:00Z'],
    );
    const rowsCursor = (await at.list('?limit=1')).body.nextCursor;
    const viewsCursor = ownedViewListResponseSchema.parse((await viewsAnswer(at.app, '?limit=1')).body).nextCursor;
    expect((await at.list()).body.items.map((item) => item.id)).toEqual([lost, kept.ids.open]);

    at.signIn({ role: 'investigator', grants: ['demo'] });
    expect(await everything(at)).toEqual(ownOnly(kept));
    for (const url of [`/v1/investigations?limit=1&cursor=${encodeURIComponent(rowsCursor ?? '')}`, `/v1/views?limit=1&cursor=${encodeURIComponent(viewsCursor ?? '')}`]) {
      const response = await at.app.inject({ method: 'GET', url });
      expect([response.statusCode, Object.keys(response.json()), response.json().error.code]).toEqual([409, ['error'], 'CURSOR_INVALIDATED']);
    }
    await at.app.close();
  });

  it.each([
    ['taken out of the configuration', 'retired', undefined, 'removed'],
    ['that now points elsewhere', 'other', 'demo', 'repointed'],
  ] as const)('list a row of a source %s for a person who holds its grant, with nothing of the source to search for and nothing found by the owner\'s name', async (_name, sourceId, madeOn, state) => {
    const at = await running([], { signedIn: { role: 'investigator', grants: [sourceId] } });
    await rows(at.database.ownerUrl, `UPDATE users SET display_name = 'Avery Quinn' WHERE id = $1`, [at.ownerId]);
    const id = await at.add(sourceId, new Date(Date.UTC(2026, 10, 5, 12)).toISOString(), madeOn === undefined ? {} : { model: madeOn });
    await rows(at.database.ownerUrl, `UPDATE investigations SET title_source = 'generated' WHERE id = $1`, [id]);
    const shown = async (query = '') => (await at.list(query)).body.items.map((item) => [item.title, item.sourceState, item.startingEntity, item.nodeCount, item.owner?.name]);
    expect(await shown()).toEqual([['Investigation', state, null, null, 'Avery Quinn']]);
    expect(await shown(`?q=${id.slice(-6)}`)).toEqual([]);
    expect(await shown('?q=investigation')).toHaveLength(1);
    expect(await shown('?q=avery')).toEqual([]);
    await at.app.close();
  });

  const all = async (at: Running, query = '') => (await at.list(query)).body.counts.all?.value;

  it('count for a signed-in person their open, closed, archived and restorable deleted investigations, on every list', async () => {
    const at = await running([], { signedIn: { role: 'investigator', grants: ['demo'] } });
    const second = await secondUser(at.database);
    await work(at, 'demo', at.ownerId, 0);
    await work(at, 'demo', second, 10);
    for (const query of ['', '?status=closed', '?status=archived', '?deleted=true', '?q=nothing']) expect(await all(at, query), query).toBe(4);
    await at.app.close();
  });

  it('count a person\'s only investigation when it is deleted, on a source with no other work, until it can no longer be restored', async () => {
    const at = await running([], { signedIn: { role: 'investigator', grants: ['demo', 'other'] } });
    const id = await at.add('other', new Date(Date.UTC(2026, 10, 5, 12)).toISOString());
    await rows(at.database.ownerUrl, `UPDATE investigations SET deleted_at = now(), purge_after = now() + interval '30 days', deleted_by = owner_id WHERE id = $1`, [id]);
    expect([(await at.list()).body.items, await all(at)]).toEqual([[], 1]);
    await rows(at.database.ownerUrl, `UPDATE investigations SET deleted_at = now() - interval '31 days', purge_after = now() - interval '1 day' WHERE id = $1`, [id]);
    expect(await all(at)).toBe(0);
    await at.app.close();
  });

  it.each([
    ['a configured source', 'other'],
    ['a source taken out of the configuration', 'retired'],
  ] as const)('count the investigations of %s only for a person who holds its grant', async (_name, sourceId) => {
    const at = await running([], { signedIn: { role: 'investigator', grants: ['demo', sourceId] } });
    await at.add(sourceId, new Date(Date.UTC(2026, 10, 5, 12)).toISOString());
    expect(await all(at)).toBe(1);
    at.signIn({ role: 'investigator', grants: ['demo'] });
    expect(await all(at)).toBe(0);
    await at.app.close();
  });

  it('count every investigation in the snapshot the rows are read in', async () => {
    let between: () => Promise<unknown> = () => Promise.resolve();
    const at = await running([], { signedIn: { role: 'investigator', grants: ['demo'] }, betweenReads: () => between() });
    await at.add('demo', new Date(Date.UTC(2026, 10, 5, 12)).toISOString());
    between = () => at.add('demo', new Date(Date.UTC(2026, 10, 5, 13)).toISOString(), { status: 'closed' });
    expect(await all(at)).toBe(1);
    await at.app.close();
  });

  it('answer INTERNAL_ERROR with no rows and no counts when the policy cannot answer', async () => {
    let fails = false;
    const at = await running([], { signedIn: { role: 'investigator', grants: ['demo'] }, policyFails: () => fails });
    await work(at, 'demo', at.ownerId, 0);
    fails = true;
    for (const url of ['/v1/investigations', '/v1/investigations?deleted=true', '/v1/views']) {
      const response = await at.app.inject({ method: 'GET', url });
      expect([response.statusCode, Object.keys(response.json()), response.json().error.code], url).toEqual([500, ['error'], 'INTERNAL_ERROR']);
    }
    await at.app.close();
  });
});
