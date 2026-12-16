import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attempt, removeFixtureFolders, rows } from '../testing/database.js';
import { migratePlain, rowsInUtc, useZoneOtherThanUtc, utcMonthName } from '../testing/audit-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

const today = new Date();
const EVENT_ID = '0192f000-0000-7000-8000-000000000001';
const ACTOR_ID = '0192f000-0000-7000-8000-00000000ffff';
const APPEND = 'SELECT audit_append($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb) AS at';

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  await useZoneOtherThanUtc(database);
  expect((await migratePlain(database)).code).toBe(0);
  return database;
}

interface Outcome {
  readonly at?: Date;
  readonly code?: string;
  readonly ms: number;
}

/** Calls the function as the given login and reports the time it returned or the SQLSTATE it raised. */
async function append(url: string, id = EVENT_ID, overrides: Partial<Record<number, unknown>> = {}): Promise<Outcome> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  const started = Date.now();
  try {
    const values = [id, ACTOR_ID, 'investigator', 'graph.expand', 'success', 'alpha', null, 'entity', 'ref-1', 'trace-1', JSON.stringify({ count: 1 })].map((value, slot) => (slot in overrides ? overrides[slot] : value));
    const found = await client.query<{ at: Date }>(APPEND, values);
    return { at: found.rows[0]?.at, ms: Date.now() - started };
  } catch (error) {
    return { code: (error as { code?: string }).code ?? 'unknown', ms: Date.now() - started };
  } finally {
    await client.end();
  }
}

const SEAL = (end: string) => `INSERT INTO audit_seals (seq, window_start, window_end, event_count, events_hash, prev_seal_hash, seal_hash, signature, sealed_at) VALUES (1, now() - interval '10 minutes', ${end}, 0, '\\x00', '\\x00', '\\x01', NULL, now())`;
const stored = async (database: TestDatabase) => rows(database.ownerUrl, `SELECT * FROM audit_events`);

describe('the audit seals table', () => {
  it('lets the application role read and add a seal and refuses it any change or removal', async () => {
    const database = await migrated();
    expect(await attempt(database.appUrl, `UPDATE audit_seals SET event_count = 1`)).toContain('permission denied');
    expect(await attempt(database.appUrl, `DELETE FROM audit_seals`)).toContain('permission denied');
    expect(await attempt(database.appUrl, `TRUNCATE audit_seals`)).toContain('permission denied');
    expect(await attempt(database.appUrl, SEAL(`now() - interval '5 minutes'`))).toBe('allowed');
    expect(await attempt(database.appUrl, `SELECT count(*) FROM audit_seals`)).toBe('allowed');
  });

  it('has the columns of the design', async () => {
    const database = await migrated();
    const columns = await rows(database.ownerUrl, `SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'audit_seals' ORDER BY ordinal_position`);
    expect(columns.map((column) => `${column['column_name']}:${column['data_type']}:${column['is_nullable']}`)).toEqual([
      'seq:bigint:NO',
      'window_start:timestamp with time zone:NO',
      'window_end:timestamp with time zone:NO',
      'event_count:integer:NO',
      'events_hash:bytea:NO',
      'prev_seal_hash:bytea:NO',
      'seal_hash:bytea:NO',
      'signature:bytea:YES',
      'sealed_at:timestamp with time zone:NO',
    ]);
  });
});

