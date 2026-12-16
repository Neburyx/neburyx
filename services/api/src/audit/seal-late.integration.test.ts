import { SealerError, sealDueWindows } from '@neburyx/ee-audit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { GENESIS_HEX, appendOn, chainProblems, connect, pastTheSecond, sealerDatabase, sealerPool, sealsOf, uuidOf } from '../testing/seal-fixtures.js';

const ONE_SECOND = 1_000_000n;
const APPENDERS = 8;
const APPENDS_EACH = 100;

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

async function eventTotal(database: TestDatabase, before: string): Promise<number> {
  return Number((await rows(database.ownerUrl, `SELECT count(*)::int AS total FROM audit_events WHERE at < $1::timestamptz`, [before]))[0]?.total);
}

describe('a row that commits late', () => {
  it('is waited for: a transaction open when the sealer starts and committed within 100 ms is counted in the seal of its window', async () => {
    const database = await sealerDatabase(postgres);
    const writer = await connect(database);
    try {
      await writer.query('BEGIN');
      expect((await appendOn(writer, uuidOf(1))).code).toBeUndefined();
      await pastTheSecond();
      const sealing = sealWith(database, { windowMicros: ONE_SECOND, maxWindowsPerRun: 5 });
      await sleep(100);
      const committedAt = BigInt(Date.now()) * 1000n;
      await writer.query('COMMIT');
      const run = await sealing;
      expect(run.instantMicros ?? 0n).toBeGreaterThan(committedAt);
      const stored = await sealsOf(database);
      expect(stored[0]?.event_count).toBe(1);
      expect(stored[0]?.prev_seal_hash).toBe(GENESIS_HEX);
      expect(await chainProblems(database)).toEqual([]);
    } finally {
      await writer.end();
    }
  });

  it('fails the run when the transaction stays open longer than the retry time, and a later run seals the window with the event in it', async () => {
    const database = await sealerDatabase(postgres);
    const writer = await connect(database);
    try {
      await writer.query('BEGIN');
      expect((await appendOn(writer, uuidOf(2))).code).toBeUndefined();
      await pastTheSecond();
      const failure = await sealWith(database, { windowMicros: ONE_SECOND, lockAttempts: 2, lockPauseMs: 10 }).then(
        () => undefined,
        (error: unknown) => error,
      );
      expect(failure).toBeInstanceOf(SealerError);
      expect((failure as SealerError).code).toBe('SEAL_LOCK_BUSY');
      expect(await sealsOf(database)).toEqual([]);
      await writer.query('COMMIT');
      await sealWith(database, { windowMicros: ONE_SECOND, maxWindowsPerRun: 5 });
      expect((await sealsOf(database))[0]?.event_count).toBe(1);
    } finally {
      await writer.end();
    }
  });

  it('gets a time after the last seal for an event appended once the seal has committed', async () => {
    const database = await sealerDatabase(postgres);
    const writer = await connect(database);
    try {
      expect((await appendOn(writer, uuidOf(3))).code).toBeUndefined();
      await pastTheSecond();
      await sealWith(database, { windowMicros: ONE_SECOND, maxWindowsPerRun: 50 });
      const sealed = await sealsOf(database);
      expect(sealed.length).toBeGreaterThan(0);
      const after = await appendOn(writer, uuidOf(4));
      expect(after.code).toBeUndefined();
      const ahead = await rows(database.ownerUrl, `SELECT bool_and(e.at > s.window_end) AS later FROM audit_events e, (SELECT max(window_end) AS window_end FROM audit_seals) s WHERE e.id = $1`, [uuidOf(4)]);
      expect(ahead[0]?.later).toBe(true);
    } finally {
      await writer.end();
    }
  });

  it('is refused with AU001 when a seal ends after the database clock, which is what a clock that stepped back leaves', async () => {
    const database = await sealerDatabase(postgres);
    await rows(
      database.ownerUrl,
      `INSERT INTO audit_seals (seq, window_start, window_end, event_count, events_hash, prev_seal_hash, seal_hash, sealed_at)
       VALUES (1, now(), now() + interval '1 hour', 0, '\\x00', '\\x00', '\\x00', now())`,
    );
    const writer = await connect(database);
    try {
      expect((await appendOn(writer, uuidOf(5))).code).toBe('AU001');
      expect(await rows(database.ownerUrl, `SELECT count(*)::int AS total FROM audit_events`)).toEqual([{ total: 0 }]);
    } finally {
      await writer.end();
    }
  });

  it('is never refused, and counted once, when many writers append while the sealer runs again and again on one-second windows', async () => {
    const database = await sealerDatabase(postgres);
    const failures: string[] = [];
    let running = true;
    const sealerErrors: string[] = [];
    const sealerLoop = (async () => {
      while (running) {
        try {
          await sealWith(database, { windowMicros: ONE_SECOND, maxWindowsPerRun: 20 });
        } catch (error) {
          sealerErrors.push((error as SealerError).code);
        }
        await sleep(100);
      }
    })();
    const appenders = Array.from({ length: APPENDERS }, async (_value, index) => {
      const client = await connect(database);
      try {
        for (let count = 0; count < APPENDS_EACH; count += 1) {
          const outcome = await appendOn(client, uuidOf(1000 + index * APPENDS_EACH + count));
          if (outcome.code !== undefined) {
            failures.push(outcome.code);
          }
          await sleep(30);
        }
      } finally {
        await client.end();
      }
    });
    await Promise.all(appenders);
    running = false;
    await sealerLoop;
    await pastTheSecond();
    await sealWith(database, { windowMicros: ONE_SECOND, maxWindowsPerRun: 50 });
    expect(failures).toEqual([]);
    expect(sealerErrors.filter((code) => code !== 'SEAL_LOCK_BUSY')).toEqual([]);
    const stored = await sealsOf(database);
    const filled = stored.filter((seal) => seal.event_count > 0);
    expect(filled.length).toBeGreaterThan(1);
    const lastEnd = stored[stored.length - 1]?.window_end ?? '';
    const sealedTotal = stored.reduce((sum, seal) => sum + seal.event_count, 0);
    expect(sealedTotal).toBe(await eventTotal(database, lastEnd));
    expect(sealedTotal).toBe(APPENDERS * APPENDS_EACH);
    expect(await chainProblems(database)).toEqual([]);
  }, 120_000);
});
