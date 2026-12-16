import { SealerError, sealDueWindows } from '@neburyx/ee-audit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { GENESIS_HEX, chainProblems, expectedSeal, insertEvents, sealerDatabase, sealerPool, sealsOf, seconds, windowBounds } from '../testing/seal-fixtures.js';

const ONE_SECOND = 1_000_000n;
const ONE_DAY = 86_400_000_000n;

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

async function seal(database: TestDatabase, options: Parameters<typeof sealDueWindows>[1] = {}) {
  const pool = sealerPool(database);
  try {
    return await sealDueWindows(pool, options);
  } finally {
    await pool.end();
  }
}

describe('windows in order, with no gap', () => {
  it('adds nothing and raises no error when the latest seal ends after the database clock', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 1) }]);
    await rows(
      database.ownerUrl,
      `INSERT INTO audit_seals (seq, window_start, window_end, event_count, events_hash, prev_seal_hash, seal_hash, sealed_at)
       VALUES (1, now() + interval '1 hour', now() + interval '1 hour 5 minutes', 0, '\\x00', '\\x00', '\\x00', now())`,
    );
    const run = await seal(database);
    expect(run.seals).toEqual([]);
    expect(await sealsOf(database)).toHaveLength(1);
  });

  it('seals one window after the other, empty ones included, each chained to the one before', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 3) }, { at: seconds(3, 10) }, { at: seconds(3, 20) }, { at: seconds(7, 1) }]);
    const run = await seal(database, { maxWindowsPerRun: 9 });
    const stored = await sealsOf(database);
    expect(stored.map((row) => row.event_count)).toEqual([1, 0, 0, 2, 0, 0, 0, 1, 0]);
    expect(run.seals.map((sealed) => sealed.seq)).toEqual([1n, 2n, 3n, 4n, 5n, 6n, 7n, 8n, 9n]);
    expect(stored[1]?.events_hash).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    expect(stored[0]?.prev_seal_hash).toBe(GENESIS_HEX);
    expect(await chainProblems(database)).toEqual([]);
    expect(stored[8]?.window_start).toBe(windowBounds(8).start);
  });

  it('seals up to the last window that has ended and no further, and adds nothing when nothing is due', async () => {
    const database = await sealerDatabase(postgres);
    const before = Date.now();
    await insertEvents(database, [{ at: new Date(before - 3 * 24 * 3600 * 1000).toISOString() }]);
    await rows(database.ownerUrl, `SELECT public.audit_partition_ensure(date_trunc('month', now() - interval '3 days')::date)`);
    const run = await seal(database, { windowMicros: ONE_DAY, maxWindowsPerRun: 50 });
    const stored = await sealsOf(database);
    expect(stored.length).toBeGreaterThanOrEqual(3);
    const last = stored[stored.length - 1];
    const lastEnd = Date.parse(last?.window_end ?? '');
    const instant = Number((run.instantMicros ?? 0n) / 1000n);
    expect(lastEnd).toBeLessThanOrEqual(instant);
    expect(lastEnd + 24 * 3600 * 1000).toBeGreaterThan(instant);
    const again = await seal(database, { windowMicros: ONE_DAY, maxWindowsPerRun: 50 });
    expect(again.seals).toEqual([]);
    expect(await sealsOf(database)).toHaveLength(stored.length);
    expect(await chainProblems(database)).toEqual([]);
  });

  it('seals 288 windows in transactions of 12 in one run and the rest in the next, with no gap and no overlap', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 1) }, { at: seconds(100, 1) }, { at: seconds(300, 1) }]);
    const first = await seal(database);
    expect(first.seals).toHaveLength(288);
    expect(first.lockHeldMs).toHaveLength(1 + 24);
    const afterFirst = await sealsOf(database);
    expect(afterFirst[287]?.window_end).toBe(windowBounds(287).end);
    const second = await seal(database, { maxWindowsPerRun: 13 });
    expect(second.seals.map((sealed) => sealed.seq)).toEqual(Array.from({ length: 13 }, (_value, index) => BigInt(289 + index)));
    const stored = await sealsOf(database);
    expect(stored[288]?.window_start).toBe(afterFirst[287]?.window_end);
    expect(stored[300]?.event_count).toBe(1);
    expect(await chainProblems(database)).toEqual([]);
  }, 120_000);

  it('keeps the seals of the first batch and writes the next one after the failure of the second batch', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 1) }, { at: seconds(3, 1) }]);
    let calls = 0;
    const failure = await seal(database, {
      windowsPerWrite: 2,
      maxWindowsPerRun: 6,
      betweenReadAndWrite: () => {
        calls += 1;
        return calls === 2 ? Promise.reject(new Error('a failure with a value in it: trace-secret')) : Promise.resolve();
      },
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(SealerError);
    expect((failure as SealerError).message).not.toContain('secret');
    expect(await sealsOf(database)).toHaveLength(2);
    const next = await seal(database, { windowsPerWrite: 2, maxWindowsPerRun: 2 });
    expect(next.seals.map((sealed) => sealed.seq)).toEqual([3n, 4n]);
    expect(await chainProblems(database)).toEqual([]);
  });

  it('writes each seal once and breaks no chain when two sealers run at the same time on one-second windows', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 1) }, { at: seconds(0, 2) }, { at: seconds(0, 4) }, { at: seconds(0, 6) }]);
    const options = { windowMicros: ONE_SECOND, windowsPerWrite: 3, maxWindowsPerRun: 9 };
    const results = await Promise.allSettled([seal(database, options), seal(database, options)]);
    expect(results.map((result) => result.status)).toEqual(['fulfilled', 'fulfilled']);
    const stored = await sealsOf(database);
    expect(stored.length).toBeGreaterThanOrEqual(9);
    expect(new Set(stored.map((row) => row.seq)).size).toBe(stored.length);
    expect(await chainProblems(database)).toEqual([]);
  });

  it('writes no seal for a window that changed after it was read, and seals it with the new row at the next run', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 1) }]);
    const failure = await seal(database, {
      maxWindowsPerRun: 1,
      betweenReadAndWrite: () => insertEvents(database, [{ at: seconds(0, 2) }]),
    }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(SealerError);
    expect((failure as SealerError).code).toBe('SEAL_CHANGED');
    expect(await sealsOf(database)).toEqual([]);
    await seal(database, { maxWindowsPerRun: 1 });
    const { start, end } = windowBounds(0);
    const expected = await expectedSeal(database, 1, start, end, GENESIS_HEX);
    expect(expected.count).toBe(2);
    expect((await sealsOf(database))[0]).toMatchObject({ event_count: 2, seal_hash: expected.sealHash });
  });
});
