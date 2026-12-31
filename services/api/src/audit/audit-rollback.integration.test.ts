import pg from 'pg';
import { AGENT_RUN_CAUSES } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attempt, removeFixtureFolders, rows } from '../testing/database.js';
import { auditRollbackScript, ROLLED_BACK_EE_MIGRATIONS } from '../testing/audit-rollback.js';
import { eventDigest, foldersUpTo, LATEST_BEFORE_PARTITIONS, migratePlain, migrateWithEe, seedEvents } from '../testing/audit-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

async function rollback(database: TestDatabase): Promise<string> {
  const client = new pg.Client({ connectionString: database.ownerUrl });
  await client.connect();
  try {
    await client.query(auditRollbackScript());
    return 'rolled back';
  } catch (error) {
    await client.query('ROLLBACK').catch(() => undefined);
    return error instanceof Error ? error.message : 'failed';
  } finally {
    await client.end();
  }
}

const NOW = new Date().toISOString();
const EVENTS = [{ at: NOW }, { at: NOW, action: 'graph.expand' }, { at: NOW, actorRole: null }];

async function upgraded(over: { ee?: boolean } = {}): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const migrate = over.ee === true ? migrateWithEe : migratePlain;
  expect((await migrate(database, foldersUpTo(LATEST_BEFORE_PARTITIONS))).code).toBe(0);
  await seedEvents(database, EVENTS);
  expect((await migrate(database)).code).toBe(0);
  return database;
}

const eeNames = async (database: TestDatabase) => (await rows(database.ownerUrl, 'SELECT name FROM kysely_migration_ee ORDER BY name')).map((row) => String(row['name']));

type RunCauses = readonly [state: string, cause: string | null, closingState: string | null, closingCause: string | null];

/** A run with these causes and no person or investigation behind it: the script reads neither, so the foreign keys are left unchecked for the insert. */
async function seedRun(database: TestDatabase, [state, cause, closingState, closingCause]: RunCauses): Promise<string> {
  const client = new pg.Client({ connectionString: database.adminUrl });
  await client.connect();
  try {
    await client.query('SET session_replication_role = replica');
    const inserted = await client.query(
      `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, state, cause, closing_state, closing_cause, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, step_summary, started_at, deadline_at)
       VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'bank', false, 'policy', 'mapping', '', $1, $2, $3, $4, 1, 1, 1, 1, 1, '[]'::jsonb, now(), now()) RETURNING id`,
      [state, cause, closingState, closingCause],
    );
    return String(inserted.rows[0]?.['id']);
  } finally {
    await client.end();
  }
}

