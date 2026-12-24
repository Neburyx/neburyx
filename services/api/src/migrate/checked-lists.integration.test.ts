import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { entityViewKey, type SavedCheckedListDocument } from '@neburyx/contracts';
import { contentHashOf, createPgSavedListStore, SavedListTakenError, type SavedListStore } from '@neburyx/ee-ask';
import { purgeExpiredInvestigations } from '../db/investigations-repository.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { attempt, fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loaderOf = (directory: string): ExtensionLoader => ({ load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: directory }) });
const loader = loaderOf(PREVIEW_MIGRATIONS);
const MIGRATION = '0021-checked-lists.sql';

const OWNER = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const FIRST = '0192f000-0000-7000-8000-0000000000a1';
const SECOND = '0192f000-0000-7000-8000-0000000000a2';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
});

const migrateOn = (database: TestDatabase, extensionLoader: ExtensionLoader) => runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader });

/** A migrated database holding two people, a source and two open investigations of the first person. */
async function seeded(database?: TestDatabase, extensionLoader: ExtensionLoader = loader): Promise<TestDatabase> {
  database ??= await postgres.newDatabase();
  const result = await migrateOn(database, extensionLoader);
  expect([result.code, result.stderr]).toEqual([0, '']);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ('${OWNER}', 'issuer', 'one', 'One'), ('${OTHER}', 'issuer', 'two', 'Two')`);
  await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('alpha', 'alpha', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')`);
  for (const id of [FIRST, SECOND]) await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${id}', 'alpha', 'i', '${OWNER}', 'A title')`);
  return database;
}

const contextOf = (database: TestDatabase) => ({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: () => randomUUID(), onConnectionError: () => undefined });

async function withStore<T>(database: TestDatabase, work: (store: SavedListStore) => Promise<T>): Promise<T> {
  const store = createPgSavedListStore(contextOf(database));
  try {
    return await work(store);
  } finally {
    await store.close();
  }
}

/** A valid saved list of one read check with one reference. */
function documentOf(over: Partial<SavedCheckedListDocument> = {}): SavedCheckedListDocument {
  const runId = over.runId ?? randomUUID();
  return {
    listId: randomUUID(),
    savedBy: OWNER,
    savedAt: '2026-12-03T22:14:00.000Z',
    runId,
    runShortId: runId.slice(0, 8),
    sourceId: 'alpha',
    bindings: { policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: 'plan.1', sourceIdentity: 'i' },
    runState: 'finished',
    references: [entityViewKey({ sourceId: 'alpha', entityType: 'TypeA', stableId: 'a-1' })],
    items: [{ check: { checkId: 'read-selection', version: { plan: 'plan.1' }, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }] }, refs: [0] }],
    ...over,
  };
}

const INSERT = `INSERT INTO checked_lists (id, investigation_id, source_id, saved_by, run_id, policy_version, mask, mapping_version, plan_version, source_identity_hash, document, content_hash)
  VALUES ($1, $2, 'alpha', $3, $4, 'p1', false, 'm1', 'plan.1', 'i', $5::jsonb, $6)`;
const insertValues = (document: SavedCheckedListDocument, investigationId = FIRST) => [document.listId, investigationId, document.savedBy, document.runId, JSON.stringify(document), contentHashOf(document)];

const count = async (database: TestDatabase, where = 'true'): Promise<number> => Number((await rows(database.ownerUrl, `SELECT count(*)::int AS n FROM checked_lists WHERE ${where}`))[0]?.['n']);

/** Saves a document through the repository's one write, in its own transaction. */
const save = (store: SavedListStore, document: SavedCheckedListDocument, investigationId = FIRST) => store.transaction((transaction) => transaction.replaceOwn(investigationId, document));

