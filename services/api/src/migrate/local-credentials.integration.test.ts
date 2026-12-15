import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { acceptTotpStep } from '@neburyx/ee-auth/testing';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const EE_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const CONFIG = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'identity', routeGroups: [], migrationsDirectory: EE_MIGRATIONS }) };

const ALICE = '0192f000-0000-7000-8000-000000000001';
const BEA = '0192f000-0000-7000-8000-000000000002';

let postgres: TestPostgres;
let database: TestDatabase;
let pool: pg.Pool;

beforeAll(async () => {
  postgres = await startPostgres();
});

beforeEach(async () => {
  database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: CONFIG, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ('${ALICE}', 'local', 'alice', 'Alice'), ('${BEA}', 'local', 'bea', 'Bea')`);
  await rows(database.ownerUrl, `INSERT INTO local_credentials (user_id, password_hash, totp_secret, password_changed_at) VALUES ('${ALICE}', 'h', '\\x01', now()), ('${BEA}', 'h', '\\x01', now())`);
  await pool?.end();
  pool = testPool(database.appUrl);
});

afterAll(async () => {
  await pool.end();
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
});

const lastStep = async (id: string) => (await rows(database.ownerUrl, `SELECT totp_last_step FROM local_credentials WHERE user_id = '${id}'`))[0]?.['totp_last_step'];

describe('the table of local credentials', () => {
  it('has the columns of the design, one row a person', async () => {
    const columns = await rows(database.ownerUrl, `SELECT column_name, data_type, is_nullable FROM information_schema.columns WHERE table_name = 'local_credentials' ORDER BY ordinal_position`);

    expect(columns.map((column) => [column['column_name'], column['data_type'], column['is_nullable']])).toEqual([
      ['user_id', 'uuid', 'NO'],
      ['password_hash', 'text', 'NO'],
      ['totp_secret', 'bytea', 'NO'],
      ['totp_enrolled_at', 'timestamp with time zone', 'YES'],
      ['totp_last_step', 'bigint', 'YES'],
      ['failed_attempts', 'integer', 'NO'],
      ['locked_until', 'timestamp with time zone', 'YES'],
      ['password_changed_at', 'timestamp with time zone', 'NO'],
      ['credential_version', 'integer', 'NO'],
      ['throttle_cleared_at', 'timestamp with time zone', 'YES'],
    ]);
    await expect(rows(database.ownerUrl, `INSERT INTO local_credentials (user_id, password_hash, totp_secret, password_changed_at) VALUES ('${ALICE}', 'h', '\\x01', now())`)).rejects.toThrow(/duplicate key/);
  });
});

describe('the step of an accepted code', () => {
  it('is taken once, and no earlier one after it', async () => {
    expect(await acceptTotpStep(pool, ALICE, 100)).toBe(true);
    expect(await acceptTotpStep(pool, ALICE, 100)).toBe(false);
    expect(await acceptTotpStep(pool, ALICE, 99)).toBe(false);
    expect(await acceptTotpStep(pool, ALICE, 101)).toBe(true);
    expect(await lastStep(ALICE)).toBe('101');
    expect(await lastStep(BEA)).toBeNull();
  });

  it('is taken by one of the requests that bring it at once', async () => {
    const answers = await Promise.all(Array.from({ length: 5 }, () => acceptTotpStep(pool, ALICE, 200)));

    expect(answers.filter(Boolean)).toHaveLength(1);
  });

  it('is taken again after the transaction that took it is rolled back, and not for an unknown person', async () => {
    const client = await pool.connect();
    await client.query('BEGIN');
    expect(await acceptTotpStep(client, ALICE, 300)).toBe(true);
    await client.query('ROLLBACK');
    client.release();

    expect(await acceptTotpStep(pool, ALICE, 300)).toBe(true);
    expect(await acceptTotpStep(pool, '0192f000-0000-7000-8000-000000000009', 300)).toBe(false);
  });
});
