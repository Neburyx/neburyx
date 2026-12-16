import { IDLE_IN_TRANSACTION_TIMEOUT_MS } from '@neburyx/contracts';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAuditStore, type StorePool } from '../audit/store-sink.js';
import { removeFixtureFolders, testPool } from '../testing/database.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { createPool } from './pool.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

describe('the idle-in-transaction timeout of the application pools', () => {
  it('is set on a connection of a pool made by createPool, which the main store, the job runner and the host commands use', async () => {
    const database = await postgres.newDatabase();
    const pool = createPool(database.ownerUrl, () => undefined);
    try {
      expect((await pool.query('SHOW idle_in_transaction_session_timeout')).rows[0]).toEqual({ idle_in_transaction_session_timeout: '1min' });
    } finally {
      await pool.end();
    }
  });

  it('is set on a connection of the audit store\'s own pool', async () => {
    const database = await postgres.newDatabase();
    let created: StorePool | undefined;
    const store = createAuditStore(
      { databaseUrl: database.ownerUrl, poolSize: 1, statementTimeoutMs: 5000, queryTimeoutMs: 5000, connectionTimeoutMs: 5000, onConnectionError: () => undefined, newId: () => '0192f000-0000-7000-8000-000000000001' },
      {
        createPool: (config) => {
          expect(config.idle_in_transaction_session_timeout).toBe(IDLE_IN_TRANSACTION_TIMEOUT_MS);
          created = new pg.Pool(config) as unknown as StorePool;
          return created;
        },
      },
    );
    await store.close();
    expect(created).toBeDefined();
    expect(IDLE_IN_TRANSACTION_TIMEOUT_MS).toBe(60_000);
  });

  it('ends a session left idle inside a transaction, and the next connection of the pool works', async () => {
    const database = await postgres.newDatabase();
    const pool = createPool(database.ownerUrl, () => undefined, { max: 2, idleInTransactionTimeoutMs: 300 });
    const watcher = testPool(database.ownerUrl);
    try {
      const abandoned = await pool.connect();
      abandoned.on('error', () => undefined);
      await abandoned.query('BEGIN');
      const pid = Number((await abandoned.query('SELECT pg_backend_pid() AS pid')).rows[0]?.pid);
      let alive = true;
      for (let attempt = 0; attempt < 100 && alive; attempt += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        alive = ((await watcher.query('SELECT 1 FROM pg_stat_activity WHERE pid = $1', [pid])).rowCount ?? 0) > 0;
      }
      expect(alive).toBe(false);
      abandoned.release(true);
      expect((await pool.query('SELECT 1 AS one')).rows[0]).toEqual({ one: 1 });
    } finally {
      await pool.end();
      await watcher.end();
    }
  });
});
