import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { migratePlain, migrateWithEe } from '../testing/audit-fixtures.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

const APPEND = 'public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb)';
const CREATE_PARTITION = 'public.audit_create_partition(date)';
const DROP_PARTITION = 'public.audit_drop_partition(date, integer, bigint, bytea, text, uuid, text)';
const PURGE_HISTORY = 'public.audit_purge_pattern_events(integer, uuid, text)';

describe('the application role and the audit functions', () => {
  it.each([
    ['without', migratePlain],
    ['with', migrateWithEe],
  ])('can run them after neburyx migrate %s the enterprise migrations, and no one else but the owner can', async (_name, migrate) => {
    const database = await postgres.newDatabase();
    expect((await migrate(database)).code).toBe(0);
    for (const signature of [APPEND, CREATE_PARTITION, DROP_PARTITION, PURGE_HISTORY]) {
      const holders = await rows(
        database.ownerUrl,
        `SELECT coalesce(pg_get_userbyid(a.grantee), 'PUBLIC') AS holder FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) AS a WHERE p.oid = to_regprocedure($1) ORDER BY 1`,
        [signature],
      );
      expect(holders.map((row) => row['holder']).filter((holder) => !String(holder).startsWith('mig_')), signature).toEqual([database.appRole]);
    }
  });

  it('takes the right from a role that an earlier run named as the application role', async () => {
    const database = await postgres.newDatabase();
    expect((await migratePlain(database)).code).toBe(0);
    const admin = new pg.Client({ connectionString: database.adminUrl });
    await admin.connect();
    try {
      await admin.query(`CREATE ROLE earlier_${database.appRole}`);
    } finally {
      await admin.end();
    }
    for (const signature of [APPEND, CREATE_PARTITION, DROP_PARTITION, PURGE_HISTORY]) await rows(database.ownerUrl, `GRANT EXECUTE ON FUNCTION ${signature} TO earlier_${database.appRole}`);
    expect((await migratePlain(database)).code).toBe(0);
    for (const signature of [APPEND, CREATE_PARTITION, DROP_PARTITION, PURGE_HISTORY]) {
      const held = await rows(database.ownerUrl, `SELECT has_function_privilege('earlier_${database.appRole}', '${signature}', 'EXECUTE') AS held`);
      expect(held[0]?.['held'], signature).toBe(false);
    }
  });
});
