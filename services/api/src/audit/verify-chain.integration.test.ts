import { AuditVerifyError, verifyAuditRange, type AuditVerification } from '@neburyx/ee-audit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { insertEvents, sealerDatabase, sealerPool, seconds } from '../testing/seal-fixtures.js';
import { asOwner, sealedTrail, watchedPool } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

async function verify(database: TestDatabase, options: Parameters<typeof verifyAuditRange>[1] = {}): Promise<AuditVerification> {
  const pool = sealerPool(database);
  try {
    return await verifyAuditRange(pool, options);
  } finally {
    await pool.end();
  }
}

function findingsOf(result: AuditVerification): readonly (readonly [string, bigint | null])[] {
  if (result.outcome !== 'findings') throw new Error(`expected findings, got ${result.outcome}`);
  return result.findings.map((finding) => [finding.code, finding.seq] as const);
}

describe('the chain of the stored seals, read from the table', () => {
  describe('a table that was altered', () => {
    it('reports a seal whose event count was changed, with the events it no longer matches and the seals before it counted', async () => {
      const { database } = await sealedTrail(postgres, [0, 2, 3], 6);
      await asOwner(database, 'UPDATE audit_seals SET event_count = event_count + 1 WHERE seq = 4');
      const result = await verify(database);
      expect(findingsOf(result)).toEqual([
        ['seal-changed', 4n],
        ['events-missing', 4n],
      ]);
      expect(result).toMatchObject({ sealsCheckedBefore: 3 });
    });

    it.each([
      ['window_start by one microsecond', `window_start = window_start + interval '1 microsecond'`, ['window-gap', 'seal-changed']],
      ['window_end by one microsecond', `window_end = window_end + interval '1 microsecond'`, ['seal-changed']],
      ['events_hash', `events_hash = '\\x${'ab'.repeat(32)}'`, ['seal-changed', 'events-changed']],
      ['prev_seal_hash', `prev_seal_hash = '\\x${'cd'.repeat(32)}'`, ['chain-broken', 'seal-changed']],
      ['seal_hash itself', `seal_hash = '\\x${'ef'.repeat(32)}'`, ['seal-changed']],
    ])('reports a seal whose %s was changed', async (_name, assignment, codes) => {
      const { database } = await sealedTrail(postgres, [0, 2], 5);
      await asOwner(database, `UPDATE audit_seals SET ${assignment} WHERE seq = 3`);
      const found = findingsOf(await verify(database));
      expect(found.map(([code]) => code)).toEqual(codes);
      expect(new Set(found.map(([, seq]) => seq))).toEqual(new Set([3n]));
    });

    it('reports a seal removed from the middle with the first seq that is gone, and one removed from the start', async () => {
      const { database } = await sealedTrail(postgres, [0, 2], 5);
      await asOwner(database, 'DELETE FROM audit_seals WHERE seq = 3');
      expect(findingsOf(await verify(database))).toEqual([['seal-missing', 3n]]);
      const second = await sealedTrail(postgres, [0, 2], 5);
      await asOwner(second.database, 'DELETE FROM audit_seals WHERE seq = 1');
      expect(findingsOf(await verify(second.database))).toEqual([['seal-missing', 1n]]);
    });

    it('requires the first seal to chain to 32 zero bytes', async () => {
      const { database } = await sealedTrail(postgres, [0], 3);
      await asOwner(database, `UPDATE audit_seals SET prev_seal_hash = '\\x${'01'.repeat(32)}' WHERE seq = 1`);
      expect(findingsOf(await verify(database)).map(([code]) => code)).toEqual(['chain-broken', 'seal-changed']);
    });

    it('stops at the first seal that has a finding and names no hash', async () => {
      const { database } = await sealedTrail(postgres, [0, 2], 6);
      await asOwner(database, 'UPDATE audit_seals SET event_count = event_count + 1 WHERE seq IN (2, 5)');
      const result = await verify(database);
      expect(findingsOf(result)).toEqual([
        ['seal-changed', 2n],
        ['events-missing', 2n],
      ]);
      expect(JSON.stringify(result, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value))).not.toMatch(/[0-9a-f]{64}/u);
    });
  });

  describe('a table that is untouched', () => {
    it('is ok, with the seals counted, read in pages of the size asked for', async () => {
      const { database, sealed } = await sealedTrail(postgres, [0, 1, 4, 7], 9);
      expect(sealed).toBe(9);
      expect(await verify(database)).toEqual({ outcome: 'ok', sealsChecked: 9, firstSeq: 1n, lastSeq: 9n, lastSealHash: expect.any(Buffer), eventsNotChecked: { seals: 0, months: [] }, signaturesChecked: false, anchorsChecked: false });
      expect(await verify(database, { sealPageSize: 2 })).toEqual({ outcome: 'ok', sealsChecked: 9, firstSeq: 1n, lastSeq: 9n, lastSealHash: expect.any(Buffer), eventsNotChecked: { seals: 0, months: [] }, signaturesChecked: false, anchorsChecked: false });
      expect(await verify(database, { sealPageSize: 9 })).toMatchObject({ sealsChecked: 9 });
    });

    it('has nothing to check when there is no seal, and says whether the trail holds events', async () => {
      const empty = await sealerDatabase(postgres);
      expect(await verify(empty)).toEqual({ outcome: 'nothing-to-check', trailHoldsEvents: false });
      await insertEvents(empty, [{ at: seconds(0, 3) }]);
      expect(await verify(empty)).toEqual({ outcome: 'nothing-to-check', trailHoldsEvents: true });
    });
  });

  describe('how the table is read', () => {
    it('reads in one repeatable-read, read-only transaction whose first statement locks the events table, and ends it', async () => {
      const { database } = await sealedTrail(postgres, [0], 3);
      const seen: string[] = [];
      const real = sealerPool(database);
      const recording = watchedPool(real, { onStatement: (text) => void seen.push(text.trim().split(/\s+/u).slice(0, 8).join(' ')) });
      try {
        await verifyAuditRange(recording);
      } finally {
        await real.end();
      }
      expect(seen.slice(0, 2)).toEqual(['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY', 'LOCK TABLE public.audit_events IN ACCESS SHARE MODE']);
      expect(seen.at(-1)).toBe('ROLLBACK');
    });

    it('cannot change a row: a write in its transaction is refused', async () => {
      const { database } = await sealedTrail(postgres, [0], 3);
      const client = new pg.Client({ connectionString: database.appUrl });
      await client.connect();
      try {
        await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
        await expect(client.query(`INSERT INTO audit_seals (seq, window_start, window_end, event_count, events_hash, prev_seal_hash, seal_hash, sealed_at) VALUES (99, now(), now(), 0, '\\x00', '\\x00', '\\x00', now())`)).rejects.toMatchObject({ code: '25006' });
      } finally {
        await client.end();
      }
    });

    it('raises a named error with a fixed message when the database refuses a statement, leaving no transaction open', async () => {
      const { database } = await sealedTrail(postgres, [0], 3);
      await asOwner(database, 'ALTER TABLE audit_seals RENAME TO audit_seals_moved');
      const pool = sealerPool(database, 1);
      try {
        const error = await verifyAuditRange(pool).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AuditVerifyError);
        expect(error).toMatchObject({ code: 'VERIFY_FAILED', message: 'the audit trail could not be read for the check' });
        expect(String((error as Error).message)).not.toMatch(/audit_seals|relation|postgres/iu);
        expect(await rows(database.ownerUrl, `SELECT 1 FROM pg_stat_activity WHERE usename = $1 AND state LIKE 'idle in transaction%'`, [database.appRole])).toEqual([]);
        expect(pool.idleCount).toBe(pool.totalCount);
      } finally {
        await pool.end();
      }
    });

    it('raises the same error when the database cannot be reached', async () => {
      const pool = new pg.Pool({ connectionString: 'postgres://nobody:secret-word@127.0.0.1:1/none', max: 1, connectionTimeoutMillis: 500, idle_in_transaction_session_timeout: 1000 });
      try {
        const error = await verifyAuditRange(pool).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AuditVerifyError);
        expect(String((error as Error).message)).not.toMatch(/secret-word|127\.0\.0\.1/u);
      } finally {
        await pool.end();
      }
    });
  });
});
