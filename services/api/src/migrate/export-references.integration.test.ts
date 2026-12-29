import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { foldersUpTo, migratePlain } from '../testing/audit-fixtures.js';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const BEFORE = '0046';
const WITH_REFERENCES = '0047';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

/** Export rows of each kind and status, as the release before the column wrote them. */
async function seedExports(database: TestDatabase): Promise<void> {
  const url = database.ownerUrl;
  const user = randomUUID();
  const investigation = randomUUID();
  await rows(url, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, synthetic, config_hash, identity_hash, state) VALUES ('demo', 'demo', 'neo4j', 'neo4j://graph.example.test', 'neo4j', '{}'::jsonb, true, 'c', 'i', 'unknown')`);
  await rows(url, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'local', 'local', 'Local user')`, [user]);
  await rows(url, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ($1, 'demo', 'i', $2, 'Widgets')`, [investigation, user]);
  for (const [kind, format, status, of, storageKey, errorCode] of [
    ['view', 'json', 'ready', investigation, 'file-1', null],
    ['view', 'csv', 'failed', investigation, null, 'AUDIT_UNAVAILABLE'],
    ['view', 'png', 'expired', investigation, null, null],
    ['table-csv', 'csv', 'pending', investigation, null, null],
    ['audit-csv', 'csv', 'ready', null, 'file-2', null],
  ]) {
    await rows(url, `INSERT INTO exports (id, investigation_id, requested_by, policy_version, kind, format, status, storage_key, error_code, expires_at) VALUES ($1, $2, $3, 'none', $4, $5, $6, $7, $8, now() + interval '1 day')`, [randomUUID(), of, user, kind, format, status, storageKey, errorCode]);
  }
}

describe('the migration of the references of an export', () => {
  it('adds the column empty and writes no export row, neither a value of one nor the row itself', async () => {
    const database = await postgres.newDatabase();
    expect((await migratePlain(database, foldersUpTo(BEFORE))).code).toBe(0);
    await seedExports(database);
    // the version of a row changes with any write to it, also one that leaves every value as it was
    const exports = () => rows(database.ownerUrl, `SELECT to_jsonb(e) - 'held_references' AS row, e.xmin::text AS version FROM exports e ORDER BY e.id`);
    const before = await exports();
    expect(before).toHaveLength(5);
    expect(Object.keys(before[0]?.['row'] as object)).not.toContain('held_references');

    const upgrade = await migratePlain(database, foldersUpTo(WITH_REFERENCES));
    expect(upgrade.code, upgrade.stderr).toBe(0);
    expect(upgrade.stdout).toContain('0047-export-references');

    expect(await exports()).toEqual(before);
    expect(await rows(database.ownerUrl, 'SELECT count(*)::int AS rows, count(held_references)::int AS held FROM exports')).toEqual([{ rows: 5, held: 0 }]);
  });
});
