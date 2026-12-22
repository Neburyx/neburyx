import { auditDetailSchema } from '@neburyx/contracts';
import { verifyAuditRange, type RetentionRun } from '@neburyx/ee-audit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { dropStatement, partitionsOf, retained, runRetention, stateOfTrail, wholeDaysSince } from '../testing/retention-fixtures.js';
import { verifyAudit } from '../testing/verify-command.js';
import { insertEvents, sealerPool, seconds, sealsOf } from '../testing/seal-fixtures.js';
import { asOwner, sealedTrail, type SealedTrail } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

const FEBRUARY_AND_MARCH = { months: ['2026-02-01'] } as const;
/** Windows -2 and -1 are the last ten minutes of February; windows 0 to 2 are the first of March. */
const ACROSS_THE_MONTH = [-2, 1];
const acrossTheMonth = (): Promise<SealedTrail> => sealedTrail(postgres, ACROSS_THE_MONTH, 5, FEBRUARY_AND_MARCH);
const reasons = (run: RetentionRun): Record<string, string> => Object.fromEntries(run.kept.map(({ month, reason }) => [month, reason]));

describe('a month past the retention whose seals verify', () => {
  it('is dropped, and everything else is kept: every seal, every other month and every event of them, plus one event that records the drop', async () => {
    const { database } = await acrossTheMonth();
    const before = await stateOfTrail(database);

    const run = await runRetention(database, { retentionDays: 90 });

    expect(run.dropped).toEqual([{ month: '2026-02', events: 1 }]);
    const after = await stateOfTrail(database);
    expect(after.seals).toEqual(before.seals);
    expect(after.partitions).toEqual(before.partitions.filter((name) => name !== 'audit_events_y2026m02'));
    const kept = before.events.filter((event) => !String(event['at']).startsWith('2026-02'));
    expect(after.events.filter((event) => event['action'] !== 'audit.partition.drop')).toEqual(kept);
    const [written] = await rows(database.ownerUrl, `SELECT id::text AS id, detail FROM audit_events WHERE action = 'audit.partition.drop'`);
    expect(auditDetailSchema.safeParse(written?.['detail']).success).toBe(true);
    expect(String(written?.['id'])[14]).toBe('7');
    expect(after.events.filter((event) => event['action'] === 'audit.partition.drop')).toEqual([
      expect.objectContaining({ actor_id: '00000000-0000-4000-8000-000000000000', actor_role: 'system', result: 'success', resource_type: 'audit_partition', resource_ref: '2026-02', detail: '{"retention": {"month": "2026-02", "events": 1, "signatures": "not-checked-no-key"}}' }),
    ]);
  });

  it('is still verified from its seals afterwards, reported as not checked against events', async () => {
    const { database } = await acrossTheMonth();
    await runRetention(database, { retentionDays: 90 });
    const pool = sealerPool(database);
    try {
      expect(await verifyAuditRange(pool)).toMatchObject({ outcome: 'ok', sealsChecked: 5, eventsNotChecked: { seals: 2, months: ['2026-02'] } });
    } finally {
      await pool.end();
    }
  });

  it('leaves a trail that the command line passes, with the month reported as not checked against events', async () => {
    const { database } = await acrossTheMonth();
    await runRetention(database, { retentionDays: 90 });
    const run = await verifyAudit(database.appUrl);
    expect(run.code).toBe(0);
    expect(run.stdout).toContain('2026-02');
  });

  it('is removed in the time the removal is given, however short the time of one statement of the connection', async () => {
    const { database } = await acrossTheMonth();
    // a removal that takes a second, on a connection that allows a statement half of one
    await rows(database.adminUrl, `CREATE FUNCTION public.slow_removal() RETURNS event_trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_sleep(1); END $$; CREATE EVENT TRIGGER slow_removal ON ddl_command_start WHEN TAG IN ('DROP TABLE') EXECUTE FUNCTION public.slow_removal()`);
    const pool = new pg.Pool({ connectionString: database.appUrl, statement_timeout: 500, query_timeout: 700 });
    try {
      expect((await runRetention(database, { retentionDays: 90, pool })).dropped).toEqual([{ month: '2026-02', events: 1 }]);
    } finally {
      await pool.end();
    }
  });

  it('is dropped whatever its partition is called, since only its bounds count', async () => {
    const { database } = await acrossTheMonth();
    await asOwner(database, 'ALTER TABLE public.audit_events_y2026m02 RENAME TO audit_events_some_other_name');
    expect((await runRetention(database, { retentionDays: 90 })).dropped).toEqual([{ month: '2026-02', events: 1 }]);
    expect(await partitionsOf(database)).not.toContain('audit_events_some_other_name');
  });

  it('can start at the month\'s own start as well as at the start of the chain', async () => {
    // February 2026 has 8064 windows: the chain begins in the last window of January
    const { database } = await sealedTrail(postgres, [-8065, 1], 8068, { months: ['2026-01-01', '2026-02-01'] });
    const run = await runRetention(database, { retentionDays: 90 });
    expect(run.dropped).toEqual([
      { month: '2026-01', events: 1 },
      { month: '2026-02', events: 0 },
    ]);
  });

  it('that holds nothing and lies before the first seal is dropped too', async () => {
    const { database } = await sealedTrail(postgres, ACROSS_THE_MONTH, 5, { months: ['2026-01-01', '2026-02-01'] });
    expect((await runRetention(database, { retentionDays: 90 })).dropped).toEqual([
      { month: '2026-01', events: 0 },
      { month: '2026-02', events: 1 },
    ]);
  });
});

