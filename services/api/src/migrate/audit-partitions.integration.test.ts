import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attempt, removeFixtureFolders, rows } from '../testing/database.js';
import { EE_MIGRATIONS, LATEST_BEFORE_PARTITIONS, eventDigest, foldersUpTo, foldersWith, migratePlain, migrateWithEe, rowsInUtc, seedEvents, useZoneOtherThanUtc, utcMonthName } from '../testing/audit-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { readdirSync } from 'node:fs';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

const today = new Date();
const futureMonths = (ahead: number) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + ahead, 15, 12)).toISOString();

const EVENTS = [
  { at: '2024-01-31T23:59:59.999Z' },
  { at: '2024-02-01T00:00:00Z', actorRole: null },
  { at: '2024-02-29T23:59:59.999Z', action: 'export.create' },
  { at: '2025-06-15T12:00:00Z' },
  { at: today.toISOString() },
];

/** A database as the previous release leaves it, in a session zone that is not UTC, holding events. */
async function previousRelease(events = EVENTS): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  await useZoneOtherThanUtc(database);
  expect((await migratePlain(database, foldersUpTo(LATEST_BEFORE_PARTITIONS))).code).toBe(0);
  await seedEvents(database, events);
  return database;
}

const partitionsOf = async (database: TestDatabase) =>
  (await rows(database.ownerUrl, `SELECT c.relname FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'public.audit_events'::regclass ORDER BY 1`)).map((row) => String(row['relname']));

describe('the audit table before and after the conversion', () => {
  it('leaves the previous release\'s table untouched when a later file of the batch fails', async () => {
    const database = await previousRelease();
    const before = await eventDigest(database);
    const failing = foldersWith({ '9999-bad.sql': 'SELECT 1 FROM no_such_table;' });
    const result = await migratePlain(database, failing);
    expect(result.code).toBe(1);
    expect((await rows(database.ownerUrl, `SELECT relkind FROM pg_class WHERE oid = 'public.audit_events'::regclass`))[0]?.['relkind']).toBe('r');
    expect(await eventDigest(database)).toBe(before);
    expect(await rows(database.ownerUrl, `SELECT relname FROM pg_class WHERE relname LIKE 'audit_events_y%' OR relname LIKE '%unpartitioned%'`)).toEqual([]);
    expect((await rows(database.ownerUrl, `SELECT count(*)::int AS n FROM pg_indexes WHERE tablename = 'audit_events'`))[0]?.['n']).toBe(6);
  });

  it('keeps every event, unchanged, in the partition of its own UTC month', async () => {
    const database = await previousRelease();
    const before = await eventDigest(database);
    expect((await migratePlain(database)).code).toBe(0);
    expect(await eventDigest(database)).toBe(before);
    const placed = await rowsInUtc(database.ownerUrl, `SELECT tableoid::regclass::text AS partition, to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.MS') AS stamp FROM audit_events ORDER BY at`);
    expect(placed.map((row) => [row['partition'], row['stamp']])).toEqual([
      ['audit_events_y2024m01', '2024-01-31 23:59:59.999'],
      ['audit_events_y2024m02', '2024-02-01 00:00:00.000'],
      ['audit_events_y2024m02', '2024-02-29 23:59:59.999'],
      ['audit_events_y2025m06', '2025-06-15 12:00:00.000'],
      [utcMonthName(today), expect.any(String)],
    ]);
  });

  it('is partitioned by range on at, with the primary key, the indexes, the check and the nullable role it had', async () => {
    const database = await previousRelease();
    expect((await migrateWithEe(database)).code).toBe(0);
    const table = (await rows(database.ownerUrl, `SELECT relkind, pg_get_partkeydef(oid) AS key FROM pg_class WHERE oid = 'public.audit_events'::regclass`))[0];
    expect(table).toEqual({ relkind: 'p', key: 'RANGE (at)' });
    const constraints = await rows(database.ownerUrl, `SELECT conname, pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'public.audit_events'::regclass ORDER BY 1`);
    expect(constraints.map((row) => row['conname'])).toContain('audit_events_pkey');
    expect(constraints.find((row) => row['conname'] === 'audit_events_pkey')?.['definition']).toBe('PRIMARY KEY (at, id)');
    expect(constraints.find((row) => row['conname'] === 'audit_events_result_known')?.['definition']).toContain("'denied'");
    const indexes = (await rows(database.ownerUrl, `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'audit_events' ORDER BY 1`)).map((row) => row['indexname']);
    expect(indexes).toEqual(['audit_events_action_at', 'audit_events_actor_at', 'audit_events_investigation_at', 'audit_events_pkey', 'audit_events_purge_pack', 'audit_events_source_at', 'audit_events_trace']);
    expect((await rows(database.ownerUrl, `SELECT is_nullable FROM information_schema.columns WHERE table_name = 'audit_events' AND column_name = 'actor_role'`))[0]?.['is_nullable']).toBe('YES');
    expect((await rows(database.ownerUrl, `SELECT count(*)::int AS n FROM kysely_migration_ee`))[0]?.['n']).toBe(readdirSync(EE_MIGRATIONS).filter((name) => name.endsWith('.sql')).length);
  });

  it('bounds every partition at 00:00 UTC on the first of a month', async () => {
    const database = await previousRelease();
    expect((await migratePlain(database)).code).toBe(0);
    const bounds = await rowsInUtc(
      database.ownerUrl,
      `SELECT c.relname, pg_get_expr(c.relpartbound, c.oid) AS bound FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'public.audit_events'::regclass AND c.relname = 'audit_events_y2024m02'`,
    );
    expect(bounds[0]?.['bound']).toBe(`FOR VALUES FROM ('2024-02-01 00:00:00+00') TO ('2024-03-01 00:00:00+00')`);
  });

  it('keeps an event dated far ahead and one dated long ago, each in a partition of its own month', async () => {
    const database = await previousRelease([{ at: futureMonths(8) }, { at: '1999-12-31T23:59:59Z' }]);
    expect((await migratePlain(database)).code).toBe(0);
    const names = await partitionsOf(database);
    expect(names).toContain(utcMonthName(today, 8));
    expect(names).toContain('audit_events_y1999m12');
    expect((await rows(database.ownerUrl, `SELECT count(*)::int AS n FROM audit_events`))[0]?.['n']).toBe(2);
  });

  it.each([
    ['without', migratePlain],
    ['with', migrateWithEe],
  ])('creates the partitions of the current month and the next two on a fresh install %s the enterprise migrations', async (_name, migrate) => {
    const database = await postgres.newDatabase();
    await useZoneOtherThanUtc(database);
    expect((await migrate(database)).code).toBe(0);
    expect(await partitionsOf(database)).toEqual([utcMonthName(today), utcMonthName(today, 1), utcMonthName(today, 2)].sort());
  });
});

