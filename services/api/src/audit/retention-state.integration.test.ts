import { randomUUID } from 'node:crypto';
import { createRetentionStore } from '@neburyx/ee-audit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { probeAuditRetention } from '../db/readiness-repository.js';
import { migratePlain } from '../testing/audit-fixtures.js';
import { removeFixtureFolders, rows, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { partitionsOf, retained, stateOfTrail } from '../testing/retention-fixtures.js';
import { insertEvents, sealerPool, seconds } from '../testing/seal-fixtures.js';
import { asOwner, sealedTrail, type SealedTrail } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

const DAYS = { env: { NEBURYX_AUDIT_RETENTION_DAYS: '90' } } as const;
/** January 2026 holds the chain's first window and February all of its own; March is sealed for three windows only, so it is always kept. */
const januaryAndFebruary = (): Promise<SealedTrail> => sealedTrail(postgres, [-8065, -100, 1], 8068, { months: ['2026-01-01', '2026-02-01'] });
/** One month, February 2025, the only one past the default retention. */
const oneMonth = (): Promise<SealedTrail> => sealedTrail(postgres, [-105122], 3, { months: ['2025-02-01'] });

async function retentionOf(database: TestDatabase) {
  const pool = testPool(database.appUrl);
  try {
    return await probeAuditRetention(pool);
  } finally {
    await pool.end();
  }
}

const keptIn = (lines: readonly Record<string, unknown>[]) => lines.filter((line) => line['event'] === 'audit.partition_kept').map((line) => [line['month'], line['reason']]);
const eventsBefore = async (database: TestDatabase, instant: string) => (await stateOfTrail(database)).events.filter((event) => String(event['at']) < instant);
const UNKNOWN = { status: 'unknown', blockedMonths: null };

describe('a month that does not verify', () => {
  it.each([
    ['a changed event', `UPDATE audit_events SET action = 'changed' WHERE at < '2026-02-01T00:00:00Z'`, '2026-01', 'events-changed', '2026-02'],
    ['a deleted event', `DELETE FROM audit_events WHERE at < '2026-02-01T00:00:00Z'`, '2026-01', 'events-missing', '2026-02'],
    ['a removed seal', 'DELETE FROM audit_seals WHERE seq = 100', '2026-02', 'seal-missing', '2026-01'],
  ])('with %s is kept as it was, under the finding\'s code, while the other month is removed', async (_name, tamper, kept, code, removed) => {
    const { database } = await januaryAndFebruary();
    await asOwner(database, tamper);
    const before = await stateOfTrail(database);

    const lines = await retained(database, DAYS);

    expect(keptIn(lines)).toEqual([[kept, code], ['2026-03', 'not-sealed']]);
    const after = await stateOfTrail(database);
    expect(after.partitions).toContain(`audit_events_y${kept.replace('-', 'm')}`);
    expect(after.partitions).not.toContain(`audit_events_y${removed.replace('-', 'm')}`);
    expect(after.seals).toEqual(before.seals);
    expect(after.events.filter((event) => String(event['at']).startsWith(kept))).toEqual(before.events.filter((event) => String(event['at']).startsWith(kept)));
    expect(await retentionOf(database)).toEqual({ status: 'blocked', blockedMonths: 2 });
  });

  it('with an inserted event is kept too, and two such months are both counted', async () => {
    const { database } = await januaryAndFebruary();
    await insertEvents(database, [{ at: seconds(-8065, 2) }, { at: seconds(-200, 2) }]);
    const before = await eventsBefore(database, '2026-03');
    expect(keptIn(await retained(database, DAYS))).toEqual([['2026-01', 'events-added'], ['2026-02', 'events-added'], ['2026-03', 'not-sealed']]);
    expect(await eventsBefore(database, '2026-03')).toEqual(before);
    expect(await retentionOf(database)).toEqual({ status: 'blocked', blockedMonths: 3 });
  });
});

describe('the retention state that readiness reads', () => {
  it('is unknown before the first run, blocked while a month cannot be removed and ok once it can', async () => {
    const { database } = await oneMonth();
    expect(await retentionOf(database)).toEqual(UNKNOWN);
    const [event] = await rows(database.ownerUrl, `SELECT action FROM audit_events WHERE at < '2025-03-01'`);
    await asOwner(database, `UPDATE audit_events SET action = 'changed' WHERE at < '2025-03-01'`);
    await retained(database);
    expect(await retentionOf(database)).toEqual({ status: 'blocked', blockedMonths: 1 });
    await asOwner(database, `UPDATE audit_events SET action = $1 WHERE at < '2025-03-01'`, [event?.['action']]);
    await retained(database);
    expect(await retentionOf(database)).toEqual({ status: 'ok', blockedMonths: 0 });
    expect(await partitionsOf(database)).not.toContain('audit_events_y2025m02');
  });

  it('counts a result for two days and no longer', async () => {
    const { database } = await oneMonth();
    await retained(database);
    await asOwner(database, `UPDATE audit_retention_state SET completed_at = now() - interval '47 hours'`);
    expect(await retentionOf(database)).toEqual({ status: 'ok', blockedMonths: 0 });
    await asOwner(database, `UPDATE audit_retention_state SET completed_at = now() - interval '49 hours'`);
    expect(await retentionOf(database)).toEqual(UNKNOWN);
  });

  it('is unknown while a run is going, and takes the result of the run that started last only', async () => {
    const { database } = await oneMonth();
    await retained(database);
    const pool = sealerPool(database);
    try {
      const store = createRetentionStore(pool);
      const [first, second] = [randomUUID(), randomUUID()];
      await store.recordStart(first);
      expect(await retentionOf(database)).toEqual(UNKNOWN);
      await store.recordStart(second);
      await store.recordEnd(first, 0);
      expect(await retentionOf(database)).toEqual(UNKNOWN);
      await store.recordEnd(second, 4);
      expect(await retentionOf(database)).toEqual({ status: 'blocked', blockedMonths: 4 });
    } finally {
      await pool.end();
    }
  });

  it('stays unknown, and nothing is removed, when a partition has bounds that cannot be read', async () => {
    const { database } = await oneMonth();
    await asOwner(database, 'CREATE TABLE public.audit_events_rest PARTITION OF public.audit_events DEFAULT');
    await expect(retained(database)).rejects.toThrow('the audit retention could not be run');
    expect(await partitionsOf(database)).toContain('audit_events_y2025m02');
    expect(await retentionOf(database)).toEqual(UNKNOWN);
  });

  it('is unknown when it cannot be read', async () => {
    const { database } = await oneMonth();
    await retained(database);
    await asOwner(database, `REVOKE SELECT ON audit_retention_state FROM ${database.appRole}`);
    expect(await retentionOf(database)).toEqual(UNKNOWN);
  });

  it('is written by the application login, which cannot remove it', async () => {
    const { database } = await oneMonth();
    await retained(database);
    for (const statement of ['DELETE FROM public.audit_retention_state', 'TRUNCATE public.audit_retention_state']) await expect(rows(database.appUrl, statement)).rejects.toMatchObject({ code: '42501' });
  });

  it('gives the public no right on it, where the owner grants new tables to everyone', async () => {
    const database = await postgres.newDatabase();
    await rows(database.ownerUrl, 'ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO PUBLIC');
    expect((await migratePlain(database)).code).toBe(0);
    const held = await rows(
      database.ownerUrl,
      `SELECT right_of.name AS name FROM unnest(ARRAY['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER']) AS right_of(name)
       WHERE has_table_privilege('public', 'public.audit_retention_state', right_of.name)`,
    );
    expect(held).toEqual([]);
  });

  it('lets no month be removed when a run cannot record that it has started', async () => {
    const { database } = await oneMonth();
    await asOwner(database, `REVOKE INSERT ON audit_retention_state FROM ${database.appRole}`);
    const before = await stateOfTrail(database);
    await expect(retained(database)).rejects.toThrow('the audit retention could not be run');
    expect(await stateOfTrail(database)).toEqual(before);
    expect(await retentionOf(database)).toEqual(UNKNOWN);
  });

  it('stays unknown when a run cannot record that it has ended', async () => {
    const { database } = await oneMonth();
    await asOwner(database, `CREATE FUNCTION public.refuse_end() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.completed_at IS NOT NULL THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$`);
    await asOwner(database, 'CREATE TRIGGER refuse_end BEFORE INSERT OR UPDATE ON public.audit_retention_state FOR EACH ROW EXECUTE FUNCTION public.refuse_end()');
    await expect(retained(database)).rejects.toThrow('the audit retention could not be run');
    expect(await partitionsOf(database)).not.toContain('audit_events_y2025m02');
    expect(await retentionOf(database)).toEqual(UNKNOWN);
  });

  it('of two runs asked for at once records one removal and counts no month as blocked', async () => {
    const { database } = await oneMonth();
    await Promise.all([retained(database), retained(database)]);
    expect(await partitionsOf(database)).not.toContain('audit_events_y2025m02');
    expect(await rows(database.ownerUrl, `SELECT count(*)::int AS removals FROM audit_events WHERE action = 'audit.partition.drop'`)).toEqual([{ removals: 1 }]);
    expect(await retentionOf(database)).toEqual({ status: 'ok', blockedMonths: 0 });
  });
});
