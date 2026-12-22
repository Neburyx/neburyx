import { verifyAuditRange, type AuditVerification } from '@neburyx/ee-audit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { sealerPool, seconds } from '../testing/seal-fixtures.js';
import { asOwner, forgeSeal, sealedTrail } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

async function verify(database: TestDatabase): Promise<AuditVerification> {
  const pool = sealerPool(database);
  try {
    return await verifyAuditRange(pool);
  } finally {
    await pool.end();
  }
}

function findingsOf(result: AuditVerification): readonly (readonly [string, bigint | null])[] {
  if (result.outcome !== 'findings') throw new Error(`expected findings, got ${result.outcome}`);
  return result.findings.map((finding) => [finding.code, finding.seq] as const);
}

describe('a seal that cannot be genuine', () => {
  it.each([
    ['an events hash of 3 bytes', `events_hash = '\\x010203'`],
    ['a previous hash of 33 bytes', `prev_seal_hash = '\\x${'01'.repeat(33)}'`],
    ['a seal hash of no bytes', `seal_hash = '\\x'`],
    ['a signature of 10 bytes', `signature = '\\x${'02'.repeat(10)}'`],
    ['a window that ends where it starts', 'window_end = window_start'],
    ['a window that starts before 1970', `window_start = '1969-12-31T23:55:00Z', window_end = '1970-01-01T00:00:00Z'`],
    ['a window start of minus infinity', `window_start = '-infinity'`],
    ['a window end of infinity', `window_end = 'infinity'`],
    ['a sealing time of infinity', `sealed_at = 'infinity'`],
    ['a window start in the year 200000', `window_start = make_timestamptz(200000, 1, 1, 0, 0, 0, 'UTC')`],
    ['a window end in the year 200000', `window_end = make_timestamptz(200000, 1, 1, 0, 0, 0, 'UTC')`],
    ['a sealing time in the year 200000', `sealed_at = make_timestamptz(200000, 1, 1, 0, 0, 0, 'UTC')`],
    ['a window in the year 10000', `window_start = make_timestamptz(9999, 12, 31, 23, 55, 0, 'UTC'), window_end = make_timestamptz(10000, 1, 1, 0, 0, 0, 'UTC')`],
  ])('is seal-malformed for %s, and is a finding, not a database error', async (_name, assignment) => {
    const { database } = await sealedTrail(postgres, [0, 2], 5);
    await asOwner(database, `UPDATE audit_seals SET ${assignment} WHERE seq = 3`);
    expect(findingsOf(await verify(database))).toEqual([['seal-malformed', 3n]]);
  });

  it('is seal-malformed for a count below zero, which the table allows', async () => {
    const { database } = await sealedTrail(postgres, [0], 3);
    await asOwner(database, 'UPDATE audit_seals SET event_count = -1 WHERE seq = 2');
    expect(findingsOf(await verify(database))).toEqual([['seal-malformed', 2n]]);
  });

  it('is seal-malformed, and the first finding, when the first seal has a window that is not a time, in a range from the start and in a bounded one', async () => {
    const { database } = await sealedTrail(postgres, [0, 1], 4);
    await asOwner(database, `UPDATE audit_seals SET window_start = '-infinity', window_end = 'infinity' WHERE seq = 1`);
    expect(findingsOf(await verify(database))).toEqual([['seal-malformed', 1n]]);
    const pool = sealerPool(database);
    try {
      expect(findingsOf(await verifyAuditRange(pool, { fromMicros: 1_772_323_200_000_000n, toMicros: 1_772_324_100_000_000n }))).toEqual([['seal-malformed', 1n]]);
    } finally {
      await pool.end();
    }
  });

  it.each([
    ['0', 0],
    ['-4', -4],
  ])('is seal-malformed for a seq of %s, which the table allows', async (_name, seq) => {
    const { database } = await sealedTrail(postgres, [0], 3);
    await asOwner(database, 'UPDATE audit_seals SET seq = $1 WHERE seq = 1', [seq]);
    expect(findingsOf(await verify(database))).toEqual([['seal-malformed', BigInt(seq)]]);
  });

  describe('a seq that was altered', () => {
    it('on the last seal is a seal missing at its place and a seal that is not its own hash', async () => {
      const { database } = await sealedTrail(postgres, [0], 4);
      await asOwner(database, 'UPDATE audit_seals SET seq = 40 WHERE seq = 4');
      expect(findingsOf(await verify(database))).toEqual([
        ['seal-missing', 4n],
        ['seal-changed', 40n],
      ]);
    });

    it('in the middle makes the seal after it the first with a finding, as a seal missing at its place', async () => {
      const { database } = await sealedTrail(postgres, [0], 5);
      await asOwner(database, 'UPDATE audit_seals SET seq = 30 WHERE seq = 3');
      expect(findingsOf(await verify(database))).toEqual([['seal-missing', 3n]]);
    });
  });

  it('still reads the events of a window that ended when the seal says it was sealed before the window ended', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4);
    await asOwner(database, 'UPDATE audit_seals SET sealed_at = window_start WHERE seq = 2');
    await asOwner(database, `UPDATE audit_events SET action = 'graph.other' WHERE at >= $1::timestamptz AND at < $2::timestamptz`, [seconds(1), seconds(2)]);
    expect(findingsOf(await verify(database))).toEqual([
      ['seal-premature', 2n],
      ['events-changed', 2n],
    ]);
  });

  describe('forged by the application login, which may insert a seal', () => {
    it('is seal-premature when its window ends an hour from now, though every hash is right', async () => {
      const { database } = await sealedTrail(postgres, [0], 3);
      await forgeSeal(database, { endsInHours: 1, sealedAtSql: `now() + interval '2 hours'` });
      expect(findingsOf(await verify(database))).toEqual([['seal-premature', 4n]]);
    });

    it('is seal-premature when it says it was sealed before its window ended', async () => {
      const { database } = await sealedTrail(postgres, [0], 3);
      await forgeSeal(database, { endsInHours: 0, sealedAtSql: `'2026-01-01T00:00:00Z'` });
      expect(findingsOf(await verify(database))).toEqual([['seal-premature', 4n]]);
    });

    it('passes the checks of the table when it is a past, empty window with every hash right: only a signature or an anchor tells it from a genuine seal', async () => {
      const { database } = await sealedTrail(postgres, [0], 3);
      await forgeSeal(database, { endsInHours: 0, sealedAtSql: 'now()' });
      expect(await verify(database)).toMatchObject({ outcome: 'ok', sealsChecked: 4 });
    });
  });
});