describe('the rights on the audit table and its partitions', () => {
  const statements = (relation: string) => [`UPDATE ${relation} SET action = 'x'`, `DELETE FROM ${relation}`, `TRUNCATE ${relation}`];

  async function upgraded(): Promise<TestDatabase> {
    const database = await previousRelease();
    expect((await migratePlain(database)).code).toBe(0);
    return database;
  }

  it('refuses the application role every statement that changes or removes an event, on the table and on each partition', async () => {
    const database = await upgraded();
    for (const relation of ['audit_events', ...(await partitionsOf(database))]) {
      for (const statement of statements(relation)) expect(await attempt(database.appUrl, statement), `${statement}`).toContain('permission denied');
    }
  });

  it('refuses the application role an insert directly into a partition and lets it read every relation', async () => {
    const database = await upgraded();
    const current = utcMonthName(today);
    expect(await attempt(database.appUrl, `INSERT INTO ${current} (id, actor_id, actor_role, action, result, trace_id) VALUES (gen_random_uuid(), gen_random_uuid(), 'investigator', 'x', 'success', 't')`)).toContain('permission denied');
    for (const relation of ['audit_events', ...(await partitionsOf(database))]) expect(await attempt(database.appUrl, `SELECT count(*) FROM ${relation}`)).toBe('allowed');
  });

  it('gives a partition made later by the owner-only helper the same rights, and refuses the helper to the application role', async () => {
    const database = await upgraded();
    expect(await attempt(database.ownerUrl, `SELECT audit_partition_ensure(date '2031-01-01')`)).toBe('allowed');
    for (const statement of statements('audit_events_y2031m01')) expect(await attempt(database.appUrl, statement)).toContain('permission denied');
    expect(await attempt(database.appUrl, `INSERT INTO audit_events_y2031m01 (id, at, actor_id, actor_role, action, result, trace_id) VALUES (gen_random_uuid(), '2031-01-02Z', gen_random_uuid(), 'investigator', 'x', 'success', 't')`)).toContain('permission denied');
    expect(await attempt(database.appUrl, `SELECT count(*) FROM audit_events_y2031m01`)).toBe('allowed');
    expect(await attempt(database.appUrl, `SELECT audit_partition_ensure(date '2031-02-01')`)).toContain('permission denied');
  });
});