describe('the table of the saved checked lists', () => {
  it('has the columns of a saved list and none that can hold a title, a name or a value', async () => {
    const database = await seeded();
    const columns = (await rows(database.ownerUrl, `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'checked_lists' ORDER BY ordinal_position`)).map((row) => String(row['column_name']));
    expect(columns).toEqual(['id', 'investigation_id', 'source_id', 'saved_by', 'run_id', 'policy_version', 'mask', 'mapping_version', 'plan_version', 'source_identity_hash', 'document', 'content_hash', 'version', 'created_at']);
  });

  it('keeps one list a person an investigation: a second insert is refused, two at once on two connections leave one, and the one write replaces the earlier list', async () => {
    const database = await seeded();
    const first = documentOf();
    await rows(database.appUrl, INSERT, insertValues(first));
    expect(await attempt(database.appUrl, INSERT, insertValues(documentOf()))).toMatch(/checked_lists_one_per_saver/);
    expect(await count(database)).toBe(1);

    const racing = [documentOf(), documentOf()];
    const answers = await Promise.allSettled(racing.map((document) => rows(database.appUrl, INSERT, insertValues(document, SECOND))));
    expect(answers.map((answer) => answer.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await count(database, `investigation_id = '${SECOND}'`)).toBe(1);

    await withStore(database, async (store) => {
      const next = documentOf();
      expect(await save(store, next)).toEqual({ replaced: first.listId });
      expect(await count(database, `investigation_id = '${FIRST}'`)).toBe(1);
      expect(await count(database, `id = '${next.listId}'`)).toBe(1);
      await expect(save(store, documentOf({ savedBy: OTHER }))).resolves.toEqual({});
      expect(await count(database, `investigation_id = '${FIRST}'`)).toBe(2);
    });
  });

  it('refuses the second of two writes at once that take no lock with the one stable error, and keeps exactly one row', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      const answers = await Promise.allSettled([save(store, documentOf()), save(store, documentOf())]);
      const refused = answers.filter((answer) => answer.status === 'rejected');
      expect(refused.length).toBeLessThanOrEqual(1);
      for (const answer of refused) expect(answer.reason).toBeInstanceOf(SavedListTakenError);
    });
    expect(await count(database)).toBe(1);
  });

  it('refuses a list of an investigation that does not exist or of a saver who is not a user, and stores nothing', async () => {
    const database = await seeded();
    expect(await attempt(database.appUrl, INSERT, insertValues(documentOf(), randomUUID()))).toMatch(/foreign key/);
    expect(await attempt(database.appUrl, INSERT, insertValues(documentOf({ savedBy: randomUUID() })))).toMatch(/foreign key/);
    expect(await count(database)).toBe(0);
  });

  it('refuses every update of a stored row, by the application\'s login and by the owner\'s', async () => {
    const database = await seeded();
    const document = documentOf();
    await rows(database.appUrl, INSERT, insertValues(document));
    for (const url of [database.appUrl, database.ownerUrl]) {
      expect(await attempt(url, `UPDATE checked_lists SET plan_version = 'plan.2'`)).toMatch(/never changed/);
      expect(await attempt(url, `UPDATE checked_lists SET document = '{}'::jsonb`)).toMatch(/never changed/);
    }
    expect((await rows(database.ownerUrl, 'SELECT content_hash FROM checked_lists'))[0]?.['content_hash']).toBe(contentHashOf(document));
  });

  it('reads the list back equal, and the same nothing for an investigation with no list, an unknown one and a deleted one', async () => {
    const database = await seeded();
    const document = documentOf();
    await withStore(database, async (store) => {
      await save(store, document);
      expect(await store.readShown(FIRST, OWNER)).toEqual({ id: expect.any(String), document, saverName: 'One' });
      const misses = [await store.readShown(SECOND, OWNER), await store.readShown(randomUUID(), OWNER)];
      await rows(database.ownerUrl, `UPDATE investigations SET deleted_at = now() WHERE id = '${FIRST}'`);
      misses.push(await store.readShown(FIRST, OWNER));
      expect(misses).toEqual([undefined, undefined, undefined]);
    });
    expect((await rows(database.ownerUrl, 'SELECT content_hash FROM checked_lists'))[0]?.['content_hash']).toBe(contentHashOf(document));
  });

  it('says an investigation has a list to show exactly where a reader is shown one, closed or archived included, and none once it is deleted', async () => {
    const database = await seeded();
    await withStore(database, async (store) => {
      const before = await store.hasShown(FIRST);
      await save(store, documentOf());
      const found = [await store.hasShown(FIRST), (await store.readShown(FIRST, OTHER)) !== undefined, await store.hasShown(SECOND)];
      for (const status of ['closed', 'archived']) {
        await rows(database.ownerUrl, `UPDATE investigations SET status = '${status}' WHERE id = '${FIRST}'`);
        found.push(await store.hasShown(FIRST));
      }
      await rows(database.ownerUrl, `UPDATE investigations SET deleted_at = now() WHERE id = '${FIRST}'`);
      found.push(await store.hasShown(FIRST));
      expect([before, ...found]).toEqual([false, true, true, false, true, true, false]);
    });
  });

  it('reads a reader their own list of an investigation that holds several, else its newest, never one replaced and never by its identifier', async () => {
    const database = await seeded();
    const THIRD = '0192f000-0000-7000-8000-000000000003';
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ('${THIRD}', 'issuer', 'three', 'Three')`);
    const owners = documentOf();
    const replaced = documentOf({ savedBy: OTHER });
    const others = documentOf({ savedBy: OTHER });
    await withStore(database, async (store) => {
      await save(store, owners);
      await save(store, replaced);
      await save(store, others);
      expect(await store.readShown(FIRST, OWNER)).toEqual({ id: expect.any(String), document: owners, saverName: 'One' });
      expect(await store.readShown(FIRST, OTHER)).toEqual({ id: expect.any(String), document: others, saverName: 'Two' });
      expect(await store.readShown(FIRST, THIRD)).toEqual({ id: expect.any(String), document: others, saverName: 'Two' });
    });
    expect(JSON.stringify(await withStore(database, (store) => store.readShown(FIRST, THIRD)))).not.toContain(replaced.listId);
  });

  it('reads the person\'s own list back while the investigation is closed or archived', async () => {
    const database = await seeded();
    const document = documentOf();
    await withStore(database, async (store) => {
      await save(store, document);
      for (const status of ['closed', 'archived']) {
        await rows(database.ownerUrl, `UPDATE investigations SET status = '${status}' WHERE id = '${FIRST}'`);
        expect(await store.readShown(FIRST, OWNER)).toEqual({ id: expect.any(String), document, saverName: 'One' });
      }
    });
  });

  it('reads and holds the person\'s own investigation with its status and source identity, and the same nothing for another person\'s, an unknown and a deleted one', async () => {
    const database = await seeded();
    await rows(database.ownerUrl, `UPDATE investigations SET status = 'closed' WHERE id = '${SECOND}'`);
    await withStore(database, async (store) => {
      expect(await store.readInvestigation(FIRST, OWNER)).toEqual({ status: 'open', sourceIdentity: 'i' });
      expect(await store.readInvestigation(SECOND, OWNER)).toEqual({ status: 'closed', sourceIdentity: 'i' });
      expect(await store.transaction((work) => work.holdInvestigation(FIRST, OWNER))).toEqual({ status: 'open', sourceIdentity: 'i' });
      const misses = [await store.readInvestigation(FIRST, OTHER), await store.readInvestigation(randomUUID(), OWNER), await store.transaction((work) => work.holdInvestigation(FIRST, OTHER))];
      await rows(database.ownerUrl, `UPDATE investigations SET deleted_at = now() WHERE id = '${FIRST}'`);
      misses.push(await store.readInvestigation(FIRST, OWNER), await store.transaction((work) => work.holdInvestigation(FIRST, OWNER)));
      expect(misses).toEqual([undefined, undefined, undefined, undefined, undefined]);
    });
  });

  it('is removed by the purge of its investigation, with the purge\'s own event unchanged, and a failing hook keeps the investigation and its list', async () => {
    const database = await seeded();
    await rows(database.appUrl, INSERT, insertValues(documentOf()));
    await rows(database.ownerUrl, `UPDATE investigations SET deleted_at = now(), purge_after = now() - interval '1 second' WHERE id = '${FIRST}'`);
    const pool = new pg.Pool({ connectionString: database.appUrl });
    try {
      await expect(purgeExpiredInvestigations(pool, () => Promise.reject(new Error('the audit failed')))).rejects.toThrow('the audit failed');
      expect(await count(database)).toBe(1);
      const purged: string[] = [];
      expect(await purgeExpiredInvestigations(pool, (held) => Promise.resolve(void purged.push(held.id)))).toBe(1);
      expect(purged).toEqual([FIRST]);
      expect(await count(database)).toBe(0);
    } finally {
      await pool.end();
    }
  });

  it('applies in one run after every other file over existing rows, does nothing a second time, and is listed in the folder README', async () => {
    const before = readdirSync(PREVIEW_MIGRATIONS).filter((name) => name.endsWith('.sql') && name < MIGRATION).sort();
    const folder = mkdtempSync(join(tmpdir(), 'checked-lists-'));
    for (const name of before) copyFileSync(join(PREVIEW_MIGRATIONS, name), join(folder, name));
    const database = await seeded(undefined, loaderOf(folder));
    const kept = await rows(database.ownerUrl, 'SELECT * FROM investigations ORDER BY id');
    const upgrade = await migrateOn(database, loader);
    expect([upgrade.code, upgrade.stderr]).toEqual([0, '']);
    const applied = (await rows(database.ownerUrl, 'SELECT name FROM kysely_migration_ee ORDER BY name')).map((row) => String(row['name']));
    expect(applied.indexOf(MIGRATION.replace(/\.sql$/, ''))).toBe(before.length);
    expect(await rows(database.ownerUrl, 'SELECT * FROM investigations ORDER BY id')).toEqual(kept);
    const again = await migrateOn(database, loader);
    expect([again.code, again.stderr]).toEqual([0, '']);
    expect((await rows(database.ownerUrl, 'SELECT name FROM kysely_migration_ee ORDER BY name')).map((row) => String(row['name']))).toEqual(applied);
    expect(readFileSync(join(PREVIEW_MIGRATIONS, 'README.md'), 'utf8')).toContain(`\`${MIGRATION}\``);
  });
});
