import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIdentityExtension } from '../testing/identity-build.js';
import { createSessionStore, parseSessionSettings } from '@neburyx/ee-auth/testing';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const SIGN_IN_BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const ALICE = '0192f000-0000-7000-8000-000000000001';

const folder = mkdtempSync(join(tmpdir(), 'nbx-policy-version-'));
const MAPPING = join(folder, 'mapping.yaml');
let postgres: TestPostgres;

beforeAll(async () => {
  writeFileSync(MAPPING, stringify({ sources: [], auth: USER_BASED, server: { public_url: 'http://localhost:8080' } }));
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
});

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: MAPPING }, SHIPPED, SIGN_IN_BUILD);
  expect([result.code, result.stderr]).toEqual([0, '']);
  return database;
}

const versionOf = async (database: TestDatabase): Promise<number> => Number((await rows(database.ownerUrl, 'SELECT policy_version FROM users WHERE id = $1', [ALICE]))[0]?.['policy_version']);
const setRole = (database: TestDatabase, role: string | null) => rows(database.ownerUrl, 'UPDATE users SET role = $2 WHERE id = $1', [ALICE, role]);

async function withPerson(role: string | null): Promise<TestDatabase> {
  const database = await migrated();
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ('${ALICE}', 'local', 'alice', 'Alice', $1)`, [role]);
  return database;
}

describe('the policy version of a person', () => {
  it('starts at one for a person made with a role, and for one made with none', async () => {
    const database = await withPerson('investigator');
    expect(await versionOf(database)).toBe(1);
    await rows(database.ownerUrl, "INSERT INTO users (id, issuer, subject, display_name) VALUES ('0192f000-0000-7000-8000-000000000002', 'local', 'bea', 'Bea')");
    expect(await rows(database.ownerUrl, "SELECT policy_version FROM users WHERE subject = 'bea'")).toEqual([{ policy_version: '1' }]);
  });

  it('rises by one when the role changes, and every version is new when the role goes back', async () => {
    const database = await withPerson('investigator');
    const seen = [await versionOf(database)];
    for (const role of ['viewer', 'investigator', null, 'investigator']) {
      await setRole(database, role);
      seen.push(await versionOf(database));
    }
    expect(seen).toEqual([1, 2, 3, 4, 5]);
    expect(new Set(seen).size).toBe(seen.length);
  });

  it('stays when the role is written as it already is, and when anything else changes', async () => {
    const database = await withPerson('investigator');
    await setRole(database, 'investigator');
    await rows(database.ownerUrl, "UPDATE users SET display_name = 'Alice B', updated_at = now() WHERE id = $1", [ALICE]);
    expect(await versionOf(database)).toBe(1);
    await setRole(database, 'viewer');
    await setRole(database, 'viewer');
    expect(await versionOf(database)).toBe(2);
  });

  it('is left as it was by a change of role that is rolled back', async () => {
    const database = await withPerson('investigator');
    const client = new pg.Client({ connectionString: database.ownerUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query('UPDATE users SET role = $2 WHERE id = $1', [ALICE, 'viewer']);
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
    expect(await versionOf(database)).toBe(1);
    expect(await rows(database.ownerUrl, 'SELECT role FROM users WHERE id = $1', [ALICE])).toEqual([{ role: 'investigator' }]);
  });
});

describe('the person of a session', () => {
  async function lookups(database: TestDatabase) {
    const parsed = parseSessionSettings({});
    if (!parsed.ok) throw new Error('the default limits are invalid');
    const pool = testPool(database.appUrl);
    const store = createSessionStore({ pool, limits: parsed.limits });
    const token = await store.issue(ALICE);
    if (token === undefined) throw new Error('no session was issued');
    return { lookup: () => store.lookup(token), close: () => pool.end() };
  }

  it('is read with its role and its policy version together, and a change shows both at the next request', async () => {
    const database = await withPerson('investigator');
    const person = await lookups(database);
    expect(await person.lookup()).toMatchObject({ id: ALICE, role: 'investigator', policyVersion: 1 });
    await setRole(database, 'viewer');
    expect(await person.lookup()).toMatchObject({ id: ALICE, role: 'viewer', policyVersion: 2 });
    await setRole(database, null);
    expect(await person.lookup()).toMatchObject({ role: null, policyVersion: 3 });
    await person.close();
  });
});