describe('the bounds of the partitions in a zone that changes its clock', () => {
  const ZONE_WITH_CLOCK_CHANGES = 'Europe/Berlin';
  const EDGES = [
    { at: '2026-03-31T23:30:00Z' },
    { at: '2026-04-01T00:00:00Z' },
    { at: '2026-10-31T23:30:00Z' },
    { at: '2026-11-01T00:00:00Z' },
    { at: '2026-11-15T12:00:00Z' },
  ];

  async function migrated(): Promise<TestDatabase> {
    const database = await postgres.newDatabase();
    await useZoneOtherThanUtc(database, ZONE_WITH_CLOCK_CHANGES);
    expect((await migratePlain(database, foldersUpTo(LATEST_BEFORE_PARTITIONS))).code).toBe(0);
    await seedEvents(database, EDGES);
    expect((await migratePlain(database)).code).toBe(0);
    return database;
  }

  it('bounds each month from 00:00 UTC on its first to 00:00 UTC on the first of the next, with no gap and no overlap', async () => {
    const database = await migrated();
    const found = await rowsInUtc(
      database.ownerUrl,
      `SELECT c.relname, pg_get_expr(c.relpartbound, c.oid) AS bound FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'public.audit_events'::regclass AND c.relname IN ('audit_events_y2026m03', 'audit_events_y2026m04', 'audit_events_y2026m10', 'audit_events_y2026m11') ORDER BY 1`,
    );
    expect(found.map((row) => [row['relname'], row['bound']])).toEqual([
      ['audit_events_y2026m03', `FOR VALUES FROM ('2026-03-01 00:00:00+00') TO ('2026-04-01 00:00:00+00')`],
      ['audit_events_y2026m04', `FOR VALUES FROM ('2026-04-01 00:00:00+00') TO ('2026-05-01 00:00:00+00')`],
      ['audit_events_y2026m10', `FOR VALUES FROM ('2026-10-01 00:00:00+00') TO ('2026-11-01 00:00:00+00')`],
      ['audit_events_y2026m11', `FOR VALUES FROM ('2026-11-01 00:00:00+00') TO ('2026-12-01 00:00:00+00')`],
    ]);
  });

  it('keeps the event of the last half hour of a month in that month', async () => {
    const database = await migrated();
    const where = await rowsInUtc(database.ownerUrl, `SELECT tableoid::regclass::text AS partition, at FROM audit_events ORDER BY at`);
    expect(where.map((row) => row['partition'])).toEqual(['audit_events_y2026m03', 'audit_events_y2026m04', 'audit_events_y2026m10', 'audit_events_y2026m11', 'audit_events_y2026m11']);
  });

  it('makes a later month from the helper with the same bounds, and refuses a table that has the name and is not a partition', async () => {
    const database = await migrated();
    await rows(database.ownerUrl, `SELECT public.audit_partition_ensure('2027-03-01'::date), public.audit_partition_ensure('2027-04-01'::date)`);
    const found = await rowsInUtc(database.ownerUrl, `SELECT pg_get_expr(c.relpartbound, c.oid) AS bound FROM pg_class c WHERE c.relname = 'audit_events_y2027m03'`);
    expect(found[0]?.['bound']).toBe(`FOR VALUES FROM ('2027-03-01 00:00:00+00') TO ('2027-04-01 00:00:00+00')`);
    await rows(database.ownerUrl, `ALTER TABLE public.audit_events DETACH PARTITION public.audit_events_y2027m04`);
    expect(await attempt(database.ownerUrl, `SELECT public.audit_partition_ensure('2027-04-01'::date)`)).toContain('is not a partition of the audit events');
  });
});
