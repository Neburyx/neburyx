import { SealerError, sealDueWindows } from '@neburyx/ee-audit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { appendOn, connect, insertEvents, pastTheSecond, sealerDatabase, sealerPool, sealsOf, seconds, uuidOf } from '../testing/seal-fixtures.js';

const ONE_SECOND = 1_000_000n;

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function sealWith(database: TestDatabase, options: Parameters<typeof sealDueWindows>[1]) {
  const pool = sealerPool(database, 6);
  try {
    return await sealDueWindows(pool, options);
  } finally {
    await pool.end();
  }
}

interface Waiting {
  readonly exclusive: boolean;
  readonly shared: boolean;
}

/** Whether, at this moment, an exclusive and a shared request for the audit lock are both waiting. */
async function waiting(watcher: pg.Client): Promise<Waiting> {
  const found = await watcher.query<{ mode: string }>(`SELECT mode FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`);
  const modes = found.rows.map((row) => row.mode);
  return { exclusive: modes.includes('ExclusiveLock'), shared: modes.includes('ShareLock') };
}

async function until(watcher: pg.Client, ready: (state: Waiting) => boolean, limitMs: number): Promise<Waiting> {
  const deadline = Date.now() + limitMs;
  for (;;) {
    const state = await waiting(watcher);
    if (ready(state) || Date.now() > deadline) {
      return state;
    }
    await sleep(2);
  }
}

describe('the sealer gives way to a writer', () => {
  it('gives up after its attempts within two seconds, holds no value, writes nothing, and seals once the holder has gone', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }]);
    const holder = await connect(database);
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT pg_advisory_xact_lock_shared(audit_lock_key())');
      const started = Date.now();
      const failure = await sealWith(database, { maxWindowsPerRun: 1 }).then(
        () => undefined,
        (error: unknown) => error,
      );
      const took = Date.now() - started;
      expect(failure).toBeInstanceOf(SealerError);
      expect((failure as SealerError).code).toBe('SEAL_LOCK_BUSY');
      expect((failure as SealerError).sqlState).toBe('55P03');
      expect((failure as SealerError).message).not.toMatch(/\d{4}-\d{2}|trace-|audit_lock_key/);
      expect(took).toBeGreaterThan(5 * 50 + 4 * 50 - 100);
      expect(took).toBeLessThan(2000);
      expect(await sealsOf(database)).toEqual([]);
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
    }
    await sealWith(database, { maxWindowsPerRun: 1 });
    expect(await sealsOf(database)).toHaveLength(1);
  });

  it('meets the three-way wait without a deadlock for the writers: both commit, and the window is sealed with the events of both', async () => {
    const database = await sealerDatabase(postgres);
    await rows(database.ownerUrl, `CREATE TABLE lock_target (id int PRIMARY KEY, n int NOT NULL)`);
    await rows(database.ownerUrl, `INSERT INTO lock_target VALUES (1, 0)`);
    await rows(database.ownerUrl, `GRANT SELECT, UPDATE ON lock_target TO ${database.appRole}`);
    const writerA = await connect(database);
    const writerB = await connect(database);
    const watcher = new pg.Client({ connectionString: database.adminUrl });
    await watcher.connect();
    try {
      await writerB.query('BEGIN');
      await writerB.query('UPDATE lock_target SET n = 1 WHERE id = 1');
      await writerA.query('BEGIN');
      expect((await appendOn(writerA, uuidOf(11))).code).toBeUndefined();
      const aUpdate = writerA.query('UPDATE lock_target SET n = 2 WHERE id = 1').then(
        () => undefined,
        (error: unknown) => (error as { code?: string }).code ?? 'unknown',
      );
      await sleep(30);
      const sealing = sealWith(database, { windowMicros: ONE_SECOND, lockTimeoutMs: 150, lockAttempts: 4, lockPauseMs: 20, maxWindowsPerRun: 5 }).then(
        (run) => ({ run }),
        (error: unknown) => ({ error }),
      );
      expect((await until(watcher, (state) => state.exclusive, 1000)).exclusive).toBe(true);
      const bAppend = appendOn(writerB, uuidOf(12));
      const both = await until(watcher, (state) => state.exclusive && state.shared, 400);
      expect(both).toEqual({ exclusive: true, shared: true });
      const b = await bAppend;
      expect(b.code).toBeUndefined();
      await writerB.query('COMMIT');
      expect(await aUpdate).toBeUndefined();
      await writerA.query('COMMIT');
      const outcome = await sealing;
      if ('error' in outcome) {
        expect((outcome.error as SealerError).code).toBe('SEAL_LOCK_BUSY');
      }
      await pastTheSecond();
      await sealWith(database, { windowMicros: ONE_SECOND, maxWindowsPerRun: 20 });
      const stored = await sealsOf(database);
      expect(stored.reduce((sum, seal) => sum + seal.event_count, 0)).toBe(2);
    } finally {
      await watcher.end();
      await writerA.end();
      await writerB.end();
    }
  });

  it('holds the exclusive lock for less than 50 ms at a time over a catch-up of 288 windows and 5,000 events, and no append takes 200 ms', async () => {
    const database = await sealerDatabase(postgres);
    await rows(
      database.ownerUrl,
      `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, trace_id, detail)
       SELECT ('0192f000-0000-7000-8002-' || lpad(g::text, 12, '0'))::uuid, timestamptz '2026-03-01 00:00:00+00' + (g * 17) * interval '1 second',
              '0192f000-0000-7000-8000-00000000ffff', 'investigator', 'graph.expand', 'success', 'trace-' || g, jsonb_build_object('n', g)
       FROM generate_series(1, 5000) AS g`,
    );
    const writer = await connect(database);
    const slowest: number[] = [];
    const failures: string[] = [];
    let running = true;
    const writing = (async () => {
      let number = 100_000;
      while (running) {
        const started = Date.now();
        const outcome = await appendOn(writer, uuidOf(number));
        number += 1;
        slowest.push(Date.now() - started);
        if (outcome.code !== undefined) {
          failures.push(outcome.code);
        }
        await sleep(5);
      }
    })();
    try {
      const run = await sealWith(database, {});
      expect(run.seals).toHaveLength(288);
      expect(run.seals.reduce((sum, seal) => sum + seal.eventCount, 0)).toBeGreaterThan(4900);
      expect(run.lockHeldMs.length).toBe(25);
      expect(Math.max(...run.lockHeldMs)).toBeLessThan(50);
    } finally {
      running = false;
      await writing;
      await writer.end();
    }
    expect(failures).toEqual([]);
    expect(slowest.length).toBeGreaterThan(5);
    expect(Math.max(...slowest)).toBeLessThan(200);
  }, 120_000);
});
