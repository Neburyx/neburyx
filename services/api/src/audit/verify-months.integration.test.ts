import { verifyAuditRange, type AuditVerification, type VerifyPool } from '@neburyx/ee-audit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { appendOn, connect, insertEvents, sealerPool, seconds, uuidOf } from '../testing/seal-fixtures.js';
import { asOwner, countsOf, recordingPool, sealedTrail, watchedPool } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

async function verify(database: TestDatabase, seen: string[] = []): Promise<AuditVerification> {
  const pool = sealerPool(database);
  try {
    return await verifyAuditRange(recordingPool(pool, seen));
  } finally {
    await pool.end();
  }
}

function describeFindings(result: AuditVerification): readonly unknown[] {
  if (result.outcome !== 'findings') throw new Error(`expected findings, got ${result.outcome}`);
  return result.findings.map((finding) => [finding.code, finding.seq, countsOf(finding).stored, countsOf(finding).found]);
}

const FEBRUARY_AND_MARCH = { months: ['2026-02-01'] } as const;
/** Windows -2 and -1 fall on the last minutes of February, windows 0 to 2 on the first of March. */
const ACROSS_THE_MONTH = [-2, 1];

describe('a month that still has its partition', () => {
  it('is checked against its events, also when the partition was replaced by an empty one made for the month', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4);
    await asOwner(database, 'DROP TABLE public.audit_events_y2026m03');
    await asOwner(database, 'SELECT public.audit_partition_ensure($1::date)', ['2026-03-01']);
    expect(describeFindings(await verify(database))).toEqual([['events-missing', 1n, 1, 0]]);
  });

  it('is checked against its events when the owner renamed the partition, since only its bounds count', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4);
    await asOwner(database, 'ALTER TABLE public.audit_events_y2026m03 RENAME TO audit_events_some_other_name');
    await asOwner(database, `UPDATE audit_events SET action = 'changed' WHERE at >= $1::timestamptz AND at < $2::timestamptz`, [seconds(1), seconds(2)]);
    expect(describeFindings(await verify(database))).toEqual([['events-changed', 2n, 1, 1]]);
  });
});

describe('a month that was dropped', () => {
  it('is verified from its seals: ok, with the seals not checked against events and their months counted', async () => {
    const { database } = await sealedTrail(postgres, ACROSS_THE_MONTH, 5, FEBRUARY_AND_MARCH);
    await asOwner(database, 'DROP TABLE public.audit_events_y2026m02');
    expect(await verify(database)).toEqual({ outcome: 'ok', sealsChecked: 5, firstSeq: 1n, lastSeq: 5n, lastSealHash: expect.any(Buffer), eventsNotChecked: { seals: 2, months: ['2026-02'] }, signaturesChecked: false, anchorsChecked: false });
  });

  it('still has its seals checked as a chain: an altered seal and a removed seal are found', async () => {
    const { database } = await sealedTrail(postgres, ACROSS_THE_MONTH, 5, FEBRUARY_AND_MARCH);
    await asOwner(database, 'DROP TABLE public.audit_events_y2026m02');
    await asOwner(database, 'UPDATE audit_seals SET event_count = event_count + 1 WHERE seq = 1');
    expect(describeFindings(await verify(database))).toEqual([['seal-changed', 1n, null, null]]);
    const second = await sealedTrail(postgres, ACROSS_THE_MONTH, 5, FEBRUARY_AND_MARCH);
    await asOwner(second.database, 'DROP TABLE public.audit_events_y2026m02');
    await asOwner(second.database, 'DELETE FROM audit_seals WHERE seq = 2');
    expect(describeFindings(await verify(second.database))).toEqual([['seal-missing', 2n, null, null]]);
  });

  it('does not read the events of the dropped month, and lists the partitions once for the whole run', async () => {
    const { database } = await sealedTrail(postgres, ACROSS_THE_MONTH, 5, FEBRUARY_AND_MARCH);
    await asOwner(database, 'DROP TABLE public.audit_events_y2026m02');
    const seen: string[] = [];
    await verify(database, seen);
    expect(seen.filter((text) => text.includes('ORDER BY at, id'))).toHaveLength(3);
    expect(seen.filter((text) => text.includes('pg_inherits'))).toHaveLength(1);
  });
});