describe('a month that is kept', () => {
  it('is not past the retention yet: nothing is dropped and no event is written', async () => {
    const { database } = await acrossTheMonth();
    const before = await stateOfTrail(database);
    const run = await runRetention(database, { retentionDays: (await wholeDaysSince(database, '2026-03-01T00:00:00Z')) + 1 });
    expect(run).toEqual({ dropped: [], kept: [] });
    expect(await stateOfTrail(database)).toEqual(before);
  });

  it('is the current month or a later one, whatever the retention', async () => {
    const { database } = await acrossTheMonth();
    const run = await runRetention(database, { retentionDays: 90 });
    const touched = [...run.dropped, ...run.kept].map((entry) => entry.month);
    expect(touched).toEqual(['2026-02', '2026-03']);
  });

  it('is one the seals do not reach the end of', async () => {
    const { database } = await acrossTheMonth();
    expect(reasons(await runRetention(database, { retentionDays: 90 }))).toEqual({ '2026-03': 'not-sealed' });
    const short = await sealedTrail(postgres, [-2], 1, FEBRUARY_AND_MARCH);
    expect(reasons(await runRetention(short.database, { retentionDays: 90 }))).toMatchObject({ '2026-02': 'not-sealed' });
    expect(await partitionsOf(short.database)).toContain('audit_events_y2026m02');
  });

  it('holds an event that differs from what was sealed', async () => {
    const { database } = await acrossTheMonth();
    await asOwner(database, `UPDATE audit_events SET action = 'changed' WHERE at < '2026-03-01T00:00:00Z'`);
    const before = await stateOfTrail(database);
    expect(reasons(await runRetention(database, { retentionDays: 90 }))).toMatchObject({ '2026-02': 'events-changed' });
    expect((await stateOfTrail(database)).events).toEqual(before.events);
  });

  it('holds events and was never sealed', async () => {
    const { database } = await sealedTrail(postgres, [-2], 0, FEBRUARY_AND_MARCH);
    expect(reasons(await runRetention(database, { retentionDays: 90 }))).toMatchObject({ '2026-02': 'not-sealed' });
    expect(await partitionsOf(database)).toContain('audit_events_y2026m02');
  });

  it('holds an event from before the first seal', async () => {
    const { database } = await sealedTrail(postgres, ACROSS_THE_MONTH, 5, { months: ['2026-01-01', '2026-02-01'] });
    await insertEvents(database, [{ at: '2026-01-15T12:00:00.000000Z' }]);
    const run = await runRetention(database, { retentionDays: 90 });
    expect(run.dropped).toEqual([]);
    expect(reasons(run)).toMatchObject({ '2026-01': 'events-before-chain', '2026-02': 'events-before-chain' });
  });

  it('is left, with the others dropped, when only it does not verify', async () => {
    const { database } = await sealedTrail(postgres, [-8065, 1], 8068, { months: ['2026-01-01', '2026-02-01'] });
    await asOwner(database, `UPDATE audit_events SET action = 'changed' WHERE at < '2026-02-01T00:00:00Z'`);
    const run = await runRetention(database, { retentionDays: 90 });
    expect(run.dropped).toEqual([{ month: '2026-02', events: 0 }]);
    expect(reasons(run)).toMatchObject({ '2026-01': 'events-changed' });
    expect(await partitionsOf(database)).toContain('audit_events_y2026m01');
  });

  it('when the event that records its drop cannot be written', async () => {
    const { database } = await acrossTheMonth();
    // a seal that claims a time to come makes the append refuse, as it does for a clock behind the seals
    await rows(database.appUrl, `INSERT INTO audit_seals VALUES (99, '2099-01-01', '2099-01-01T00:05Z', 0, '\\x00', '\\x00', '\\x00', NULL, now())`);
    const run = await runRetention(database, { retentionDays: 90 });
    expect(run.dropped).toEqual([]);
    expect(await partitionsOf(database)).toContain('audit_events_y2026m02');
    expect(await rows(database.ownerUrl, `SELECT 1 FROM audit_events WHERE action = 'audit.partition.drop'`)).toEqual([]);
  });
});

