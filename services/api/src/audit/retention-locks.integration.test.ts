import { randomUUID } from 'node:crypto';
import { setTimeout as pause } from 'node:timers/promises';
import { sealDueWindows, verifyAuditRange } from '@neburyx/ee-audit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders, rows, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { dropStatement, partitionsOf, runRetention, stateOfTrail } from '../testing/retention-fixtures.js';
import { appendOn, connect, sealerPool, sealsOf } from '../testing/seal-fixtures.js';
import { sealedTrail, watchedPool, type SealedTrail } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

const acrossTheMonth = (): Promise<SealedTrail> => sealedTrail(postgres, [-2, 1], 5, { months: ['2026-02-01'] });
const RETENTION = { retentionDays: 90 } as const;
const APPENDERS = 4;

interface Appends {
  readonly made: number;
  /** The SQLSTATEs of the appends that failed: an append gives up after 200 ms of waiting. */
  readonly failed: readonly string[];
}

interface Sealing {
  readonly runs: number;
  readonly failed: readonly string[];
}

/** Runs the work while appends go on without pause, and while the sealer keeps sealing when `sealing` is set. */
async function beside<T>(database: TestDatabase, options: { readonly sealing?: boolean }, work: () => Promise<T>): Promise<{ readonly value: T; readonly appends: Appends; readonly sealing: Sealing }> {
  const clients = await Promise.all(Array.from({ length: APPENDERS }, () => connect(database)));
  const pool = sealerPool(database);
  const failed: string[] = [];
  const sealFailures: string[] = [];
  let made = 0;
  let runs = 0;
  let running = true;
  const appending = clients.map(async (client) => {
    while (running) {
      const { code } = await appendOn(client, randomUUID());
      made += 1;
      if (code !== undefined) failed.push(code);
    }
  });
  const sealer = (async () => {
    while (running && options.sealing === true) {
      await sealDueWindows(pool, { maxWindowsPerRun: 1 }).then(
        () => void (runs += 1),
        (error: unknown) => void sealFailures.push(String(error)),
      );
      await pause(5);
    }
  })();
  let value: T;
  try {
    value = await work();
  } finally {
    running = false;
    await Promise.all([...appending, sealer]);
    await Promise.all(clients.map((client) => client.end()));
    await pool.end();
  }
  return { value, appends: { made, failed }, sealing: { runs, failed: sealFailures } };
}

/** Holds the locks the statement takes, in a transaction of its own, while the work runs. */
async function holding<T>(url: string, statement: string, work: () => Promise<T>): Promise<T> {
  const pool = testPool(url);
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
    await client.query(statement);
    return await work();
  } finally {
    await client.query('ROLLBACK');
    client.release();
    await pool.end();
  }
}

/** Looks at the locks of the removal's connection, over and over, while the work runs. */
async function watched<T>(database: TestDatabase, work: () => Promise<T>): Promise<{ readonly result: T; readonly samples: { withMonthLock: number; withAppendLock: number } }> {
  const pool = testPool(database.adminUrl);
  const samples = { withMonthLock: 0, withAppendLock: 0 };
  let running = true;
  const watching = (async () => {
    while (running) {
      const found = await pool.query<{ month_lock: boolean; append_lock: boolean }>(
        `SELECT coalesce(bool_or(locks.locktype = 'relation' AND locks.mode = 'ShareRowExclusiveLock'), false) AS month_lock, coalesce(bool_or(locks.locktype = 'advisory' AND (locks.classid::bigint << 32 | locks.objid::bigint) = public.audit_lock_key()), false) AS append_lock
         FROM pg_stat_activity AS activity JOIN pg_locks AS locks ON locks.pid = activity.pid AND locks.granted
         WHERE activity.datname = $1 AND activity.state = 'active' AND activity.query LIKE 'SELECT public.audit_drop_partition%'`,
        [new URL(database.appUrl).pathname.slice(1)],
      );
      if (found.rows[0]?.month_lock === true) samples.withMonthLock += 1;
      if (found.rows[0]?.append_lock === true) samples.withAppendLock += 1;
      await pause(2);
    }
  })();
  try {
    return { result: await work(), samples };
  } finally {
    running = false;
    await watching;
    await pool.end();
  }
}

const eventsOfFebruary = async (database: TestDatabase) => (await stateOfTrail(database)).events.filter((event) => String(event['at']).startsWith('2026-02') || event['action'] === 'audit.partition.drop');

