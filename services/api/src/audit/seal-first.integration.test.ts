import { SealerError, sealDueWindows } from '@neburyx/ee-audit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attempt, removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { GENESIS_HEX, eventsOfWindow, expectedSeal, insertEvents, sealerDatabase, sealerPool, sealsOf, seconds, windowBounds } from '../testing/seal-fixtures.js';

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

describe('the first window that holds an event', () => {
  it('writes no seal and raises no error when there is no event', async () => {
    const database = await sealerDatabase(postgres);
    const run = await seal(database);
    expect(run.seals).toEqual([]);
    expect(await sealsOf(database)).toEqual([]);
  });

  it('does not seal a window that has not ended', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: new Date().toISOString() }]);
    const run = await seal(database);
    expect(run.seals).toEqual([]);
    expect(await sealsOf(database)).toEqual([]);
  });

  it('raises an error that holds no value, writes nothing and leaves no lock when the database refuses the seal', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 10) }]);
    await rows(database.ownerUrl, `REVOKE INSERT ON audit_seals FROM ${database.appRole}`);
    const failure = await seal(database, { maxWindowsPerRun: 1 }).then(
      () => undefined,
      (error: unknown) => error,
    );
    expect(failure).toBeInstanceOf(SealerError);
    expect((failure as SealerError).code).toBe('SEAL_FAILED');
    expect((failure as SealerError).sqlState).toBe('42501');
    expect((failure as SealerError).message).not.toMatch(/audit_seals|trace-|2026/);
    expect(await sealsOf(database)).toEqual([]);
    const client = new pg.Client({ connectionString: database.appUrl });
    await client.connect();
    try {
      const started = Date.now();
      await client.query(`SELECT audit_append('0192f000-0000-7000-8000-0000000000aa', '0192f000-0000-7000-8000-00000000ffff', 'investigator', 'graph.expand', 'success', null, null, null, null, 'trace-x', null)`);
      expect(Date.now() - started).toBeLessThan(150);
    } finally {
      await client.end();
    }
  });

  it('seals the window of the earliest event: seq 1, the story-1 hashes over its events, no signature', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(2, 200) }, { at: seconds(2, 5) }, { at: seconds(2, 5), id: '0192f000-0000-7000-8000-ffffffffff01' }, { at: seconds(3, 1) }]);
    const run = await seal(database, { maxWindowsPerRun: 1 });
    const { start, end } = windowBounds(2);
    const expected = await expectedSeal(database, 1, start, end, GENESIS_HEX);
    expect(expected.count).toBe(3);
    const stored = await sealsOf(database);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ seq: '1', window_start: start, window_end: end, event_count: 3, events_hash: expected.eventsHash, prev_seal_hash: GENESIS_HEX, seal_hash: expected.sealHash, signature: null });
    expect(run.seals.map((sealed) => sealed.seq)).toEqual([1n]);
    expect(run.seals[0]?.sealHash.toString('hex')).toBe(expected.sealHash);
    const sealedAt = await rows(database.ownerUrl, `SELECT (sealed_at > now() - interval '1 minute') AS recent FROM audit_seals`);
    expect(sealedAt[0]?.recent).toBe(true);
  });

  it('hashes events one microsecond apart and events with the same time in the order (at, id), under a database zone that is not UTC', async () => {
    const database = await sealerDatabase(postgres, { nonUtc: true });
    const at = seconds(1, 30, '123456');
    const later = seconds(1, 30, '123457');
    await insertEvents(database, [
      { at: later },
      { at },
      { at, id: '0192f000-0000-7000-8000-000000000001' },
      { at, id: '0192f000-0000-7000-8000-fffffffffff0' },
    ]);
    await seal(database, { maxWindowsPerRun: 1 });
    const { start, end } = windowBounds(1);
    const events = await eventsOfWindow(database, start, end);
    expect(events.map((event) => event.at)).toEqual([at, at, at, later]);
    expect(events[0]?.id).toBe('0192f000-0000-7000-8000-000000000001');
    expect(events[2]?.id).toBe('0192f000-0000-7000-8000-fffffffffff0');
    const expected = await expectedSeal(database, 1, start, end, GENESIS_HEX);
    expect((await sealsOf(database))[0]).toMatchObject({ events_hash: expected.eventsHash, seal_hash: expected.sealHash, event_count: 4 });
  });

  it('keeps an event at exactly the end of the window out of it', async () => {
    const database = await sealerDatabase(postgres);
    const { start, end } = windowBounds(4);
    await insertEvents(database, [{ at: start.replace('Z', '.000000Z') }, { at: end.replace('Z', '.000000Z') }]);
    await seal(database, { maxWindowsPerRun: 1 });
    expect((await sealsOf(database))[0]).toMatchObject({ window_start: start, window_end: end, event_count: 1 });
  });

  it('is written by the application login, which can neither change nor remove the seal', async () => {
    const database = await sealerDatabase(postgres);
    await insertEvents(database, [{ at: seconds(0, 1) }]);
    await seal(database, { maxWindowsPerRun: 1 });
    expect(await sealsOf(database)).toHaveLength(1);
    expect(await attempt(database.appUrl, `UPDATE audit_seals SET event_count = 9`)).toMatch(/permission denied/);
    expect(await attempt(database.appUrl, `DELETE FROM audit_seals`)).toMatch(/permission denied/);
    expect(await sealsOf(database)).toHaveLength(1);
  });
});