describe('the function that drops a month', () => {
  const call = async (database: TestDatabase, month: string, options: { days?: number | null; seq?: string; hash?: string; signatures?: string } = {}): Promise<{ events?: unknown; code?: string }> => {
    const reference = (await sealsOf(database)).find((seal) => seal.window_end === '2026-03-01T00:00:00Z');
    try {
      const found = await rows(database.appUrl, dropStatement, [
        month,
        options.days === undefined ? 90 : options.days,
        options.seq ?? reference?.seq ?? '1',
        Buffer.from(options.hash ?? reference?.seal_hash ?? '00', 'hex'),
        options.signatures ?? 'not-checked-no-key',
      ]);
      return { events: found[0]?.['events'] };
    } catch (error) {
      // a refused call rejects with the driver's error, which carries the SQLSTATE
      return { code: (error as { code?: string }).code };
    }
  };

  it('drops with the last seal of the month, and a second call changes nothing and writes no event', async () => {
    const { database } = await acrossTheMonth();
    expect(await call(database, '2026-02-01')).toEqual({ events: '1' });
    const after = await stateOfTrail(database);
    expect(await call(database, '2026-02-01')).toEqual({ events: null });
    expect(await stateOfTrail(database)).toEqual(after);
  });

  it('refuses another seal number or another hash than the month\'s last', async () => {
    const { database } = await acrossTheMonth();
    expect(await call(database, '2026-02-01', { seq: '1' })).toEqual({ code: 'AU003' });
    expect(await call(database, '2026-02-01', { hash: 'ab'.repeat(32) })).toEqual({ code: 'AU003' });
    expect(await partitionsOf(database)).toContain('audit_events_y2026m02');
  });

  it('refuses seals that are not every 5-minute window of the month, a missing empty one included', async () => {
    // window -1 of this trail holds no event
    const missing = await sealedTrail(postgres, [-2, 1], 5, FEBRUARY_AND_MARCH);
    await asOwner(missing.database, 'DELETE FROM audit_seals WHERE seq = 1');
    await asOwner(missing.database, 'UPDATE audit_seals SET seq = seq + 100');
    const empty = await sealedTrail(postgres, [-3, -1, 1], 6, FEBRUARY_AND_MARCH);
    await asOwner(empty.database, `DELETE FROM audit_seals WHERE window_start = '2026-02-28T23:50:00Z'`);
    expect(await call(empty.database, '2026-02-01')).toEqual({ code: 'AU003' });
    for (const change of [`window_end = window_end + interval '1 minute'`, `window_start = window_start - interval '1 minute', window_end = window_end - interval '1 minute'`]) {
      const malformed = await acrossTheMonth();
      await asOwner(malformed.database, `UPDATE audit_seals SET ${change} WHERE seq = 1`);
      expect(await call(malformed.database, '2026-02-01'), change).toEqual({ code: 'AU003' });
      expect(await partitionsOf(malformed.database)).toContain('audit_events_y2026m02');
    }
    expect(await call(missing.database, '2026-02-01', { seq: '102' })).toEqual({ code: 'AU003' });
  });

  it('refuses the removal when the seal that was verified is replaced, under the same number, before the removal is asked for', async () => {
    const { database } = await acrossTheMonth();
    const [last] = await rows(database.ownerUrl, `SELECT seq::text AS seq FROM audit_seals WHERE window_end = '2026-03-01T00:00:00Z'`);
    const pool = sealerPool(database);
    try {
      const run = await runRetention(database, {
        retentionDays: 90,
        verify: async (range) => {
          const verification = await verifyAuditRange(pool, range);
          await asOwner(database, `UPDATE audit_seals SET seal_hash = decode(repeat('11', 32), 'hex') WHERE seq = $1`, [last?.['seq']]);
          return verification;
        },
      });
      // the month after is kept too: its chain no longer joins the replaced seal
      expect(reasons(run)).toEqual({ '2026-02': 'not-sealed', '2026-03': 'chain-broken' });
      expect(await partitionsOf(database)).toContain('audit_events_y2026m02');
    } finally {
      await pool.end();
    }
  });

  /** Starts the call while the owner holds the month's partition in a mode that lets it be looked up and not locked, waits until the call waits, then lets go; the function is given the time to wait. */
  async function released<T>(database: TestDatabase, partition: string, change: readonly string[], start: () => Promise<T>, meanwhile: () => Promise<void> = async () => {}): Promise<T> {
    await asOwner(database, `ALTER FUNCTION public.audit_drop_partition(date, integer, bigint, bytea, text, uuid, text) SET lock_timeout = '20s'`);
    const owner = new pg.Client({ connectionString: database.ownerUrl });
    await owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(`LOCK TABLE public.${partition} IN EXCLUSIVE MODE`);
      const result = start();
      await vi.waitFor(async () => {
        const [waiting] = await rows(database.adminUrl, `SELECT count(*)::int AS calls FROM pg_stat_activity WHERE datname = $1 AND wait_event_type = 'Lock' AND query LIKE 'SELECT public.audit_drop_partition%'`, [new URL(database.appUrl).pathname.slice(1)]);
        expect(waiting?.['calls']).toBe(1);
      }, { timeout: 15_000, interval: 20 });
      await meanwhile();
      for (const statement of change) await owner.query(statement);
      await owner.query('COMMIT');
      return await result;
    } finally {
      await owner.end();
    }
  }

  it('refuses a second removal at once while one runs, so the month is removed once and recorded once', async () => {
    const { database } = await acrossTheMonth();
    const first = await released(database, 'audit_events_y2026m02', [], () => call(database, '2026-02-01'), async () => {
      expect(await call(database, '2026-02-01')).toEqual({ code: '55P03' });
    });
    expect(first).toEqual({ events: '1' });
    expect(await call(database, '2026-02-01')).toEqual({ events: null });
    expect(await rows(database.ownerUrl, `SELECT count(*)::int AS removals FROM audit_events WHERE action = 'audit.partition.drop'`)).toEqual([{ removals: 1 }]);
  });

  it('removes nothing when the partition it found holds other bounds by the time it is locked', async () => {
    const { database } = await acrossTheMonth();
    await asOwner(database, `SELECT public.audit_partition_ensure('2026-01-01'::date)`);
    const moved = [
      'ALTER TABLE public.audit_events DETACH PARTITION public.audit_events_y2026m01',
      `ALTER TABLE public.audit_events ATTACH PARTITION public.audit_events_y2026m01 FOR VALUES FROM ('2025-06-01T00:00:00Z') TO ('2025-07-01T00:00:00Z')`,
    ];
    const first = (await sealsOf(database))[0]?.seal_hash ?? '';
    const found = await released(database, 'audit_events_y2026m01', moved, () => call(database, '2026-01-01', { seq: '1', hash: first }));
    expect(found).toEqual({ code: '55P03' });
    expect(await partitionsOf(database)).toContain('audit_events_y2026m01');
    expect(await call(database, '2026-01-01', { seq: '1', hash: first })).toEqual({ events: null });
  });

  it('does not report a month gone when its partition is renamed while the removal waits, and removes it when asked again', async () => {
    const { database } = await acrossTheMonth();
    const renamed = ['ALTER TABLE public.audit_events_y2026m02 RENAME TO audit_events_renamed'];
    expect(await released(database, 'audit_events_y2026m02', renamed, () => call(database, '2026-02-01'))).toEqual({ code: '55P03' });
    expect(await partitionsOf(database)).toContain('audit_events_renamed');
    expect(await call(database, '2026-02-01')).toEqual({ events: '1' });
    expect(await partitionsOf(database)).not.toContain('audit_events_renamed');
  });

  it('counts and removes a partition of the month that lies in another schema, and reports no month gone that is still there', async () => {
    const { database } = await acrossTheMonth();
    await asOwner(database, 'CREATE SCHEMA elsewhere');
    await asOwner(database, 'ALTER TABLE public.audit_events_y2026m02 SET SCHEMA elsewhere');
    expect(await call(database, '2026-02-01')).toEqual({ events: '1' });
    expect(await partitionsOf(database)).not.toContain('audit_events_y2026m02');
  });

  it('refuses a window with fewer events than its seal, and an event in no sealed window', async () => {
    const short = await acrossTheMonth();
    await asOwner(short.database, `DELETE FROM audit_events WHERE at < '2026-03-01T00:00:00Z'`);
    expect(await call(short.database, '2026-02-01')).toEqual({ code: 'AU003' });
    const extra = await acrossTheMonth();
    await insertEvents(extra.database, [{ at: seconds(-9) }]);
    expect(await call(extra.database, '2026-02-01')).toEqual({ code: 'AU003' });
    expect(await partitionsOf(extra.database)).toContain('audit_events_y2026m02');
  });

  it('refuses a month younger than 90 days whatever retention is asked for', async () => {
    const { database } = await acrossTheMonth();
    const now = new Date();
    const lastMonth = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1)).toISOString().slice(0, 10);
    await asOwner(database, 'SELECT public.audit_partition_ensure($1::date)', [lastMonth]);
    for (const days of [0, -5, null, 1, 89]) expect(await call(database, lastMonth, { days })).toEqual({ code: 'AU002' });
    expect(await partitionsOf(database)).toContain(`audit_events_y${lastMonth.slice(0, 4)}m${lastMonth.slice(5, 7)}`);
  });

  it('keeps everything at the largest retention it takes, without an error of arithmetic', async () => {
    const { database } = await acrossTheMonth();
    expect(await call(database, '2026-02-01', { days: 2_147_483_647 })).toEqual({ code: 'AU002' });
    expect(await runRetention(database, { retentionDays: 2_147_483_647 })).toEqual({ dropped: [], kept: [] });
  });

  it('refuses a date that is not the first of a month, and a word it does not know for the signatures', async () => {
    const { database } = await acrossTheMonth();
    expect(await call(database, '2026-02-02')).toEqual({ code: '22023' });
    expect(await call(database, '2026-02-01', { signatures: 'skipped' })).toEqual({ code: '22023' });
  });

  it('runs as its owner with a fixed search path, for the application login alone, which still cannot change a month itself', async () => {
    const { database } = await acrossTheMonth();
    expect(
      await rows(
        database.ownerUrl,
        `SELECT procs.prosecdef AS definer, 'search_path=pg_catalog, pg_temp' = ANY (procs.proconfig) AS pinned, has_function_privilege('public', procs.oid, 'EXECUTE') AS anyone
         FROM pg_proc AS procs WHERE procs.proname = 'audit_drop_partition'`,
      ),
    ).toEqual([{ definer: true, pinned: true, anyone: false }]);
    for (const statement of ['DROP TABLE public.audit_events_y2026m02', 'DELETE FROM public.audit_events', 'TRUNCATE public.audit_events_y2026m02', `UPDATE public.audit_events SET action = 'x'`, 'DELETE FROM public.audit_seals']) {
      await expect(rows(database.appUrl, statement)).rejects.toMatchObject({ code: '42501' });
    }
  });
});

