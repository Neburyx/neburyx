import { verifyAuditRange, type AuditVerification, type VerifyOptions } from '@neburyx/ee-audit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { insertEvents, sealerPool, seconds } from '../testing/seal-fixtures.js';
import { asOwner, countsOf, endOfWindow, recordingPool, sealedTrail } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

async function verify(database: TestDatabase, options: VerifyOptions = {}, seen: string[] = []): Promise<AuditVerification> {
  const pool = sealerPool(database);
  try {
    return await verifyAuditRange(recordingPool(pool, seen), options);
  } finally {
    await pool.end();
  }
}

function describeFindings(result: AuditVerification): readonly unknown[] {
  if (result.outcome !== 'findings') throw new Error(`expected findings, got ${result.outcome}`);
  return result.findings.map((finding) => [finding.code, finding.seq, countsOf(finding).found]);
}

const EVENTS_IN = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11];
const eventReads = (seen: readonly string[]): number => seen.filter((text) => text.includes('ORDER BY at, id')).length;

describe('the seals that are removed', () => {
  it('reports the seal before the range as missing, by its seq, when it was removed', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 12);
    await asOwner(database, 'DELETE FROM audit_seals WHERE seq = 3');
    expect(describeFindings(await verify(database, { fromMicros: endOfWindow(2) }))).toEqual([['seal-missing', 3n, null]]);
  });

  it('reports a seal removed from the middle of the range with the first seq that is gone', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 12);
    await asOwner(database, 'DELETE FROM audit_seals WHERE seq IN (6, 7)');
    expect(describeFindings(await verify(database, { fromMicros: endOfWindow(2), toMicros: endOfWindow(10) }))).toEqual([['seal-missing', 6n, null]]);
  });

  it('reports seal 1 as missing when it was removed and the range is from the start', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 12);
    await asOwner(database, 'DELETE FROM audit_seals WHERE seq = 1');
    expect(describeFindings(await verify(database))).toEqual([['seal-missing', 1n, null]]);
  });
});

describe('the seals before a range', () => {
  it('reports seal 1 as missing when several seals from the start were removed, from the start of the chain', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 12);
    await asOwner(database, 'DELETE FROM audit_seals WHERE seq IN (1, 2, 3)');
    expect(describeFindings(await verify(database))).toEqual([['seal-missing', 1n, null]]);
  });

  it('chains the range to the stored seal before it, and does not mind a field of that seal that has no part in the link', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 12);
    await asOwner(database, `UPDATE audit_seals SET event_count = -1, signature = '\\x0102', events_hash = '\\x01', sealed_at = 'infinity' WHERE seq = 4`);
    expect(await verify(database, { fromMicros: endOfWindow(3) })).toMatchObject({ outcome: 'ok', firstSeq: 5n, sealsChecked: 8 });
  });

  it('is seal-malformed, by its seq, when the seal before the range has a seal hash that is not 32 bytes', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 12);
    await asOwner(database, `UPDATE audit_seals SET seal_hash = '\\x0102' WHERE seq = 4`);
    expect(describeFindings(await verify(database, { fromMicros: endOfWindow(3) }))).toEqual([['seal-malformed', 4n, null]]);
  });
});

describe('a range that holds nothing', () => {
  it('is nothing to check when the start is not before the end, also when a seal has a window end that is not a time', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 4);
    await asOwner(database, `UPDATE audit_seals SET window_end = 'infinity' WHERE seq = 2`);
    const instant = endOfWindow(1);
    expect(await verify(database, { fromMicros: instant, toMicros: instant })).toEqual({ outcome: 'nothing-to-check', trailHoldsEvents: true });
    expect(await verify(database, { fromMicros: instant + 1n, toMicros: instant })).toEqual({ outcome: 'nothing-to-check', trailHoldsEvents: true });
  });

  it('selects a seal whose window end is not a time in every other range, and reports it as malformed', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 4);
    await asOwner(database, `UPDATE audit_seals SET window_end = 'infinity' WHERE seq = 3`);
    expect(describeFindings(await verify(database, { fromMicros: endOfWindow(0), toMicros: endOfWindow(2) }))).toEqual([['seal-malformed', 3n, null]]);
  });

  it('reads a range that starts before 1970, which holds the whole trail up to its end and must start at seal 1', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 4);
    const range = { fromMicros: -2_208_988_800_000_000n, toMicros: endOfWindow(3) };
    expect(await verify(database, range)).toMatchObject({ outcome: 'ok', sealsChecked: 4 });
    await asOwner(database, 'DELETE FROM audit_seals WHERE seq IN (1, 2, 3)');
    expect(describeFindings(await verify(database, range))).toEqual([['seal-missing', 1n, null]]);
  });
});