/** The causes each of the two constraints of `agent_runs` accepts, by the constraint's name. */
async function acceptedCauses(database: TestDatabase): Promise<Readonly<Record<string, readonly string[]>>> {
  const found = await rows(database.ownerUrl, `SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'agent_runs'::regclass AND conname IN ('agent_runs_cause_known', 'agent_runs_closing_cause_known')`);
  return Object.fromEntries(found.map((row) => [String(row['conname']), [...String(row['definition']).matchAll(/'([^']+)'::text/gu)].map((match) => match[1] ?? '')]));
}

const bothAccept = (causes: readonly string[]) => ({ agent_runs_cause_known: causes, agent_runs_closing_cause_known: causes });

const relkind = async (database: TestDatabase) => String((await rows(database.ownerUrl, `SELECT relkind FROM pg_class WHERE relname = 'audit_events'`))[0]?.['relkind']);
const indexNames = async (database: TestDatabase) => (await rows(database.ownerUrl, `SELECT indexname FROM pg_indexes WHERE tablename = 'audit_events' ORDER BY 1`)).map((row) => String(row['indexname']));
const auditNames = async (database: TestDatabase) => (await rows(database.ownerUrl, `SELECT name FROM kysely_migration WHERE name LIKE '%audit%' ORDER BY name`)).map((row) => String(row['name']));

describe('the rollback script of docs/audit-storage.md', () => {
  it('gives back a plain table with every event unchanged, its primary key, its indexes and the old rights, and none of the new objects', async () => {
    const database = await upgraded();
    const digest = await eventDigest(database);
    const indexesBefore = (await indexNames(database)).filter((name) => name !== 'audit_events_pkey');
    expect(await relkind(database)).toBe('p');
    expect(await rollback(database)).toBe('rolled back');
    expect(await relkind(database)).toBe('r');
    expect(await eventDigest(database)).toBe(digest);
    expect(await indexNames(database)).toEqual(['audit_events_pkey', ...indexesBefore].sort());
    expect(await rows(database.ownerUrl, `SELECT inhrelid FROM pg_inherits WHERE inhparent = 'audit_events'::regclass`)).toEqual([]);
    expect(await rows(database.ownerUrl, `SELECT relname FROM pg_class WHERE relname LIKE 'audit_events_y%' OR relname = 'audit_seals' OR relname = 'audit_retention_state' OR relname = 'pattern_history_purges' OR relname = 'audit_events_plain'`)).toEqual([]);
    const [trigger] = await rows(database.ownerUrl, `SELECT prosrc, proconfig FROM pg_proc WHERE proname = 'pattern_events_are_append_only'`);
    expect(String(trigger?.['prosrc'])).not.toContain('pattern_history_purges');
    expect(trigger?.['proconfig']).toBeNull();
    expect(await rows(database.ownerUrl, `SELECT proname FROM pg_proc WHERE proname IN ('audit_append', 'audit_create_partition', 'audit_partition_ensure', 'audit_drop_partition', 'audit_purge_pattern_events', 'audit_lock_key')`)).toEqual([]);
    expect(await auditNames(database)).toEqual(['0023-audit-events', '0029-audit-role-optional']);
    const key = await rows(database.ownerUrl, `SELECT a.attname FROM pg_index i JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = ANY (i.indkey) WHERE i.indrelid = 'audit_events'::regclass AND i.indisprimary ORDER BY array_position(i.indkey::int2[], a.attnum)`);
    expect(key.map((row) => row['attname'])).toEqual(['at', 'id']);
    const insert = `INSERT INTO audit_events (id, actor_id, actor_role, action, result, trace_id) VALUES (gen_random_uuid(), gen_random_uuid(), 'viewer', 'entity.load', 'success', 'tr-after')`;
    expect(await attempt(database.appUrl, insert)).toBe('allowed');
    expect(await attempt(database.appUrl, 'SELECT count(*) FROM audit_events')).toBe('allowed');
    for (const statement of [`UPDATE audit_events SET action = 'x'`, 'DELETE FROM audit_events', 'TRUNCATE audit_events']) expect(await attempt(database.appUrl, statement), statement).toContain('permission denied');
  });

  it('leaves a database that the migrations of the release before accept as it is, and the next migrate converts it again and keeps every event', async () => {
    const database = await upgraded();
    expect(await rollback(database)).toBe('rolled back');
    expect((await migratePlain(database, foldersUpTo(LATEST_BEFORE_PARTITIONS))).code).toBe(0);
    expect(await attempt(database.appUrl, `INSERT INTO audit_events (id, actor_id, actor_role, action, result, trace_id) VALUES (gen_random_uuid(), gen_random_uuid(), 'viewer', 'entity.load', 'success', 'tr-between')`)).toBe('allowed');
    const digest = await eventDigest(database);
    expect((await migratePlain(database)).code).toBe(0);
    expect(await relkind(database)).toBe('p');
    expect(await eventDigest(database)).toBe(digest);
    expect(await auditNames(database)).toHaveLength(7);
  });

  it('gives back the right to read to every role that had it, and the right to insert to the application role only', async () => {
    const database = await upgraded();
    const reader = `reader_${Math.random().toString(16).slice(2, 10)}`;
    await rows(database.adminUrl, `CREATE ROLE ${reader}`);
    try {
      await rows(database.ownerUrl, `GRANT SELECT ON audit_events TO ${reader}`);
      expect(await rollback(database)).toBe('rolled back');
      const rights = await rows(database.ownerUrl, `SELECT has_table_privilege($1, 'audit_events', 'SELECT') AS can_read, has_table_privilege($1, 'audit_events', 'INSERT') AS can_insert`, [reader]);
      expect(rights).toEqual([{ can_read: true, can_insert: false }]);
    } finally {
      await rows(database.ownerUrl, `REVOKE ALL ON audit_events FROM ${reader}`);
      await rows(database.adminUrl, `DROP ROLE ${reader}`);
    }
  });

  it('takes the migration of the replayed refusals out of the history too, and the next migrate applies it again and changes no stored value', async () => {
    const database = await upgraded();
    const owner = '0192f000-0000-7000-8000-0000000000e1';
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'local', 'local', 'Local user')`, [owner]);
    await rows(database.ownerUrl, `INSERT INTO export_idempotency (user_id, key, fingerprint, policy_version, state, status_code, response, refusal_access, refusal_event) VALUES ($1, 'kept-refusal-key-01', 'f', 'none', 'done', 404, '{}'::jsonb, true, '{"action":"entity.load"}'::jsonb)`, [owner]);
    const applied = async () => (await rows(database.ownerUrl, `SELECT name FROM kysely_migration WHERE name = '0043-replayed-refusals'`)).length;
    expect(await rollback(database)).toBe('rolled back');
    expect(await applied()).toBe(0);
    expect((await migratePlain(database)).code).toBe(0);
    expect(await applied()).toBe(1);
    expect(await rows(database.ownerUrl, 'SELECT refusal_access, refusal_event FROM export_idempotency')).toEqual([{ refusal_access: true, refusal_event: { action: 'entity.load' } }]);
  });

  it('takes the migration of the export references out of the history too, and the next migrate applies it again: a row that had references keeps them and one that had none still has none', async () => {
    const database = await upgraded();
    const owner = '0192f000-0000-7000-8000-0000000000e1';
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'local', 'local', 'Local user')`, [owner]);
    const held = { entities: [], relationships: [] };
    const insert = (id: string, references: object | null) =>
      rows(database.ownerUrl, `INSERT INTO exports (id, requested_by, policy_version, kind, format, expires_at, held_references) VALUES ($1, $2, 'none', 'audit-csv', 'csv', now() + interval '1 day', $3)`, [id, owner, references === null ? null : JSON.stringify(references)]);
    await insert('0192f000-0000-7000-8000-0000000000f1', held);
    await insert('0192f000-0000-7000-8000-0000000000f2', null);
    const stored = () => rows(database.ownerUrl, 'SELECT held_references FROM exports ORDER BY id');
    const applied = async () => (await rows(database.ownerUrl, `SELECT name FROM kysely_migration WHERE name = '0047-export-references'`)).length;
    expect(await rollback(database)).toBe('rolled back');
    expect(await applied()).toBe(0);
    expect((await migratePlain(database)).code).toBe(0);
    expect(await applied()).toBe(1);
    expect(await stored()).toEqual([{ held_references: held }, { held_references: null }]);
  });

  it('takes the migration of the recorded type rules out of the history too, and the next migrate applies it again and keeps the table and its rows', async () => {
    const database = await upgraded();
    await rows(database.ownerUrl, `INSERT INTO recorded_type_rules (source_id, rules) VALUES ('demo', '{"viewer": {"entities": [], "labels": [], "relationships": ["LINKS"]}}'::jsonb)`);
    const recorded = () => rows(database.ownerUrl, 'SELECT source_id, rules FROM recorded_type_rules');
    const applied = async () => (await rows(database.ownerUrl, `SELECT name FROM kysely_migration WHERE name = '0050-recorded-type-rules'`)).length;
    const before = await recorded();
    expect(await rollback(database)).toBe('rolled back');
    expect(await applied()).toBe(0);
    expect(await recorded()).toEqual(before);
    expect((await migratePlain(database)).code).toBe(0);
    expect(await applied()).toBe(1);
    expect(await recorded()).toEqual(before);
  });

  it('takes the migration of the console settings out of the history too, and the next migrate applies it again and keeps the table and its rows', async () => {
    const database = await upgraded();
    await rows(database.ownerUrl, `INSERT INTO settings (key, version, value, updated_by) VALUES ('features.ask', 2, 'false'::jsonb, '0192f000-0000-7000-8000-0000000000a1')`);
    const saved = () => rows(database.ownerUrl, 'SELECT key, version, value FROM settings');
    const applied = async () => (await rows(database.ownerUrl, `SELECT name FROM kysely_migration WHERE name = '0052-settings'`)).length;
    const before = await saved();
    expect(await rollback(database)).toBe('rolled back');
    expect(await applied()).toBe(0);
    expect(await saved()).toEqual(before);
    expect((await migratePlain(database)).code).toBe(0);
    expect(await applied()).toBe(1);
    expect(await saved()).toEqual(before);
  });

  it('refuses a second run and changes nothing', async () => {
    const database = await upgraded();
    expect(await rollback(database)).toBe('rolled back');
    const digest = await eventDigest(database);
    expect(await rollback(database)).toContain('not partitioned');
    expect(await relkind(database)).toBe('r');
    expect(await eventDigest(database)).toBe(digest);
  });

  it('keeps the indexes and the history of the AI extension and the rest of a database that has it', async () => {
    const database = await upgraded({ ee: true });
    const eeBefore = await eeNames(database);
    const indexesBefore = (await indexNames(database)).filter((name) => name !== 'audit_events_pkey');
    expect(indexesBefore).toContain('audit_events_trace');
    expect(await rollback(database)).toBe('rolled back');
    expect(await eeNames(database)).toEqual(eeBefore.filter((name) => !ROLLED_BACK_EE_MIGRATIONS.includes(name)));
    expect(await indexNames(database)).toEqual(['audit_events_pkey', ...indexesBefore].sort());
    expect((await migrateWithEe(database)).code).toBe(0);
    expect(await relkind(database)).toBe('p');
    expect(await eeNames(database)).toEqual(eeBefore);
  });

  it('gives a run that ended as access unchecked a cause the release before reads, puts both constraints back, and the next migrate widens them again', async () => {
    const database = await upgraded({ ee: true });
    const ended = await seedRun(database, ['failed', 'access-unchecked', null, null]);
    const closing = await seedRun(database, ['running', null, 'failed', 'access-unchecked']);
    const lost = await seedRun(database, ['failed', 'access-lost', null, null]);
    expect(await rollback(database)).toBe('rolled back');
    const found = await rows(database.ownerUrl, 'SELECT id, cause, closing_cause FROM agent_runs');
    expect(Object.fromEntries(found.map((row) => [String(row['id']), [row['cause'], row['closing_cause']]]))).toEqual({ [ended]: ['store', null], [closing]: [null, 'store'], [lost]: ['access-lost', null] });
    expect(await acceptedCauses(database)).toEqual(bothAccept(AGENT_RUN_CAUSES.filter((cause) => cause !== 'access-unchecked')));
    expect((await migrateWithEe(database)).code).toBe(0);
    expect(await acceptedCauses(database)).toEqual(bothAccept(AGENT_RUN_CAUSES));
  });

  it('removes the jobs of the partitions, the seals, the retention and the pattern history from the queue', async () => {
    const database = await upgraded();
    await rows(database.ownerUrl, `SELECT graphile_worker.add_job('audit-partitions', '{}'::json)`);
    await rows(database.ownerUrl, `SELECT graphile_worker.add_job('audit-seals', '{}'::json, queue_name => 'audit-seals')`);
    await rows(database.ownerUrl, `SELECT graphile_worker.add_job('audit-retention', '{}'::json, queue_name => 'audit-retention')`);
    await rows(database.ownerUrl, `SELECT graphile_worker.add_job('purge-pattern-history', '{}'::json, queue_name => 'purge-pattern-history')`);
    expect(await rows(database.ownerUrl, `SELECT 1 FROM graphile_worker.jobs WHERE task_identifier IN ('audit-partitions', 'audit-seals', 'audit-retention', 'purge-pattern-history')`)).toHaveLength(4);
    expect(await rollback(database)).toBe('rolled back');
    expect(await rows(database.ownerUrl, `SELECT 1 FROM graphile_worker.jobs WHERE task_identifier IN ('audit-partitions', 'audit-seals', 'audit-retention', 'purge-pattern-history')`)).toEqual([]);
  });
});
