import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { addFiles, fixtureFolder, removeFixtureFolders, rows, runInProcess, snapshot } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const EE_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const EE_FILES = readdirSync(EE_MIGRATIONS).filter((name) => name.endsWith('.sql')).sort();
const EE_NAMES = EE_FILES.map((name) => name.replace(/\.sql$/, ''));
/** The image's loader: the one extension, with the enterprise migration folder it ships. */
const loaderOf = (directory: string): ExtensionLoader => ({ load: () => Promise.resolve({ name: 'image', routeGroups: [], migrationsDirectory: directory }) });
const IMAGE = loaderOf(EE_MIGRATIONS);

const OWNER = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const SEEDED_TABLES = ['users', 'sources', 'investigations'] as const;

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
});

const envOf = (database: TestDatabase, extra: Record<string, string> = {}) => ({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, ...extra });
/** The default value: no AI setting at all, so the agent is on and the extension's migrations run. */
const migrateDefault = (database: TestDatabase, loader: ExtensionLoader = IMAGE) => runInProcess(envOf(database), SHIPPED, { extensionLoader: loader });
const eeHistory = async (database: TestDatabase) => (await rows(database.ownerUrl, 'SELECT name FROM kysely_migration_ee ORDER BY name')).map((row) => String(row['name']));
const tableRows = async (database: TestDatabase, table: string) => JSON.stringify(await rows(database.ownerUrl, `SELECT * FROM ${table} ORDER BY 1`));
/** Columns, indexes and constraints of every table of the schema, which the snapshot of the folder does not hold. */
const shape = async (database: TestDatabase) =>
  JSON.stringify({
    columns: await rows(database.ownerUrl, `SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' ORDER BY 1, 2`),
    indexes: await rows(database.ownerUrl, `SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public' ORDER BY 1, 2`),
    constraints: await rows(database.ownerUrl, `SELECT conrelid::regclass::text AS on_table, conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE connamespace = 'public'::regnamespace ORDER BY 1, 2`),
  });

/** A database as today's main leaves it: the application migrations only (the agent switched off, the extension never loaded), with rows in it. */
async function atTodaysMain(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  let loads = 0;
  const counting: ExtensionLoader = { load: () => (loads++, IMAGE.load()) };
  const result = await runInProcess(envOf(database, { NEBURYX_AGENT_ENABLED: 'off' }), SHIPPED, { extensionLoader: counting });
  expect([result.code, result.stderr, loads]).toEqual([0, '', 0]);
  expect((await rows(database.ownerUrl, `SELECT to_regclass('public.kysely_migration_ee') IS NULL AS absent`))[0]?.['absent']).toBe(true);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ('${OWNER}', 'issuer', 'one', 'One')`);
  await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('alpha', 'alpha', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')`);
  await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${INVESTIGATION}', 'alpha', 'i', '${OWNER}', 'Account')`);
  return database;
}

describe('the extension migrations under the default value', () => {
  it('stops with a plain message naming a failing migration, no SQL and no value, keeping the application migrations and, by the folder\'s rule, none of the extension step\'s', async () => {
    const database = await atTodaysMain();
    const failing = fixtureFolder(Object.fromEntries(EE_FILES.map((name) => [name, readFileSync(join(EE_MIGRATIONS, name), 'utf8')])));
    addFiles(failing, { '9999-bad.sql': "INSERT INTO no_such_table VALUES ('secret-value');" });
    const result = await migrateDefault(database, loaderOf(failing));
    expect(result.code).toBe(1);
    expect(result.stderr).toContain('9999-bad');
    expect(result.stderr).toContain('application migrations and the job queue step of this run are applied');
    for (const text of ['secret-value', 'no_such_table', 'INSERT']) expect(result.stderr).not.toContain(text);
    // the extension step runs in one transaction: a failure leaves none of its migrations, and the application's stay
    expect(await eeHistory(database)).toEqual([]);
    expect((await rows(database.ownerUrl, `SELECT to_regclass('public.agent_runs') IS NULL AS absent`))[0]?.['absent']).toBe(true);
    for (const table of SEEDED_TABLES) expect(JSON.parse(await tableRows(database, table))).toHaveLength(1);
  });

  it('alters, drops or locks no table that an application migration created', () => {
    const created = new Set(EE_FILES.flatMap((name) => [...readFileSync(join(EE_MIGRATIONS, name), 'utf8').matchAll(/CREATE TABLE (?!IF NOT EXISTS)(\w+)/g)].map((match) => match[1])));
    const touched = EE_FILES.flatMap((name) => [...readFileSync(join(EE_MIGRATIONS, name), 'utf8').matchAll(/^\s*(?:ALTER TABLE|DROP TABLE|LOCK TABLE|TRUNCATE)\s+(?:IF EXISTS\s+)?(\w+)/gim)].map((match) => [name, match[1]]));
    expect(touched.length).toBeGreaterThan(0);
    expect(touched.filter(([, table]) => !created.has(table))).toEqual([]);
  });

  it('installs fresh: the application and the extension migrations in order, and a second run changes nothing', async () => {
    const database = await postgres.newDatabase();
    const first = await migrateDefault(database);
    expect([first.code, first.stderr]).toEqual([0, '']);
    expect(await eeHistory(database)).toEqual(EE_NAMES);
    const before = [await snapshot(database), await shape(database)];
    const second = await migrateDefault(database);
    expect([second.code, second.stdout]).toEqual([0, 'nothing to apply\n']);
    expect([await snapshot(database), await shape(database)]).toEqual(before);
  });

  it('upgrades a database at today\'s main: applies the extension migrations in order, keeps every row and the privileges of the existing tables, ends at the fresh schema, and a second run changes nothing', async () => {
    const database = await atTodaysMain();
    const existing = async () => ({
      rows: await Promise.all(SEEDED_TABLES.map((table) => tableRows(database, table))),
      privileges: await rows(database.ownerUrl, `SELECT c.relname, c.relacl::text AS acl FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace AND c.relkind IN ('r', 'S', 'v') ORDER BY 1`),
    });
    const before = await existing();
    const upgrade = await migrateDefault(database);
    expect([upgrade.code, upgrade.stderr, upgrade.stdout]).toEqual([0, '', `applied ${EE_NAMES.join(', ')}\n`]);
    expect(await eeHistory(database)).toEqual(EE_NAMES);
    const after = await existing();
    expect(after.rows).toEqual(before.rows);
    const kept = new Set(before.privileges.map((row) => row['relname']));
    expect(after.privileges.filter((row) => kept.has(row['relname']))).toEqual(before.privileges);

    const fresh = await postgres.newDatabase();
    expect((await migrateDefault(fresh)).code).toBe(0);
    expect(await shape(database)).toBe(await shape(fresh));
    const upgraded = await snapshot(database);
    const second = await migrateDefault(database);
    expect([second.code, second.stdout]).toEqual([0, 'nothing to apply\n']);
    expect(await snapshot(database)).toBe(upgraded);
  });
});
