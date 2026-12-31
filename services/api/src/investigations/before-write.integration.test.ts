import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { AI_NOTES_MAX_ENTRIES, openInvestigationResponseSchema, type AuditSink } from '@neburyx/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createAppStore, type AppStore } from '../app-store.js';
import { uuidv7 } from '../identity/uuid.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { runCli } from '../testing/cli.js';
import { rows } from '../testing/database.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { webRoot } from '../testing/start-api.js';
import { contentHashOf, initialDraftDocuments } from './draft.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [] })), 'neburyx.yaml');
const AUDIT: AuditSink = { record: async () => undefined };
const DOCUMENTS = initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' });

let postgres: TestPostgres;
let database: TestDatabase;
let store: AppStore;
let outside: pg.Client;

beforeAll(async () => {
  postgres = await startPostgres();
  database = await postgres.newDatabase();
  expect((await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done).code).toBe(0);
  store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  await store.initialize();
  await store.syncSources(mapping.sources);
  outside = new pg.Client({ connectionString: database.ownerUrl });
  await outside.connect();
});

afterAll(async () => {
  await outside.end();
  await store.close();
  await postgres.stop();
  rmSync(webRoot, { recursive: true, force: true });
});

const refused = new Error('the person changed');

/** A look that finds what a second connection sees of the write under way, and refuses. */
function look<T>(seen: () => Promise<T>) {
  const state: { seen?: T } = {};
  return {
    state,
    beforeWrite: async (): Promise<void> => {
      state.seen = await seen();
      throw refused;
    },
  };
}

/** Whether another transaction holds the row the statement would lock. */
async function held(statement: string, values: unknown[]): Promise<boolean> {
  try {
    await outside.query(`${statement} FOR UPDATE NOWAIT`, values);
    return false;
  } catch (error) {
    if (typeof error === 'object' && error !== null && 'code' in error && error.code === '55P03') return true;
    throw error;
  }
}

const INVESTIGATION_ROW = 'SELECT 1 FROM investigations WHERE id = $1';
const DRAFT_ROW = "SELECT 1 FROM saved_views WHERE investigation_id = $1 AND kind = 'draft'";
const PATTERN_ROW = 'SELECT 1 FROM saved_patterns WHERE id = $1';

const snapshot = async () => ({
  investigations: await rows(database.ownerUrl, 'SELECT * FROM investigations ORDER BY id'),
  views: await rows(database.ownerUrl, 'SELECT * FROM saved_views ORDER BY id'),
  patterns: await rows(database.ownerUrl, 'SELECT * FROM saved_patterns ORDER BY id'),
  approvals: await rows(database.ownerUrl, 'SELECT * FROM lookup_approvals ORDER BY id'),
});

/** Runs a write whose look refuses: it must be asked while `seen` holds, and leave every row as it was. */
async function refusesAndKeepsNothing<T>(seen: () => Promise<T>, expected: T, write: (beforeWrite: () => Promise<void>) => Promise<unknown>): Promise<void> {
  const before = await snapshot();
  const asked = look(seen);
  await expect(write(asked.beforeWrite)).rejects.toBe(refused);
  expect(asked.state.seen).toEqual(expected);
  expect(await snapshot()).toEqual(before);
}

async function opened() {
  const executor = new TestExecutor(withOnlineIndexes(mapping.sources[0] ?? (() => { throw new Error('the mapping has no source'); })(), () => Promise.resolve(entityRows(plainNode(['Widget'], { widgetId: 'W-1' })))));
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: { ...store, close: () => Promise.resolve() }, mapping, gate: testSourceGate(mapping, { executor }).gate });
  const response = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', caseRef: uuidv7(), entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } } });
  await app.close();
  return { id: openInvestigationResponseSchema.parse(response.json()).investigation.id, principal: await store.localPrincipal() };
}