describe('events before the chain', () => {
  it('are found where an owner made a partition for a month before the chain and put an event in it', async () => {
    const { database } = await sealedTrail(postgres, [2, 3], 4, FEBRUARY_AND_MARCH);
    await insertEvents(database, [{ at: seconds(-10, 5) }]);
    expect(describeFindings(await verify(database))).toEqual([['events-before-chain', null, null, 1]]);
  });

  it('are not there when the first month was dropped: nothing to read and the check is ok', async () => {
    const { database } = await sealedTrail(postgres, ACROSS_THE_MONTH, 5, FEBRUARY_AND_MARCH);
    await asOwner(database, 'DROP TABLE public.audit_events_y2026m02');
    expect(await verify(database)).toMatchObject({ outcome: 'ok', firstSeq: 1n });
  });
});

describe('a partition dropped while the check is running', () => {
  it('waits for the check or gives up on its own short timeout, the check reports no false finding, and an append made meanwhile is not refused', async () => {
    const { database } = await sealedTrail(postgres, ACROSS_THE_MONTH, 5, FEBRUARY_AND_MARCH);
    let locked: () => void = () => undefined;
    const lockTaken = new Promise<void>((resolve) => {
      locked = resolve;
    });
    let proceed: () => void = () => undefined;
    const mayProceed = new Promise<void>((resolve) => {
      proceed = resolve;
    });
    const real = sealerPool(database);
    const gated = watchedPool(real, {
      afterStatement: async (text) => {
        if (text.startsWith('LOCK TABLE')) {
          locked();
          await mayProceed;
        }
      },
    });
    const running = verifyAuditRange(gated);
    await lockTaken;
    const dropper = new pg.Client({ connectionString: database.ownerUrl });
    const monitor = new pg.Client({ connectionString: database.ownerUrl });
    let writer: pg.Client | undefined;
    let appended: { readonly code?: string } = {};
    let result: AuditVerification | undefined;
    let dropped = 'not tried';
    let waited = Number.POSITIVE_INFINITY;
    const waitUntil = async (what: string, sql: string, values: readonly unknown[] = []): Promise<void> => {
      const deadline = Date.now() + 5000;
      while ((await monitor.query(sql, [...values])).rowCount === 0) {
        if (Date.now() > deadline) throw new Error(`${what} never happened`);
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    };
    try {
      writer = await connect(database);
      await dropper.connect();
      await monitor.connect();
      await dropper.query(`SET lock_timeout = '100ms'`);
      const writerPid = (await writer.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]?.pid;
      const dropping = dropper.query('DROP TABLE public.audit_events_y2026m02').then(
        () => 'dropped',
        (error: { code?: string }) => error.code ?? 'failed',
      );
      await waitUntil('the drop queued behind the check', `SELECT 1 FROM pg_locks WHERE NOT granted AND mode = 'AccessExclusiveLock' AND relation IN ('public.audit_events'::regclass, 'public.audit_events_y2026m02'::regclass)`);
      const started = Date.now();
      const appending = appendOn(writer, uuidOf(77));
      await waitUntil('the append queued behind the drop', 'SELECT 1 FROM pg_locks WHERE NOT granted AND pid = $1', [writerPid]);
      appended = await appending;
      waited = Date.now() - started;
      dropped = await dropping;
    } finally {
      proceed();
      result = await running.catch(() => undefined);
      await writer?.end().catch(() => undefined);
      await dropper.end().catch(() => undefined);
      await monitor.end().catch(() => undefined);
      await real.end();
    }
    expect(dropped).toBe('55P03');
    expect(appended.code).toBeUndefined();
    expect(waited).toBeLessThan(1000);
    expect(result).toMatchObject({ outcome: 'ok', sealsChecked: 5, eventsNotChecked: { seals: 0, months: [] }, signaturesChecked: false, anchorsChecked: false });
  });
});
