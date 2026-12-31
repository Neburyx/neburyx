import { randomUUID } from 'node:crypto';
import type { AuditSink, AuditTransaction } from '@neburyx/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { deleteInvestigation } from '../db/investigations-repository.js';
import { uuidv7 } from '../identity/uuid.js';
import { runCli } from '../testing/cli.js';
import { rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { createAuditStore, type AuditStore } from './store-sink.js';

const FIRST_STATEMENT = 'SET LOCAL synchronous_commit = on';
const STALL_SECONDS = 1.5;
const OWNER = '00000000-0000-4000-9000-000000000001';

let postgres: TestPostgres;
let database: TestDatabase;

beforeAll(async () => {
  postgres = await startPostgres();
  database = await postgres.newDatabase();
  expect((await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done).code).toBe(0);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'local', 'local', 'Local user')`, [OWNER]);
  await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('sample', 'Sample', 'neo4j', 'bolt://localhost:7687', 'neo4j', 'env:UNUSED', 'x', 'x')`);
});

afterAll(async () => {
  await postgres.stop();
});

interface Case {
  readonly writer: 'sink' | 'ordinary';
  readonly writerDeadlineMs: number;
  readonly connectionQueryTimeoutMs: number;
  readonly cancelAfterMs?: number;
  readonly stalled: 'first statement' | 'insert' | 'nothing';
}

/** Deletes an investigation with its event in the same transaction, on a database that takes its time over one of the writer's statements, and waits until anything the writer queued behind it has run. */
async function deleting({ writer, writerDeadlineMs, connectionQueryTimeoutMs, cancelAfterMs, stalled }: Case) {
  const id = randomUUID();
  const traceId = randomUUID();
  await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ($1, 'sample', 'x', $2, 'Saved work')`, [id, OWNER]);
  const audit: AuditStore = createAuditStore({ databaseUrl: database.appUrl, poolSize: 1, connectionTimeoutMs: 5000, statementTimeoutMs: 10_000, queryTimeoutMs: writerDeadlineMs, newId: uuidv7, onConnectionError: () => undefined });
  const pool = new pg.Pool({ connectionString: database.appUrl, max: 1, query_timeout: connectionQueryTimeoutMs });
  const chosen: AuditSink = audit[writer];
  const cancel = new AbortController();
  let first: Promise<unknown> = Promise.resolve();
  const slowed = (transaction: AuditTransaction): AuditTransaction => ({
    query: (text, values) => {
      if (stalled === 'insert' && text !== FIRST_STATEMENT) {
        // queued ahead of the INSERT, so that the INSERT is sent in time and answered late
        first = transaction.query(`SELECT pg_sleep(${STALL_SECONDS})`);
        return transaction.query(text, values);
      }
      if (stalled !== 'first statement' || text !== FIRST_STATEMENT) return transaction.query(text, values);
      if (cancelAfterMs !== undefined) setTimeout(() => cancel.abort(), cancelAfterMs);
      first = transaction.query(`${text}; SELECT pg_sleep(${STALL_SECONDS})`, values);
      return first;
    },
  });
  try {
    let failed = false;
    await deleteInvestigation(pool, {
      investigationId: id,
      ownerId: OWNER,
      expectedVersion: 1,
      retentionDays: async () => 30,
      beforeCommit: (_row, transaction) => chosen.record({ actorId: 'system', actorRole: 'system', action: 'investigation.delete', result: 'success', traceId }, { transaction: slowed(transaction), signal: cancel.signal }),
    }).catch(() => {
      failed = true;
    });
    await first.catch(() => undefined);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await pool.query('SELECT 1');
    const [investigation] = await rows(database.ownerUrl, 'SELECT deleted_at FROM investigations WHERE id = $1', [id]);
    const events = await rows(database.ownerUrl, 'SELECT 1 FROM audit_events WHERE trace_id = $1', [traceId]);
    return { failed, deleted: investigation?.['deleted_at'] !== null, events: events.length, counters: audit.counters() };
  } finally {
    await pool.end();
    await audit.close();
  }
}

describe.each(['sink', 'ordinary'] as const)('an event of the %s writer in a change that the writer gives up on', (writer) => {
  it.each([
    ['its deadline passes before the connection gives up', { writerDeadlineMs: 500, connectionQueryTimeoutMs: 10_000 }],
    ['the request is cancelled', { writerDeadlineMs: 10_000, connectionQueryTimeoutMs: 10_000, cancelAfterMs: 100 }],
    ['the connection gives up with it', { writerDeadlineMs: 1000, connectionQueryTimeoutMs: 1000 }],
    ['the connection gives up after its deadline', { writerDeadlineMs: 500, connectionQueryTimeoutMs: 1000 }],
  ])('is not written when %s, and the change is rolled back', async (_name, limits) => {
    const { failed, deleted, events, counters } = await deleting({ writer, stalled: 'first statement', ...limits });

    expect({ failed, deleted, events }).toEqual({ failed: true, deleted: false, events: 0 });
    expect({ written: counters.written, lateAcknowledged: counters.lateAcknowledged, unknownCommit: counters.unknownCommit }).toEqual({ written: 0, lateAcknowledged: 0, unknownCommit: 0 });
  });

  it('is rolled back with the change when it was already sent', async () => {
    const { failed, deleted, events } = await deleting({ writer, stalled: 'insert', writerDeadlineMs: 500, connectionQueryTimeoutMs: 10_000 });

    expect({ failed, deleted, events }).toEqual({ failed: true, deleted: false, events: 0 });
  });

  it('is written with the change when nothing stalls', async () => {
    const { failed, deleted, events } = await deleting({ writer, stalled: 'nothing', writerDeadlineMs: 10_000, connectionQueryTimeoutMs: 10_000 });

    expect({ failed, deleted, events }).toEqual({ failed: false, deleted: true, events: 1 });
  });
});
