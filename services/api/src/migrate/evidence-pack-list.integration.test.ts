import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { attempt, fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };
const HASH = 'a'.repeat(64);

let postgres: TestPostgres;
beforeAll(async () => {
  postgres = await startPostgres();
});
afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
});

const migrateOn = (database: TestDatabase) => runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await migrateOn(database);
  expect([result.code, result.stderr]).toEqual([0, '']);
  return database;
}

const INSERT_PACK = `INSERT INTO evidence_packs (pack_id, investigation_id, source_id, created_by, created_at, size_bytes, sha256, storage_key) VALUES ($1, $2, 'alpha', 'person-1', '2026-12-10T10:00:00Z', 1200, $3, $4)`;
const FINDING = `INSERT INTO evidence_pack_findings (pack_id, kind) VALUES ($1, 'damaged') ON CONFLICT DO NOTHING`;
const findings = async (database: TestDatabase): Promise<number> => Number((await rows(database.ownerUrl, 'SELECT count(*)::int AS n FROM evidence_pack_findings'))[0]?.['n']);

describe('the index and the table the list of evidence packs reads', () => {
  it('has the index of a person newest first and the columns of a finding', async () => {
    const database = await migrated();
    const indexes = (await rows(database.ownerUrl, `SELECT indexdef FROM pg_indexes WHERE tablename = 'evidence_packs'`)).map((row) => String(row['indexdef']));
    expect(indexes.some((definition) => /\(created_by, created_at DESC, pack_id\)/.test(definition))).toBe(true);
    const columns = (await rows(database.ownerUrl, `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'evidence_pack_findings' ORDER BY ordinal_position`)).map((row) => String(row['column_name']));
    expect(columns).toEqual(['pack_id', 'kind', 'found_at']);
  });

  it('keeps one finding per pack and kind, and a second insert adds none and raises nothing', async () => {
    const database = await migrated();
    await rows(database.appUrl, FINDING, ['pack-1']);
    await rows(database.appUrl, FINDING, ['pack-1']);
    expect(await findings(database)).toBe(1);
    expect(await attempt(database.appUrl, `INSERT INTO evidence_pack_findings (pack_id, kind) VALUES ('pack-2', 'other')`)).toMatch(/evidence_pack_findings_kind_form/);
  });

  it('refuses update, delete and truncate to the application login and to the owner, and gives the login INSERT and SELECT only', async () => {
    const database = await migrated();
    await rows(database.appUrl, FINDING, ['pack-1']);
    expect(await attempt(database.appUrl, `UPDATE evidence_pack_findings SET kind = 'damaged'`)).toMatch(/permission denied/);
    expect(await attempt(database.appUrl, 'DELETE FROM evidence_pack_findings')).toMatch(/permission denied/);
    expect(await attempt(database.appUrl, 'TRUNCATE evidence_pack_findings')).toMatch(/permission denied/);
    expect(await attempt(database.ownerUrl, `UPDATE evidence_pack_findings SET kind = 'damaged'`)).toMatch(/never changed or removed/);
    expect(await attempt(database.ownerUrl, 'DELETE FROM evidence_pack_findings')).toMatch(/never changed or removed/);
    expect(await findings(database)).toBe(1);
    const rights = (await rows(database.ownerUrl, `SELECT privilege_type FROM information_schema.role_table_grants WHERE table_name = 'evidence_pack_findings' AND grantee = '${database.appRole}' ORDER BY privilege_type`)).map((row) => String(row['privilege_type']));
    expect(rights).toEqual(['INSERT', 'SELECT']);
  });

  it('upgrades a database that holds packs without changing a row, and a second run changes nothing', async () => {
    const database = await postgres.newDatabase();
    const first = await migrateOn(database);
    expect(first.code).toBe(0);
    await rows(database.appUrl, INSERT_PACK, ['pack-1', randomUUID(), HASH, 'pack-1.zip']);
    const before = await rows(database.ownerUrl, 'SELECT * FROM evidence_packs');
    const second = await migrateOn(database);
    expect([second.code, second.stderr]).toEqual([0, '']);
    expect(await rows(database.ownerUrl, 'SELECT * FROM evidence_packs')).toEqual(before);
    expect(await findings(database)).toBe(0);
  });

  it('leaves the trigger and the rights of evidence_packs as they were', async () => {
    const database = await migrated();
    await rows(database.appUrl, INSERT_PACK, ['pack-1', randomUUID(), HASH, 'pack-1.zip']);
    expect(await attempt(database.appUrl, `UPDATE evidence_packs SET size_bytes = 1`)).toMatch(/permission denied|never changed or removed/);
    const rights = (await rows(database.ownerUrl, `SELECT privilege_type FROM information_schema.role_table_grants WHERE table_name = 'evidence_packs' AND grantee = '${database.appRole}' ORDER BY privilege_type`)).map((row) => String(row['privilege_type']));
    expect(rights).toEqual(['INSERT', 'SELECT']);
  });

  it('reads 60 packs of one person in three keyset pages, newest first with ties by pack id, each once', async () => {
    const database = await migrated();
    // every two packs share a time, so the tie by id is exercised across a page edge
    await rows(
      database.ownerUrl,
      `INSERT INTO evidence_packs (pack_id, investigation_id, source_id, created_by, created_at, size_bytes, sha256, storage_key)
       SELECT 'pack-' || lpad(n::text, 3, '0'), gen_random_uuid()::text, 'alpha', CASE WHEN n % 5 = 0 THEN 'person-2' ELSE 'person-1' END, timestamptz '2026-12-10T10:00:00Z' + (n / 2) * interval '1 second', 1200, $1, 'k-' || n
       FROM generate_series(1, 75) AS n`,
      [HASH],
    );
    const page = `SELECT pack_id, created_at FROM evidence_packs WHERE created_by = 'person-1' AND ($1::timestamptz IS NULL OR created_at < $1 OR (created_at = $1 AND pack_id > $2)) ORDER BY created_at DESC, pack_id ASC LIMIT 25`;
    const seen: string[] = [];
    let after: [string | null, string | null] = [null, null];
    for (let round = 0; round < 3; round += 1) {
      const found = await rows(database.appUrl, page, after);
      expect(found).toHaveLength(round < 2 ? 25 : 10);
      seen.push(...found.map((row) => String(row['pack_id'])));
      const last = found.at(-1);
      after = [new Date(last?.['created_at'] as string | Date).toISOString(), String(last?.['pack_id'])];
    }
    expect(new Set(seen).size).toBe(60);
    expect(seen.every((id) => Number(id.slice(5)) % 5 !== 0)).toBe(true);
  });
});
