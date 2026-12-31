import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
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
const loaderOf = (directory: string): ExtensionLoader => ({ load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: directory }) });
const loader = loaderOf(PREVIEW_MIGRATIONS);
const MIGRATION = '0022-evidence-packs.sql';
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

const migrateOn = (database: TestDatabase, extensionLoader: ExtensionLoader) => runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader });

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await migrateOn(database, loader);
  expect([result.code, result.stderr]).toEqual([0, '']);
  return database;
}

const INSERT = `INSERT INTO evidence_packs (pack_id, investigation_id, source_id, created_by, created_at, size_bytes, sha256, storage_key) VALUES ($1, $2, 'alpha', 'person-1', '2026-12-10T10:00:00Z', $3, $4, $5)`;
const values = (packId: string, overrides: { size?: number; sha?: string; investigation?: string } = {}) => [packId, overrides.investigation ?? randomUUID(), overrides.size ?? 1200, overrides.sha ?? HASH, `${packId}.zip`];
const count = async (database: TestDatabase): Promise<number> => Number((await rows(database.ownerUrl, 'SELECT count(*)::int AS n FROM evidence_packs'))[0]?.['n']);

describe('the table of the stored evidence packs', () => {
  it('has the columns of a pack record and the index for the list by investigation and time', async () => {
    const database = await migrated();
    const columns = (await rows(database.ownerUrl, `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'evidence_packs' ORDER BY ordinal_position`)).map((row) => String(row['column_name']));
    expect(columns).toEqual(['pack_id', 'investigation_id', 'source_id', 'created_by', 'created_at', 'size_bytes', 'sha256', 'storage_key', 'source_identity_hash', 'policy_version', 'zip_sha256']);
    const indexes = (await rows(database.ownerUrl, `SELECT indexdef FROM pg_indexes WHERE tablename = 'evidence_packs'`)).map((row) => String(row['indexdef']));
    expect(indexes.some((definition) => /\(investigation_id, created_at DESC, pack_id\)/.test(definition))).toBe(true);
  });

  it('refuses every update and delete of a stored row, by the application login and by the owner, and leaves the row', async () => {
    const database = await migrated();
    await rows(database.appUrl, INSERT, values('pack-1'));
    for (const url of [database.appUrl, database.ownerUrl]) {
      expect(await attempt(url, `UPDATE evidence_packs SET size_bytes = 1 WHERE pack_id = 'pack-1'`)).toMatch(/permission denied|never changed or removed/);
      expect(await attempt(url, `DELETE FROM evidence_packs WHERE pack_id = 'pack-1'`)).toMatch(/permission denied|never changed or removed/);
    }
    expect(await attempt(database.ownerUrl, `UPDATE evidence_packs SET size_bytes = 1 WHERE pack_id = 'pack-1'`)).toMatch(/never changed or removed/);
    expect(await attempt(database.ownerUrl, `DELETE FROM evidence_packs WHERE pack_id = 'pack-1'`)).toMatch(/never changed or removed/);
    expect((await rows(database.ownerUrl, `SELECT size_bytes::int AS size FROM evidence_packs WHERE pack_id = 'pack-1'`))[0]?.['size']).toBe(1200);
  });

  it('refuses TRUNCATE to the application login and gives it INSERT and SELECT only', async () => {
    const database = await migrated();
    await rows(database.appUrl, INSERT, values('pack-1'));
    expect(await attempt(database.appUrl, 'TRUNCATE evidence_packs')).toMatch(/permission denied/);
    expect(await count(database)).toBe(1);
    const rights = (await rows(database.ownerUrl, `SELECT privilege_type FROM information_schema.role_table_grants WHERE table_name = 'evidence_packs' AND grantee = '${database.appRole}' ORDER BY privilege_type`)).map((row) => String(row['privilege_type']));
    expect(rights).toEqual(['INSERT', 'SELECT']);
  });

  it('refuses a second row with the same pack id', async () => {
    const database = await migrated();
    await rows(database.appUrl, INSERT, values('pack-1'));
    expect(await attempt(database.appUrl, INSERT, values('pack-1'))).toMatch(/evidence_packs_pkey/);
    expect(await count(database)).toBe(1);
  });

  it.each([['a hash that is not 64 lowercase hex', { sha: 'A'.repeat(64) }, /evidence_packs_sha256_form/], ['a short hash', { sha: 'a'.repeat(63) }, /evidence_packs_sha256_form/], ['a negative size', { size: -1 }, /evidence_packs_size_form/]])('refuses %s', async (_name, overrides, pattern) => {
    const database = await migrated();
    expect(await attempt(database.appUrl, INSERT, values('pack-1', overrides))).toMatch(pattern);
    expect(await count(database)).toBe(0);
  });

  it('refuses an empty pack id and an absolute storage key', async () => {
    const database = await migrated();
    expect(await attempt(database.appUrl, INSERT, values(''))).toMatch(/evidence_packs_pack_id_form/);
    expect(await attempt(database.appUrl, INSERT, ['pack-1', randomUUID(), 1, HASH, '/etc/pack-1.zip'])).toMatch(/evidence_packs_storage_key_form/);
  });

  it('keeps the row when the investigation it names is deleted, because the table has no foreign key', async () => {
    const database = await migrated();
    const foreign = await rows(database.ownerUrl, `SELECT count(*)::int AS n FROM pg_constraint WHERE conrelid = 'public.evidence_packs'::regclass AND contype = 'f'`);
    expect(foreign[0]?.['n']).toBe(0);
    const owner = randomUUID();
    const investigation = randomUUID();
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ('${owner}', 'issuer', 'one', 'One')`);
    await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('alpha', 'alpha', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')`);
    await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${investigation}', 'alpha', 'i', '${owner}', 'A title')`);
    await rows(database.appUrl, INSERT, values('pack-1', { investigation }));
    await rows(database.ownerUrl, `DELETE FROM investigations WHERE id = '${investigation}'`);
    expect(await count(database)).toBe(1);
  });

  it('applies alone over a database that has 0001 to 0021, does nothing a second time, and is listed in the folder README with its rollback note', async () => {
    const before = readdirSync(PREVIEW_MIGRATIONS).filter((name) => name.endsWith('.sql') && name < MIGRATION).sort();
    const folder = mkdtempSync(join(tmpdir(), 'evidence-packs-'));
    for (const name of before) copyFileSync(join(PREVIEW_MIGRATIONS, name), join(folder, name));
    const database = await postgres.newDatabase();
    expect((await migrateOn(database, loaderOf(folder))).code).toBe(0);
    const earlier = (await rows(database.ownerUrl, 'SELECT name FROM kysely_migration_ee ORDER BY name')).map((row) => String(row['name']));
    expect(earlier).not.toContain(MIGRATION.replace(/\.sql$/, ''));
    expect((await migrateOn(database, loader)).code).toBe(0);
    const applied = (await rows(database.ownerUrl, 'SELECT name FROM kysely_migration_ee ORDER BY name')).map((row) => String(row['name']));
    expect(applied).toEqual([...earlier, MIGRATION.replace(/\.sql$/, ''), '0023-evidence-packs-purge', '0024-evidence-packs-binding', '0025-evidence-pack-list', '0026-sessions', '0027-local-credentials', '0028-user-invites', '0030-sign-in-commits', '0031-one-open-recovery-link', '0032-teams', '0033-break-glass-unlock', '0039-source-grants', '0041-assistant-turn-policy-version', '0046-agent-run-check-cause', '0048-agent-run-hidden-types', '0051-source-limits', '0054-assistant-thread-retention', '0055-team-names']);
    expect((await migrateOn(database, loader)).code).toBe(0);
    expect((await rows(database.ownerUrl, 'SELECT name FROM kysely_migration_ee ORDER BY name')).map((row) => String(row['name']))).toEqual(applied);
    expect(readFileSync(join(PREVIEW_MIGRATIONS, 'README.md'), 'utf8')).toContain(`\`${MIGRATION}\``);
    expect(readFileSync(join(PREVIEW_MIGRATIONS, MIGRATION), 'utf8')).toMatch(/Rolled back by dropping the table and the function/);
  });
  it('leaves a row made on 0023 with the three new columns empty, and the table still refuses to change or remove it', async () => {
    const before = readdirSync(PREVIEW_MIGRATIONS).filter((name) => name.endsWith('.sql') && name <= '0023-evidence-packs-purge.sql').sort();
    const folder = mkdtempSync(join(tmpdir(), 'evidence-packs-0023-'));
    for (const name of before) copyFileSync(join(PREVIEW_MIGRATIONS, name), join(folder, name));
    const database = await postgres.newDatabase();
    expect((await migrateOn(database, loaderOf(folder))).code).toBe(0);
    await rows(database.ownerUrl, INSERT, values('old-pack'));
    expect((await migrateOn(database, loader)).code).toBe(0);
    const [row] = await rows(database.ownerUrl, `SELECT source_identity_hash, policy_version, zip_sha256 FROM evidence_packs WHERE pack_id = 'old-pack'`);
    expect(row).toEqual({ source_identity_hash: null, policy_version: null, zip_sha256: null });
    for (const [url, statement] of [[database.ownerUrl, `UPDATE evidence_packs SET zip_sha256 = '${HASH}' WHERE pack_id = 'old-pack'`], [database.ownerUrl, `DELETE FROM evidence_packs WHERE pack_id = 'old-pack'`], [database.appUrl, `UPDATE evidence_packs SET sha256 = '${HASH}'`]] as const) {
      expect(await attempt(url, statement)).not.toBe('allowed');
    }
    expect(await count(database)).toBe(1);
    expect((await rows(database.ownerUrl, `SELECT zip_sha256 FROM evidence_packs WHERE pack_id = 'old-pack'`))[0]).toEqual({ zip_sha256: null });
  });
});