describe('the removal of a month beside running work', () => {
  it('gives up while a reader holds the trail, changing nothing, and no append fails', async () => {
    const { database } = await acrossTheMonth();
    const before = await eventsOfFebruary(database);
    const { value, appends } = await holding(database.appUrl, 'SELECT count(*) FROM public.audit_events', () => beside(database, {}, () => runRetention(database, RETENTION)));
    expect(value.dropped).toEqual([]);
    expect(value.kept).toContainEqual({ month: '2026-02', reason: 'busy' });
    expect(await partitionsOf(database)).toContain('audit_events_y2026m02');
    expect(await eventsOfFebruary(database)).toEqual(before);
    expect(appends.failed).toEqual([]);
    expect(appends.made).toBeGreaterThan(100);
  });

  it('does not hold the append lock while it retries, so a sealer asking for that lock queues no append behind it', async () => {
    const { database } = await acrossTheMonth();
    const { value, appends } = await holding(database.appUrl, 'SELECT count(*) FROM public.audit_events', () => beside(database, { sealing: true }, () => watched(database, () => runRetention(database, RETENTION))));
    expect(value.result.kept).toContainEqual({ month: '2026-02', reason: 'busy' });
    expect(value.samples.withMonthLock, 'the removal was seen at work').toBeGreaterThan(0);
    expect(value.samples.withAppendLock).toBe(0);
    expect(appends.failed).toEqual([]);
  });

  it('gives up while another transaction holds the month, and no append fails', async () => {
    const { database } = await acrossTheMonth();
    // a mode that lets the verification read and keeps the removal from its own lock
    const { value, appends } = await holding(database.ownerUrl, 'LOCK TABLE public.audit_events_y2026m02 IN EXCLUSIVE MODE', () => beside(database, {}, () => runRetention(database, RETENTION)));
    expect(value.dropped).toEqual([]);
    expect(value.kept).toContainEqual({ month: '2026-02', reason: 'busy' });
    expect(await partitionsOf(database)).toContain('audit_events_y2026m02');
    expect(appends.failed).toEqual([]);
  });

  it('removes the month with appends going on without pause and the sealer running: every append and every seal run succeeds, and the trail verifies', async () => {
    const { database } = await acrossTheMonth();
    const before = (await sealsOf(database)).length;
    const { value, appends, sealing } = await beside(database, { sealing: true }, async () => {
      const run = await runRetention(database, RETENTION);
      // long enough for the sealer to seal beside the removal and after it
      await pause(200);
      return run;
    });
    expect(value.dropped).toEqual([{ month: '2026-02', events: 1 }]);
    expect(await partitionsOf(database)).not.toContain('audit_events_y2026m02');
    expect(appends.failed).toEqual([]);
    expect(sealing.failed).toEqual([]);
    expect(sealing.runs).toBeGreaterThan(0);
    expect((await sealsOf(database)).length).toBeGreaterThan(before);
    const pool = sealerPool(database);
    try {
      expect(await verifyAuditRange(pool)).toMatchObject({ outcome: 'ok' });
    } finally {
      await pool.end();
    }
  });

  it('gives up while a verification holds its snapshot, and the verification then passes', async () => {
    const { database } = await acrossTheMonth();
    const before = await eventsOfFebruary(database);
    const pool = sealerPool(database);
    const gate = { reading: (): void => undefined, resume: (): void => undefined };
    const reading = new Promise<void>((resolve) => void (gate.reading = resolve));
    const resumed = new Promise<void>((resolve) => void (gate.resume = resolve));
    // held after its first read of the events, in its own transaction, as a long check is
    const held = watchedPool(pool, {
      afterStatement: async (text) => {
        if (!text.includes('FROM public.audit_events')) return;
        gate.reading();
        await resumed;
      },
    });
    try {
      const verification = verifyAuditRange(held);
      await reading;
      const { value, appends, sealing } = await beside(database, { sealing: true }, () => runRetention(database, RETENTION));
      gate.resume();
      expect(sealing.failed).toEqual([]);
      expect(value.kept).toContainEqual({ month: '2026-02', reason: 'busy' });
      expect(await eventsOfFebruary(database)).toEqual(before);
      expect(appends.failed).toEqual([]);
      expect(await verification).toMatchObject({ outcome: 'ok', eventsNotChecked: { seals: 0 } });
    } finally {
      gate.resume();
      await pool.end();
    }
  });

  it('never waits for a lock while it holds the trail: it gives up while the partition of today is held, and removes the month once it is free', async () => {
    const { database } = await acrossTheMonth();
    const now = new Date();
    const today = `audit_events_y${now.getUTCFullYear()}m${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
    const reference = (await sealsOf(database)).find((seal) => seal.window_end === '2026-03-01T00:00:00Z');
    const values = ['2026-02-01', 90, reference?.seq, Buffer.from(reference?.seal_hash ?? '', 'hex'), 'not-checked-no-key'];
    const drop = () => rows(database.appUrl, dropStatement, values);
    const sampling = testPool(database.adminUrl);
    let waitedHoldingTheTrail = 0;
    let running = true;
    const watching = (async () => {
      while (running) {
        const found = await sampling.query<{ waiting: number }>(
          `SELECT count(*)::int AS waiting FROM pg_stat_activity AS activity
           WHERE activity.datname = current_database() AND activity.wait_event_type = 'Lock'
             AND EXISTS (SELECT 1 FROM pg_locks AS locks WHERE locks.pid = activity.pid AND locks.granted AND locks.relation = 'public.audit_events'::regclass AND locks.mode = 'AccessExclusiveLock')`,
        );
        waitedHoldingTheTrail += found.rows[0]?.waiting ?? 0;
        await pause(2);
      }
    })();
    try {
      await holding(database.ownerUrl, `LOCK TABLE public.${today} IN SHARE MODE`, async () => {
        await expect(drop()).rejects.toMatchObject({ code: '55P03' });
      });
    } finally {
      running = false;
      await watching;
      await sampling.end();
    }
    expect(waitedHoldingTheTrail).toBe(0);
    expect(await partitionsOf(database)).toContain('audit_events_y2026m02');
    expect(await drop()).toEqual([{ events: '1' }]);
    expect(await partitionsOf(database)).not.toContain('audit_events_y2026m02');
  });
});
