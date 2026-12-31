import { randomUUID } from 'node:crypto';
import type { AuditTransaction } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runCli } from '../testing/cli.js';
import { rows, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { deleteInvestigation } from './investigations-repository.js';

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

async function investigation(): Promise<string> {
  const id = randomUUID();
  await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ($1, 'sample', 'x', $2, 'Saved work')`, [id, OWNER]);
  return id;
}

/** A statement that fails and is not passed on leaves the transaction aborted: PostgreSQL then answers COMMIT with ROLLBACK and no error. */
const abort = async (_row: unknown, transaction: AuditTransaction): Promise<void> => void (await transaction.query('SELECT 1 / 0').catch(() => undefined));

describe('a change whose COMMIT answers ROLLBACK', () => {
  it('reports a delete that did not happen as a failure', async () => {
    const id = await investigation();
    const pool = testPool(database.appUrl);
    try {
      await expect(deleteInvestigation(pool, { investigationId: id, ownerId: OWNER, expectedVersion: 1, retentionDays: async () => 30, beforeCommit: abort })).rejects.toThrow('the transaction was not committed');
    } finally {
      await pool.end();
    }
    expect(await rows(database.ownerUrl, 'SELECT deleted_at FROM investigations WHERE id = $1', [id])).toEqual([{ deleted_at: null }]);
  });

});
