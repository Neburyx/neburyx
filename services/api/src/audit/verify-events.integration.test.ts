import { AuditVerifyError, verifyAuditRange, type AuditVerification, type VerifyPool } from '@neburyx/ee-audit';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { insertEvents, sealerPool, seconds } from '../testing/seal-fixtures.js';
import { asOwner, countsOf, sealedTrail, watchedPool } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

async function verify(database: TestDatabase, given?: VerifyPool): Promise<AuditVerification> {
  if (given !== undefined) return verifyAuditRange(given);
  const pool = sealerPool(database);
  try {
    return await verifyAuditRange(pool);
  } finally {
    await pool.end();
  }
}

function describeFindings(result: AuditVerification): readonly unknown[] {
  if (result.outcome !== 'findings') throw new Error(`expected findings, got ${result.outcome}`);
  return result.findings.map((finding) => [finding.code, finding.seq, countsOf(finding).stored, countsOf(finding).found]);
}

const ONE_EVENT_PER_WINDOW = [0, 1, 2, 3];

describe('the events of a sealed window, checked against its seal', () => {
  describe('an event that was altered', () => {
    it.each([
      ['its time', `at = at + interval '1 microsecond'`],
      ['its action', `action = 'graph.other'`],
      ['its result', `result = 'denied'`],
      ['its role set to null', 'actor_role = NULL'],
      ['its detail', `detail = '{"changed": true}'::jsonb`],
      ['its trace id', `trace_id = 'trace-other'`],
    ])('is events-changed in the seal of its window when %s was altered, and holds no event column', async (_name, assignment) => {
      const { database } = await sealedTrail(postgres, ONE_EVENT_PER_WINDOW, 6);
      await asOwner(database, `UPDATE audit_events SET ${assignment} WHERE at >= $1::timestamptz AND at < $2::timestamptz`, [seconds(2), seconds(3)]);
      const result = await verify(database);
      expect(describeFindings(result)).toEqual([['events-changed', 3n, 1, 1]]);
      expect(JSON.stringify(result, (_key, value: unknown) => (typeof value === 'bigint' ? value.toString() : value))).not.toMatch(/graph|trace|investigator/u);
    });
  });

  describe('an event that was deleted, inserted or moved', () => {
    it('is events-missing, with the stored and the found count, when an event was deleted', async () => {
      const { database } = await sealedTrail(postgres, ONE_EVENT_PER_WINDOW, 6);
      await asOwner(database, 'DELETE FROM audit_events WHERE at >= $1::timestamptz AND at < $2::timestamptz', [seconds(1), seconds(2)]);
      expect(describeFindings(await verify(database))).toEqual([['events-missing', 2n, 1, 0]]);
    });

    it('is events-added, with the two counts, when an event was inserted into a sealed window', async () => {
      const { database } = await sealedTrail(postgres, ONE_EVENT_PER_WINDOW, 6);
      await insertEvents(database, [{ at: seconds(1, 100) }]);
      expect(describeFindings(await verify(database))).toEqual([['events-added', 2n, 1, 2]]);
    });

    it('names the first of the two windows when an event was moved from one into the next', async () => {
      const { database } = await sealedTrail(postgres, ONE_EVENT_PER_WINDOW, 6);
      await asOwner(database, 'UPDATE audit_events SET at = $3::timestamptz WHERE at >= $1::timestamptz AND at < $2::timestamptz', [seconds(0), seconds(1), seconds(1, 50)]);
      expect(describeFindings(await verify(database))).toEqual([['events-missing', 1n, 1, 0]]);
    });

    it('is events-added when an event was inserted into a window that had none', async () => {
      const { database } = await sealedTrail(postgres, ONE_EVENT_PER_WINDOW, 6);
      await insertEvents(database, [{ at: seconds(5, 10) }]);
      expect(describeFindings(await verify(database))).toEqual([['events-added', 6n, 0, 1]]);
    });
  });

  describe('where there are findings in two windows', () => {
    it('stops at the first, and reads the events of no later window', async () => {
      const { database } = await sealedTrail(postgres, ONE_EVENT_PER_WINDOW, 6);
      await asOwner(database, `UPDATE audit_events SET action = 'x' WHERE at >= $1::timestamptz AND at < $2::timestamptz`, [seconds(1), seconds(2)]);
      await asOwner(database, `UPDATE audit_events SET action = 'y' WHERE at >= $1::timestamptz AND at < $2::timestamptz`, [seconds(3), seconds(4)]);
      const real = sealerPool(database);
      let pages = 0;
      const counting = watchedPool(real, {
        onStatement: (text) => {
          if (text.includes('ORDER BY at, id')) pages += 1;
        },
      });
      try {
        expect(describeFindings(await verifyAuditRange(counting))).toEqual([['events-changed', 2n, 1, 1]]);
      } finally {
        await real.end();
      }
      expect(pages).toBe(2);
    });
  });

  describe('a trail that is untouched', () => {
    it('is ok, with events of every kind, a database in another time zone and windows with none', async () => {
      const { database } = await sealedTrail(postgres, [0, 2], 5, {
        nonUtc: true,
        prepare: async (prepared) => {
          await asOwner(
            prepared,
            `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail)
             VALUES ('0192f000-0000-7000-8000-0000000a0001', $1::timestamptz, '0192f000-0000-7000-8000-00000000ffff', NULL, 'source.read', 'denied', 'alpha', '0192f000-0000-7000-8000-0000000000a1', 'entity', 'ref-1', 'trace-full', $2::jsonb),
                    ('0192f000-0000-7000-8000-0000000a0002', $1::timestamptz, '0192f000-0000-7000-8000-00000000ffff', 'viewer', 'audit.read', 'success', NULL, NULL, NULL, NULL, 'trace-nulls', NULL),
                    ('0192f000-0000-7000-8000-0000000a0003', $3::timestamptz, '0192f000-0000-7000-8000-00000000ffff', 'viewer', 'audit.read', 'success', NULL, NULL, NULL, NULL, 'trace-json-null', 'null'::jsonb)`,
            [seconds(1, 3, '654321'), JSON.stringify({ name: 'Zoë "quoted" \\ back slash', nested: { list: [1, 2.5, null], flag: true } }), seconds(3, 4, '000001')],
          );
        },
      });
      expect(await verify(database)).toMatchObject({ outcome: 'ok', sealsChecked: 5 });
    });

    it('verifies a window of more than one page of events', async () => {
      const { database } = await sealedTrail(postgres, [], 2, {
        prepare: async (prepared) => {
          await asOwner(
            prepared,
            `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, trace_id)
             SELECT ('0192f000-0000-7000-8002-' || lpad(n::text, 12, '0'))::uuid, $1::timestamptz + (n * interval '1 microsecond'), '0192f000-0000-7000-8000-00000000ffff', 'viewer', 'audit.read', 'success', 'trace-' || n
             FROM generate_series(1, 2100) AS n`,
            [seconds(0, 1)],
          );
        },
      });
      expect(await verify(database)).toMatchObject({ outcome: 'ok', sealsChecked: 2 });
    });
  });

  describe('when the database refuses a read of the events', () => {
    it('raises the named error with a fixed message and leaves no transaction open', async () => {
      const { database } = await sealedTrail(postgres, ONE_EVENT_PER_WINDOW, 3);
      await asOwner(database, 'ALTER TABLE audit_events RENAME COLUMN trace_id TO trace_moved');
      const pool = sealerPool(database, 1);
      try {
        const error = await verify(database, pool).catch((caught: unknown) => caught);
        expect(error).toBeInstanceOf(AuditVerifyError);
        expect(String((error as Error).message)).not.toMatch(/trace_id|column/u);
        expect(await rows(database.ownerUrl, `SELECT 1 FROM pg_stat_activity WHERE usename = $1 AND state LIKE 'idle in transaction%'`, [database.appRole])).toEqual([]);
        expect(pool.idleCount).toBe(pool.totalCount);
      } finally {
        await pool.end();
      }
    });
  });
});