describe('a write of the application store whose last look refuses', () => {
  it('opens no investigation, and is asked before the new one is committed', async () => {
    const principal = await store.localPrincipal();
    const id = uuidv7();
    const [identity] = await rows(database.ownerUrl, 'SELECT identity_hash AS hash FROM sources WHERE id = $1', ['demo']);
    await refusesAndKeepsNothing(
      async () => (await outside.query(INVESTIGATION_ROW, [id])).rowCount,
      0,
      (beforeWrite) => store.createInvestigation({ id, sourceId: 'demo', sourceIdentityHash: String(identity?.['hash']), ownerId: principal.id, title: 'a title', caseRef: null, startingEntityType: 'widget', startingStableId: 'W-9', draft: { ...DOCUMENTS, id: uuidv7(), contentHash: contentHashOf(DOCUMENTS, null, null), mappingHash: 'a', nodeCount: 1, edgeCount: 0, countsPolicyVersion: 'none' }, beforeWrite }),
    );
  });

  it('renames nothing and saves no draft, note or saved view, and is asked with the row held', async () => {
    const { id, principal } = await opened();
    const owned = { investigationId: id, ownerId: principal.id };
    await refusesAndKeepsNothing(() => held(INVESTIGATION_ROW, [id]), true, (beforeWrite) => store.renameInvestigation({ ...owned, expectedVersion: 1, title: 'another title', beforeWrite }));
    await refusesAndKeepsNothing(() => held(DRAFT_ROW, [id]), true, (beforeWrite) => store.saveDraft({ ...owned, expectedVersion: 1, ...DOCUMENTS, notes: 'a note', mappingHash: 'a', nodeCount: 1, edgeCount: 0, countsPolicyVersion: 'none', contentHashOf: () => contentHashOf(DOCUMENTS, 'a note', null), beforeWrite }));
    await refusesAndKeepsNothing(() => held(DRAFT_ROW, [id]), true, (beforeWrite) => store.appendAiNotes({ ...owned, expectedVersion: 1, entry: { tokenId: 't-1', sentences: [{ text: 'a sentence' }], inputRefs: [{ key: 'n1' }] }, maxEntries: AI_NOTES_MAX_ENTRIES, contentHashOf: ({ layout, queryContext, notes, aiNotes }) => contentHashOf({ layout, queryContext }, notes, aiNotes), beforeWrite }));
    const viewId = uuidv7();
    const save = { ...owned, viewId, expectedDraftVersion: 1, name: 'first', nameGenerated: false, notes: null, title: undefined, contentHashOf: () => contentHashOf(DOCUMENTS, null, null) };
    await refusesAndKeepsNothing(() => held(DRAFT_ROW, [id]), true, (beforeWrite) => store.saveNamedView({ ...save, beforeWrite }));
    expect((await store.saveNamedView(save)).outcome).toBe('saved');
    const named = 'SELECT 1 FROM saved_views WHERE id = $1';
    await refusesAndKeepsNothing(() => held(named, [viewId]), true, (beforeWrite) => store.renameNamedView({ ...owned, viewId, expectedVersion: 1, name: 'second', beforeWrite }));
    await refusesAndKeepsNothing(() => held(named, [viewId]), true, (beforeWrite) => store.deleteNamedView({ ...owned, viewId, expectedVersion: 1, note: null, beforeWrite }));
  });

  it('saves, changes, deletes and copies no saved pattern, and is asked with what the write locks held', async () => {
    const principal = await store.localPrincipal();
    const context = { principal, traceId: 'trace', audit: AUDIT };
    const pattern = { sourceId: 'demo', name: 'kept', kind: 'preset-run', presetId: null, templateId: 'a-template', templateVersion: 1, params: {}, definition: null, anchor: null } as const;
    const byName = async () => (await outside.query('SELECT 1 FROM saved_patterns WHERE name = $1', ['refused'])).rowCount;
    await refusesAndKeepsNothing(byName, 0, (beforeWrite) => store.savePattern({ ...pattern, name: 'refused' }, { ...context, beforeWrite }));
    const saved = await store.savePattern(pattern, context);
    if (saved.outcome !== 'saved') throw new Error(saved.outcome);
    const { id } = saved.row;
    const target = { id, ownerId: principal.id, expectedVersion: 1 };
    await refusesAndKeepsNothing(() => held(PATTERN_ROW, [id]), true, (beforeWrite) => store.changePattern({ ...target, name: 'refused' }, { ...context, beforeWrite }));
    await refusesAndKeepsNothing(() => held(PATTERN_ROW, [id]), true, (beforeWrite) => store.deletePattern({ ...target, retentionDays: async () => 30 }, { ...context, beforeWrite }));
    await refusesAndKeepsNothing(() => held(PATTERN_ROW, [id]), true, (beforeWrite) => store.copyPattern({ originalId: id, nameOf: () => 'refused', accept: () => true }, { ...context, beforeWrite }));
  });

  it('keeps no lookup approval, and is asked with the lock of the person held', async () => {
    const { id, principal } = await opened();
    const free = async () => (await outside.query<{ free: boolean }>('SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS free', [principal.id])).rows[0]?.free;
    await refusesAndKeepsNothing(free, false, (beforeWrite) => store.addLookupApproval({ id: uuidv7(), actorId: principal.id, investigationId: id, sourceId: 'demo', expiresAtMs: Date.now() + 60_000 }, Date.now(), 5, beforeWrite));
  });
});
