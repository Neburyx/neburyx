import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { effectiveRulesOf } from '../mapping/type-rules.js';
import { foldersUpTo, migratePlain } from '../testing/audit-fixtures.js';
import { auditRollbackScript } from '../testing/audit-rollback.js';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { hiddenSource } from '../testing/hidden-types-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { runTypeRulesCommand } from '../type-rules/command.js';

const MIGRATION = fileURLToPath(new URL('../../migrations/0050-recorded-type-rules.sql', import.meta.url));
const BEFORE = '0049';
const ADDED = '0050';
const RULE = { viewer: { entities: ['member'], relationships: ['OWNS'] } };

let postgres: TestPostgres;
const folder = mkdtempSync(join(tmpdir(), 'type-rules-database-'));

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  rmSync(folder, { recursive: true, force: true });
});

const fileText = (rule: unknown): string => stringify({ auth: { mode: 'user_based' }, sources: [hiddenSource(rule === undefined ? {} : { hidden_types: rule })] }, { aliasDuplicateObjects: false, blockQuote: false });

async function typeRules(database: TestDatabase, rule: unknown): Promise<{ readonly code: number; readonly out: string; readonly err: string }> {
  const file = join(folder, 'neburyx.yaml');
  writeFileSync(file, fileText(rule));
  let out = '';
  let err = '';
  const code = await runTypeRulesCommand([], { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file }, { stdout: { write: (text) => (out += text) }, stderr: { write: (text) => (err += text) } });
  return { code, out, err };
}

async function record(database: TestDatabase, rule: unknown): Promise<void> {
  const recorded = effectiveRulesOf(parseMapping(fileText(rule), 'neburyx.yaml'));
  for (const [sourceId, rules] of Object.entries(recorded)) await rows(database.ownerUrl, 'INSERT INTO recorded_type_rules (source_id, rules) VALUES ($1, $2::jsonb)', [sourceId, JSON.stringify(rules)]);
}

const stored = (database: TestDatabase) => rows(database.ownerUrl, 'SELECT source_id, rules FROM recorded_type_rules ORDER BY source_id');
const columns = (database: TestDatabase) => rows(database.ownerUrl, `SELECT table_name, column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name <> 'recorded_type_rules' ORDER BY table_name, ordinal_position`);
const tables = async (database: TestDatabase) => (await rows(database.ownerUrl, `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name`)).map((row) => String(row['table_name']));

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  expect((await migratePlain(database)).code).toBe(0);
  return database;
}

describe('the migration of the recorded rules', () => {
  it('adds one table with no foreign key from it or to it, and changes no other table or row', async () => {
    const database = await postgres.newDatabase();
    expect((await migratePlain(database, foldersUpTo(BEFORE))).code).toBe(0);
    await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, synthetic, config_hash, identity_hash, state) VALUES ('demo', 'demo', 'neo4j', 'neo4j://graph.example.test', 'neo4j', '{}'::jsonb, true, 'c', 'i', 'unknown')`);
    const before = { tables: await tables(database), columns: await columns(database), sources: await rows(database.ownerUrl, 'SELECT * FROM sources') };

    expect((await migratePlain(database, foldersUpTo(ADDED))).code).toBe(0);

    expect((await tables(database)).filter((table) => !before.tables.includes(table))).toEqual(['recorded_type_rules']);
    expect(await columns(database)).toEqual(before.columns);
    expect(await rows(database.ownerUrl, 'SELECT * FROM sources')).toEqual(before.sources);
    expect(await rows(database.ownerUrl, `SELECT conname FROM pg_constraint WHERE contype = 'f' AND (conrelid = 'recorded_type_rules'::regclass OR confrelid = 'recorded_type_rules'::regclass)`)).toEqual([]);
  });

  it('runs again on a database that holds the table and its rows, and keeps them', async () => {
    const database = await migrated();
    await record(database, RULE);
    const before = await stored(database);
    await rows(database.ownerUrl, readFileSync(MIGRATION, 'utf8'));
    expect(await stored(database)).toEqual(before);
  });
});

describe('type-rules on a migrated database that no API has started on', () => {
  it('says that a rule with no record, and then a differing one, is not recorded, that a matching one is, and writes nothing', async () => {
    const database = await migrated();
    expect(await rows(database.ownerUrl, 'SELECT * FROM deployment')).toEqual([]);

    const absent = await typeRules(database, RULE);
    expect(absent).toMatchObject({ code: 0, err: '' });
    expect(absent.out).toContain('viewer (not as recorded):');

    await record(database, RULE);
    const before = await stored(database);
    const matching = await typeRules(database, RULE);
    expect(matching).toMatchObject({ code: 0, err: '' });
    expect(matching.out).toContain('the file is what is recorded');

    const differing = await typeRules(database, { viewer: { entities: ['item'] } });
    expect(differing.code).toBe(0);
    expect(differing.out).toContain('the file is not what is recorded');

    expect(await stored(database)).toEqual(before);
    expect(await rows(database.ownerUrl, 'SELECT * FROM deployment')).toEqual([]);
    expect(await rows(database.ownerUrl, 'SELECT * FROM sources')).toEqual([]);
  });

  it('cannot compare on a database that was not migrated', async () => {
    const result = await typeRules(await postgres.newDatabase(), RULE);
    expect(result).toMatchObject({ code: 1, err: 'cannot compare with the recorded rules: the database schema is behind this version; run neburyx migrate\n' });
  });

  it('fails the read of a row it cannot read, and does not take it for no rules', async () => {
    const database = await migrated();
    await rows(database.ownerUrl, `INSERT INTO recorded_type_rules (source_id, rules) VALUES ('demo', '{"viewer": {"other": []}}'::jsonb)`);
    const result = await typeRules(database, undefined);
    expect(result).toMatchObject({ code: 1, err: 'cannot compare with the recorded rules: the recorded rules could not be read\n' });
  });

  it('still says, after the rollback script and migrate, that a file without a recorded rule is not what is recorded', async () => {
    const database = await migrated();
    await record(database, RULE);
    const client = new pg.Client({ connectionString: database.ownerUrl });
    await client.connect();
    try {
      await client.query(auditRollbackScript());
    } finally {
      await client.end();
    }
    expect((await migratePlain(database)).code).toBe(0);

    const result = await typeRules(database, undefined);
    expect(result).toMatchObject({ code: 0, err: '' });
    expect(result.out).toContain('viewer (not as recorded): nothing hidden');
  });
});