describe('audit_append', () => {
  it('refuses a row when the latest seal ends after the database clock, and stores nothing', async () => {
    const database = await migrated();
    await rows(database.ownerUrl, SEAL(`now() + interval '1 hour'`));
    expect((await append(database.appUrl)).code).toBe('AU001');
    expect(await stored(database)).toEqual([]);
  });

  it('stores the row once the latest seal is behind the clock, and when there is no seal', async () => {
    const database = await migrated();
    expect((await append(database.appUrl)).code).toBeUndefined();
    await rows(database.ownerUrl, SEAL(`now() - interval '1 minute'`));
    expect((await append(database.appUrl, '0192f000-0000-7000-8000-000000000002')).code).toBeUndefined();
    expect(await stored(database)).toHaveLength(2);
  });

  it('stores the event with the database time, in the partition of the current UTC month, every other column as given', async () => {
    const database = await migrated();
    const before = Date.now();
    const outcome = await append(database.appUrl, EVENT_ID, { 2: null, 5: null, 10: null });
    expect(outcome.at?.getTime()).toBeGreaterThanOrEqual(before - 5000);
    const found = await rowsInUtc(database.ownerUrl, `SELECT tableoid::regclass::text AS partition, * FROM audit_events`);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ partition: utcMonthName(today), id: EVENT_ID, actor_id: ACTOR_ID, actor_role: null, action: 'graph.expand', result: 'success', source_id: null, investigation_id: null, resource_type: 'entity', resource_ref: 'ref-1', trace_id: 'trace-1', detail: null });
    expect(found[0]?.['at']).toEqual(outcome.at);
  });

  it('routes a row stamped at the last instant of a UTC month to that month, whatever the zone of the session', async () => {
    const database = await migrated();
    await rows(database.ownerUrl, `SELECT audit_partition_ensure(date '2031-03-01')`);
    await rows(database.ownerUrl, `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, trace_id) VALUES ($1, '2031-03-31 23:59:59.999+00', $2, 'investigator', 'x', 'success', 't')`, [EVENT_ID, ACTOR_ID]);
    const found = await rowsInUtc(database.ownerUrl, `SELECT tableoid::regclass::text AS partition FROM audit_events`);
    expect(found[0]?.['partition']).toBe('audit_events_y2031m03');
  });

  it('fails within a second when the lock is held exclusively, stores nothing, and is not delayed by a shared holder', async () => {
    const database = await migrated();
    const holder = new pg.Client({ connectionString: database.ownerUrl });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock(audit_lock_key())');
      const refused = await append(database.appUrl);
      expect(refused.code).toBe('55P03');
      expect(refused.ms).toBeLessThan(1000);
      expect(await stored(database)).toEqual([]);
      await holder.query('ROLLBACK');
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock_shared(audit_lock_key())');
      const allowed = await append(database.appUrl);
      expect(allowed.code).toBeUndefined();
      expect(allowed.ms).toBeLessThan(1000);
    } finally {
      await holder.query('ROLLBACK').catch(() => undefined);
      await holder.end();
    }
  });

  it('fails and stores nothing when the current month has no partition', async () => {
    const database = await migrated();
    await rows(database.ownerUrl, `DROP TABLE ${utcMonthName(today)}`);
    expect((await append(database.appUrl)).code).toBe('23514');
    expect(await stored(database)).toEqual([]);
  });

  it('refuses a login that is neither the owner nor the application role, and is built with the owner\'s rights and a fixed search path', async () => {
    const database = await migrated();
    const admin = new pg.Client({ connectionString: database.adminUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE ROLE other_${database.appRole} LOGIN PASSWORD 'other-password'`);
    } finally {
      await admin.end();
    }
    await rows(database.ownerUrl, `GRANT USAGE ON SCHEMA public TO other_${database.appRole}`);
    const other = database.appUrl.replace(database.appRole, `other_${database.appRole}`).replace('app-password', 'other-password');
    expect((await append(other)).code).toBe('42501');
    const definition = (await rows(database.ownerUrl, `SELECT p.prosecdef, pg_get_userbyid(p.proowner) AS function_owner, p.proconfig FROM pg_proc p WHERE p.proname = 'audit_append'`))[0];
    expect(definition?.['prosecdef']).toBe(true);
    expect(definition?.['function_owner']).toMatch(/^mig_/);
    expect(definition?.['proconfig']).toEqual(['search_path=pg_catalog, pg_temp', 'lock_timeout=200ms']);
  });
});
