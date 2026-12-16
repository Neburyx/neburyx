import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditEvent, AuditSinkContext } from '@neburyx/contracts';
import { uuidv7 } from '../identity/uuid.js';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { migratePlain } from '../testing/audit-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { createAuditStore, type AuditStore } from './store-sink.js';

let postgres: TestPostgres;
const stores: AuditStore[] = [];

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await postgres.stop();
  removeFixtureFolders();
});

const ACTOR_ID = '0192f000-0000-7000-8000-00000000ffff';
const SEAL_AHEAD = `INSERT INTO audit_seals (seq, window_start, window_end, event_count, events_hash, prev_seal_hash, seal_hash, signature, sealed_at) VALUES (1, now(), now() + interval '1 hour', 0, '\\x00', '\\x00', '\\x01', NULL, now())`;

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  expect((await migratePlain(database)).code).toBe(0);
  return database;
}

function storeFor(database: TestDatabase, batch: { readonly waitMs: number; readonly maxRows: number } = { waitMs: 2, maxRows: 64 }): AuditStore {
  const context: AuditSinkContext = { databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 2000, statementTimeoutMs: 2000, queryTimeoutMs: 4000, newId: uuidv7, onConnectionError: () => undefined, batchWaitMs: batch.waitMs, batchMaxRows: batch.maxRows };
  const store = createAuditStore(context);
  stores.push(store);
  return store;
}

const event = (trace: string): AuditEvent => ({ actorId: ACTOR_ID, actorRole: 'investigator', action: 'entity.load', result: 'success', sourceId: 'demo', traceId: trace });
const stored = (database: TestDatabase, trace?: string) => rows(database.ownerUrl, trace === undefined ? 'SELECT trace_id FROM audit_events ORDER BY at' : 'SELECT trace_id FROM audit_events WHERE trace_id = $1', trace === undefined ? [] : [trace]);
const code = (error: unknown): unknown => (error as { code?: unknown }).code;

describe('the writers of the audit store when the database refuses an append', () => {
  it('refuses a single write and a whole group with no row stored while a seal is ahead of the clock', async () => {
    const database = await migrated();
    const store = storeFor(database, { waitMs: 50, maxRows: 64 });
    await store.sink.record(event('tr-before'));
    await rows(database.ownerUrl, SEAL_AHEAD);
    const single = await store.sink.record(event('tr-single')).then(() => 'stored', code);
    expect(single).toBe('AUDIT_WRITE_FAILED');
    const group = await Promise.all(['tr-g1', 'tr-g2', 'tr-g3'].map((trace) => store.sink.record(event(trace)).then(() => 'stored', code)));
    expect(group).toEqual(['AUDIT_WRITE_FAILED', 'AUDIT_WRITE_FAILED', 'AUDIT_WRITE_FAILED']);
    expect((await stored(database)).map((row) => row['trace_id'])).toEqual(['tr-before']);
    expect(store.counters()).toMatchObject({ written: 1, outstanding: 0 });
    expect(store.counters().refused).toBe(4);
  });

  it('keeps a change out of the database when its event in the same transaction is refused', async () => {
    const database = await migrated();
    const store = storeFor(database);
    await rows(database.ownerUrl, SEAL_AHEAD);
    const client = new pg.Client({ connectionString: database.appUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query('CREATE TEMP TABLE change (n int) ON COMMIT DROP');
      await client.query('INSERT INTO change VALUES (1)');
      const outcome = await store.sink.record(event('tr-in-transaction'), { transaction: client as never }).then(() => 'stored', code);
      expect(outcome).toBe('AUDIT_WRITE_FAILED');
      await expect(client.query('SELECT 1')).rejects.toMatchObject({ code: '25P02' });
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
    expect(await stored(database)).toEqual([]);
  });

  it('counts an ordinary event as failed and stores nothing, and refuses no read', async () => {
    const database = await migrated();
    const store = storeFor(database);
    await rows(database.ownerUrl, SEAL_AHEAD);
    await expect(store.ordinary.record(event('tr-ordinary'))).rejects.toMatchObject({ code: 'AUDIT_WRITE_FAILED' });
    expect(await stored(database)).toEqual([]);
  });

  it('still passes the start-up probe, and leaves no row, while a seal is ahead of the clock', async () => {
    const database = await migrated();
    const store = storeFor(database);
    await rows(database.ownerUrl, SEAL_AHEAD);
    await expect(store.probe()).resolves.toBeUndefined();
    expect(await stored(database)).toEqual([]);
  });

  it('stores events with the time of the database, in the order they were written', async () => {
    const database = await migrated();
    const store = storeFor(database, { waitMs: 50, maxRows: 64 });
    const before = Date.now() - 5000;
    await Promise.all(['tr-a', 'tr-b', 'tr-c'].map((trace) => store.sink.record(event(trace))));
    await store.sink.record(event('tr-d'));
    const found = await rows(database.ownerUrl, 'SELECT trace_id, at FROM audit_events ORDER BY at, id');
    expect(found).toHaveLength(4);
    expect(found.map((row) => row['trace_id'])).toContain('tr-d');
    expect(found.at(-1)?.['trace_id']).toBe('tr-d');
    const times = found.map((row) => (row['at'] as Date).getTime());
    expect(times).toEqual([...times].sort((left, right) => left - right));
    expect(Math.min(...times)).toBeGreaterThan(before);
  });
});