describe('events before the chain', () => {
  it('are reported, with their count, when the range includes seal 1', async () => {
    const { database } = await sealedTrail(postgres, [2, 3, 4], 5);
    await insertEvents(database, [{ at: seconds(0, 5) }, { at: seconds(1, 5) }]);
    expect(describeFindings(await verify(database))).toEqual([['events-before-chain', null, 2]]);
    expect(describeFindings(await verify(database, { toMicros: endOfWindow(3) }))).toEqual([['events-before-chain', null, 2]]);
  });

  it('are not asked for by a range that does not include seal 1', async () => {
    const { database } = await sealedTrail(postgres, [2, 3, 4], 5);
    await insertEvents(database, [{ at: seconds(0, 5) }]);
    expect(await verify(database, { fromMicros: endOfWindow(2) })).toMatchObject({ outcome: 'ok', sealsChecked: 4, firstSeq: 2n });
  });
});

describe('a range that holds no seal', () => {
  it('has nothing to check, before or after the chain, reads no event of a window and says the trail holds events', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 5);
    const seen: string[] = [];
    expect(await verify(database, { toMicros: 1_000_000n }, seen)).toEqual({ outcome: 'nothing-to-check', trailHoldsEvents: true });
    expect(await verify(database, { fromMicros: endOfWindow(40) }, seen)).toEqual({ outcome: 'nothing-to-check', trailHoldsEvents: true });
    expect(eventReads(seen)).toBe(0);
  });

  it('is empty when from and to are the same instant', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 5);
    expect(await verify(database, { fromMicros: endOfWindow(2), toMicros: endOfWindow(2) })).toMatchObject({ outcome: 'nothing-to-check' });
  });
});

describe('a range from the middle of the chain', () => {
  it('checks exactly the seals whose windows end after from and not after to, chained to the stored seal before', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 12);
    const seen: string[] = [];
    // seals 4 to 9 are windows 3 to 8: window 2 ends exactly at from (out), window 8 ends exactly at to (in)
    expect(await verify(database, { fromMicros: endOfWindow(2), toMicros: endOfWindow(8) }, seen)).toEqual({ outcome: 'ok', sealsChecked: 6, firstSeq: 4n, lastSeq: 9n, lastSealHash: expect.any(Buffer), eventsNotChecked: { seals: 0, months: [] }, signaturesChecked: false, anchorsChecked: false });
    expect(eventReads(seen)).toBe(6);
  });

  it('is chained to the stored hash of the seal before it, and does not verify the seals before the range', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 12);
    await asOwner(database, 'UPDATE audit_seals SET event_count = event_count + 1 WHERE seq = 2');
    expect(await verify(database, { fromMicros: endOfWindow(2), toMicros: endOfWindow(8) })).toMatchObject({ outcome: 'ok', sealsChecked: 6 });
    await asOwner(database, `UPDATE audit_seals SET seal_hash = '\\x${'ab'.repeat(32)}' WHERE seq = 3`);
    expect(describeFindings(await verify(database, { fromMicros: endOfWindow(2), toMicros: endOfWindow(8) }))).toEqual([['chain-broken', 4n, null]]);
  });
});

describe('the tail that is not sealed yet', () => {
  it('is not read and not reported', async () => {
    const { database } = await sealedTrail(postgres, EVENTS_IN, 5);
    const seen: string[] = [];
    expect(await verify(database, {}, seen)).toMatchObject({ outcome: 'ok', sealsChecked: 5 });
    expect(eventReads(seen)).toBe(5);
  });
});

describe('a long chain', () => {
  it('is read a page at a time, in order, each seal once', async () => {
    const { database } = await sealedTrail(postgres, [], 1200, {
      windowMicros: 1_000_000n,
      prepare: async (prepared) => {
        await insertEvents(prepared, [{ at: seconds(0, 1) }]);
      },
    });
    const seen: string[] = [];
    expect(await verify(database, { sealPageSize: 500 }, seen)).toEqual({ outcome: 'ok', sealsChecked: 1200, firstSeq: 1n, lastSeq: 1200n, lastSealHash: expect.any(Buffer), eventsNotChecked: { seals: 0, months: [] }, signaturesChecked: false, anchorsChecked: false });
    expect(seen.filter((text) => text.includes('FROM public.audit_seals') && text.includes('LIMIT $2'))).toHaveLength(3);
  }, 120_000);
});