describe('the daily task of the seal extension', () => {
  it('removes a month older than 365 days, and writes its last seal to the log before it removes it', async () => {
    // February 2025 ends 105120 windows before the sealer tests' month starts
    const { database } = await sealedTrail(postgres, [-105122], 3, { months: ['2025-02-01'] });
    const last = (await sealsOf(database))[1];
    const lines = await retained(database);
    expect(lines.filter((line) => String(line['event']).startsWith('audit.partition'))).toEqual([
      expect.objectContaining({ event: 'audit.partition_removing', month: '2025-02', seq: 2, sealHash: last?.seal_hash, signatures: 'not-checked-no-key' }),
      expect.objectContaining({ event: 'audit.partition_removed', month: '2025-02', events: 1 }),
    ]);
    expect(await partitionsOf(database)).not.toContain('audit_events_y2025m02');
  });

  it('keeps a month until the days of the setting have passed since it ended, and removes it then', async () => {
    const { database } = await sealedTrail(postgres, [-105122], 3, { months: ['2025-02-01'] });
    const days = await wholeDaysSince(database, '2025-03-01T00:00:00Z');
    await retained(database, { env: { NEBURYX_AUDIT_RETENTION_DAYS: String(days + 1) } });
    expect(await partitionsOf(database)).toContain('audit_events_y2025m02');
    await retained(database, { env: { NEBURYX_AUDIT_RETENTION_DAYS: String(days) } });
    expect(await partitionsOf(database)).not.toContain('audit_events_y2025m02');
  });

  it('keeps a month sealed without signatures while a signing key is configured', async () => {
    const { database } = await sealedTrail(postgres, [-105122], 3, { months: ['2025-02-01'] });
    const lines = await retained(database, { signing: true });
    expect(lines.filter((line) => line['event'] === 'audit.partition_kept')).toEqual([expect.objectContaining({ month: '2025-02', reason: 'signature-missing' })]);
    expect(await partitionsOf(database)).toContain('audit_events_y2025m02');
  });
});
