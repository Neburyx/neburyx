import { AuditVerifyError, verifyAuditRange, type AuditVerification } from '@neburyx/ee-audit';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { sealerPool, seconds } from '../testing/seal-fixtures.js';
import { asOwner, sealedTrail, watchedPool } from '../testing/verify-fixtures.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

const nameOf = (database: TestDatabase): string => new URL(database.ownerUrl).pathname.slice(1);

async function asAdmin(database: TestDatabase, sql: string): Promise<void> {
  const client = new pg.Client({ connectionString: database.adminUrl });
  await client.connect();
  try {
    await client.query(sql);
  } finally {
    await client.end();
  }
}

interface Probe {
  readonly pool: Pick<pg.Pool, 'connect'>;
  readonly released: (boolean | undefined)[];
  readonly end: () => Promise<void>;
}

/** The application's pool, with what each checkout does to the connection recorded and a hook that runs after a statement. */
function probe(database: TestDatabase, after: (text: string, client: pg.PoolClient) => Promise<void> = () => Promise.resolve(), poolOptions: pg.PoolConfig = {}): Probe {
  const real = new pg.Pool({ connectionString: database.appUrl, max: 2, ...poolOptions });
  real.on('error', () => undefined);
  const released: (boolean | undefined)[] = [];
  const pool = watchedPool(real, { afterStatement: after, onRelease: (discard) => void released.push(discard) });
  return { pool, released, end: () => real.end() };
}

function describeFindings(result: AuditVerification): readonly unknown[] {
  if (result.outcome !== 'findings') throw new Error(`expected findings, got ${result.outcome}`);
  return result.findings.map((finding) => [finding.code, finding.seq]);
}

describe('a database that is not set to UTC and ISO dates', () => {
  it('is read as UTC and ISO: the events, the windows and the partitions of the check come out the same', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2], 4, { nonUtc: true });
    await asAdmin(database, `ALTER DATABASE "${nameOf(database)}" SET datestyle TO 'SQL, DMY'`);
    const run = probe(database);
    try {
      expect(await verifyAuditRange(run.pool)).toMatchObject({ outcome: 'ok', sealsChecked: 4, eventsNotChecked: { seals: 0, months: [] } });
      await asOwner(database, `UPDATE audit_events SET action = 'graph.other' WHERE at >= $1::timestamptz AND at < $2::timestamptz`, [seconds(1), seconds(2)]);
      expect(describeFindings(await verifyAuditRange(run.pool))).toEqual([['events-changed', 2n]]);
    } finally {
      await run.end();
    }
  });
});

describe('a partition whose bounds the check cannot read', () => {
  it('is a fixed error, not a month that is skipped: a default partition could hold the events of any window', async () => {
    const { database } = await sealedTrail(postgres, [0, 1], 3);
    await asOwner(database, 'CREATE TABLE public.audit_events_stray PARTITION OF public.audit_events DEFAULT');
    const run = probe(database);
    try {
      const error = await verifyAuditRange(run.pool).catch((caught: unknown) => caught);
      expect(error).toBeInstanceOf(AuditVerifyError);
      expect(error).toMatchObject({ code: 'VERIFY_FAILED' });
    } finally {
      await run.end();
    }
  });
});

describe('a connection that fails in the run', () => {
  it.each(['BEGIN', 'LOCK TABLE'])('is dropped, and the run is a fixed error, when its backend ended after %s', async (statement) => {
    const { database } = await sealedTrail(postgres, [0, 1], 3);
    const killer = new pg.Client({ connectionString: database.adminUrl });
    await killer.connect();
    let killed = false;
    const run = probe(database, async (text, client) => {
      if (!killed && text.startsWith(statement)) {
        killed = true;
        const own = await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid');
        await killer.query('SELECT pg_terminate_backend($1)', [own.rows[0]?.pid]);
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    });
    try {
      await expect(verifyAuditRange(run.pool)).rejects.toMatchObject({ code: 'VERIFY_FAILED' });
      expect(run.released).toEqual([true]);
      expect(await verifyAuditRange(run.pool)).toMatchObject({ outcome: 'ok' });
    } finally {
      await run.end();
      await killer.end();
    }
  });

  it('is rolled back and given back when a statement ran too long, and the table that held it up is free after', async () => {
    const { database } = await sealedTrail(postgres, [0, 1], 3);
    const holder = new pg.Client({ connectionString: database.ownerUrl });
    await holder.connect();
    await holder.query('BEGIN');
    await holder.query('LOCK TABLE public.audit_seals IN ACCESS EXCLUSIVE MODE');
    const run = probe(database, undefined, { statement_timeout: 300 });
    try {
      await expect(verifyAuditRange(run.pool)).rejects.toMatchObject({ code: 'VERIFY_FAILED' });
      expect(run.released).toEqual([false]);
    } finally {
      await holder.query('ROLLBACK');
      await holder.end();
    }
    try {
      expect(await verifyAuditRange(run.pool)).toMatchObject({ outcome: 'ok', sealsChecked: 3 });
    } finally {
      await run.end();
    }
  });
});

describe('a snapshot, read a page at a time', () => {
  it('does not see a seal or an event that changed after the run began, between two pages of seals', async () => {
    const { database } = await sealedTrail(postgres, [0, 1, 2, 3, 4], 6);
    const writer = new pg.Client({ connectionString: database.ownerUrl });
    await writer.connect();
    let changed = false;
    const run = probe(database, async (text) => {
      if (!changed && text.includes('FROM public.audit_seals AS s') && text.includes('ORDER BY s.seq')) {
        changed = true;
        await writer.query('UPDATE audit_seals SET event_count = 9 WHERE seq = 5');
        await writer.query(`UPDATE audit_events SET action = 'graph.other' WHERE at >= $1::timestamptz AND at < $2::timestamptz`, [seconds(3), seconds(4)]);
        await writer.query('DELETE FROM audit_seals WHERE seq = 6');
      }
    });
    try {
      const pool = run.pool;
      expect(await verifyAuditRange(pool, { sealPageSize: 2 })).toMatchObject({ outcome: 'ok', sealsChecked: 6 });
      expect(changed).toBe(true);
      expect(describeFindings(await verifyAuditRange(pool, { sealPageSize: 2 }))).toEqual([['events-changed', 4n]]);
    } finally {
      await run.end();
      await writer.end();
    }
  });
});

describe('the pool of the sealer tests', () => {
  it('is the application login, which the check needs nothing more than', async () => {
    const { database } = await sealedTrail(postgres, [0], 2);
    const pool = sealerPool(database);
    try {
      expect(await verifyAuditRange(pool)).toMatchObject({ outcome: 'ok', sealsChecked: 2 });
    } finally {
      await pool.end();
    }
  });
});
