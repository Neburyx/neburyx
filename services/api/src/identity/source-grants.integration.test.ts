import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { rows, runInProcess } from '../testing/database.js';
import { createIdentityExtension } from '../testing/identity-build.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const SIGN_IN_BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const ALICE = '0192f000-0000-7000-8000-000000000001';
const BEA = '0192f000-0000-7000-8000-000000000002';
const GRANTOR = '00000000-0000-4000-8000-000000000000';

const folder = mkdtempSync(join(tmpdir(), 'nbx-source-grants-'));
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

async function withPeopleAndSources(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: MAPPING }, SHIPPED, SIGN_IN_BUILD);
  expect([result.code, result.stderr]).toEqual([0, '']);
  for (const [id, name] of [[ALICE, 'alice'], [BEA, 'bea']] as const) {
    await rows(database.ownerUrl, "INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, 'local', $2, $2, 'investigator')", [id, name]);
  }
  for (const id of ['alpha', 'beta']) {
    await rows(database.ownerUrl, "INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ($1, $1, 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')", [id]);
  }
  return database;
}

const versionOf = async (database: TestDatabase, user: string): Promise<number> => Number((await rows(database.ownerUrl, 'SELECT grants_version FROM users WHERE id = $1', [user]))[0]?.['grants_version']);
const grant = (database: TestDatabase, user: string, source: string, sensitive = false) =>
  rows(database.ownerUrl, 'INSERT INTO source_grants (user_id, source_id, view_sensitive, granted_by) VALUES ($1, $2, $3, $4)', [user, source, sensitive, GRANTOR]);

describe('the source grants of a person', () => {
  it('start with a version of zero for every person and none held', async () => {
    const database = await withPeopleAndSources();
    expect(await versionOf(database, ALICE)).toBe(0);
    expect(await rows(database.ownerUrl, 'SELECT count(*)::int AS n FROM source_grants')).toEqual([{ n: 0 }]);
  });

  it('raise the version of their person by one for each insert, change and delete, and no other person’s', async () => {
    const database = await withPeopleAndSources();
    await grant(database, ALICE, 'alpha');
    expect([await versionOf(database, ALICE), await versionOf(database, BEA)]).toEqual([1, 0]);
    await rows(database.ownerUrl, "UPDATE source_grants SET view_sensitive = true WHERE user_id = $1 AND source_id = 'alpha'", [ALICE]);
    expect(await versionOf(database, ALICE)).toBe(2);
    await rows(database.ownerUrl, "DELETE FROM source_grants WHERE user_id = $1 AND source_id = 'alpha'", [ALICE]);
    expect([await versionOf(database, ALICE), await versionOf(database, BEA)]).toEqual([3, 0]);
  });

  it('leave the version alone when a write changes nothing', async () => {
    const database = await withPeopleAndSources();
    await grant(database, ALICE, 'alpha', true);
    await rows(database.ownerUrl, "UPDATE source_grants SET view_sensitive = true WHERE user_id = $1 AND source_id = 'alpha'", [ALICE]);
    await rows(database.ownerUrl, "DELETE FROM source_grants WHERE user_id = $1 AND source_id = 'beta'", [ALICE]);
    expect(await versionOf(database, ALICE)).toBe(1);
  });

  it('give a version that is new every time, when grants are given and taken back in turn', async () => {
    const database = await withPeopleAndSources();
    const seen = [await versionOf(database, ALICE)];
    for (let round = 0; round < 3; round += 1) {
      await grant(database, ALICE, 'alpha');
      seen.push(await versionOf(database, ALICE));
      await rows(database.ownerUrl, 'DELETE FROM source_grants WHERE user_id = $1', [ALICE]);
      seen.push(await versionOf(database, ALICE));
    }
    expect(seen).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('raise the version at least once for a statement that changes several, and never lower it', async () => {
    const database = await withPeopleAndSources();
    await rows(database.ownerUrl, "INSERT INTO source_grants (user_id, source_id, granted_by) SELECT $1, id, $2 FROM sources", [ALICE, GRANTOR]);
    expect(await versionOf(database, ALICE)).toBeGreaterThanOrEqual(1);
  });

  it('leave the version as it was when the change is rolled back', async () => {
    const database = await withPeopleAndSources();
    const client = new pg.Client({ connectionString: database.ownerUrl });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query('INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, $2, $3)', [ALICE, 'alpha', GRANTOR]);
      await client.query('ROLLBACK');
    } finally {
      await client.end();
    }
    expect(await versionOf(database, ALICE)).toBe(0);
    expect(await rows(database.ownerUrl, 'SELECT count(*)::int AS n FROM source_grants')).toEqual([{ n: 0 }]);
  });

  it('refuse a source that is not a row of sources, and a change of the person or the source of a grant', async () => {
    const database = await withPeopleAndSources();
    await expect(grant(database, ALICE, 'gamma')).rejects.toThrow();
    await grant(database, ALICE, 'alpha');
    await expect(rows(database.ownerUrl, "UPDATE source_grants SET source_id = 'beta' WHERE user_id = $1", [ALICE])).rejects.toThrow();
    await expect(rows(database.ownerUrl, "UPDATE source_grants SET user_id = $2 WHERE user_id = $1", [ALICE, BEA])).rejects.toThrow();
    expect(await rows(database.ownerUrl, 'SELECT source_id FROM source_grants')).toEqual([{ source_id: 'alpha' }]);
  });

  it('go with a person who is deleted, and stay, as the same rows, with a source that is marked removed and then configured again', async () => {
    const database = await withPeopleAndSources();
    await grant(database, ALICE, 'alpha');
    await grant(database, BEA, 'beta');
    await rows(database.ownerUrl, "UPDATE sources SET removed_at = now() WHERE id = 'alpha'");
    expect(await rows(database.ownerUrl, 'SELECT user_id, source_id FROM source_grants ORDER BY source_id')).toHaveLength(2);
    await rows(database.ownerUrl, "UPDATE sources SET removed_at = NULL WHERE id = 'alpha'");
    expect(await rows(database.ownerUrl, 'SELECT source_id FROM source_grants WHERE user_id = $1', [ALICE])).toEqual([{ source_id: 'alpha' }]);
    await rows(database.ownerUrl, 'DELETE FROM users WHERE id = $1', [ALICE]);
    expect(await rows(database.ownerUrl, 'SELECT user_id FROM source_grants')).toEqual([{ user_id: BEA }]);
  });

  it('raise the version when they are written by a role that has no right on the table of people', async () => {
    const database = await withPeopleAndSources();
    const role = `nbx_grants_only_${randomBytes(4).toString('hex')}`;
    await rows(database.adminUrl, `CREATE ROLE ${role}`);
    await rows(database.adminUrl, `GRANT USAGE ON SCHEMA public TO ${role}`);
    await rows(database.adminUrl, `GRANT SELECT, INSERT, UPDATE, DELETE ON source_grants TO ${role}`);
    const client = new pg.Client({ connectionString: database.adminUrl });
    await client.connect();
    try {
      await client.query(`SET ROLE ${role}`);
      await expect(client.query('UPDATE users SET grants_version = 9 WHERE id = $1', [ALICE])).rejects.toThrow(/permission denied/);
      await client.query('INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, $2, $3)', [ALICE, 'alpha', GRANTOR]);
      await client.query('UPDATE source_grants SET view_sensitive = true WHERE user_id = $1', [ALICE]);
      await client.query('DELETE FROM source_grants WHERE user_id = $1', [ALICE]);
      await client.query('RESET ROLE');
    } finally {
      await client.end();
      await rows(database.adminUrl, `DROP OWNED BY ${role}`);
      await rows(database.adminUrl, `DROP ROLE ${role}`);
    }
    expect(await versionOf(database, ALICE)).toBe(3);
  });

  it('leave a person who is deleted with no row to raise, and give a person made again a new identity and a version of zero', async () => {
    const database = await withPeopleAndSources();
    await grant(database, ALICE, 'alpha');
    await rows(database.ownerUrl, 'DELETE FROM users WHERE id = $1', [ALICE]);
    expect(await rows(database.ownerUrl, 'SELECT count(*)::int AS n FROM source_grants WHERE user_id = $1', [ALICE])).toEqual([{ n: 0 }]);
    const again = '0192f000-0000-7000-8000-000000000003';
    await rows(database.ownerUrl, "INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, 'local', 'alice', 'alice', 'investigator')", [again]);
    expect(await versionOf(database, again)).toBe(0);
    await grant(database, again, 'alpha');
    expect(await versionOf(database, again)).toBe(1);
    expect(await versionOf(database, BEA)).toBe(0);
  });

  it('are readable and writable by the application role', async () => {
    const database = await withPeopleAndSources();
    await rows(database.appUrl, 'INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, $2, $3)', [ALICE, 'alpha', GRANTOR]);
    expect(await rows(database.appUrl, 'SELECT source_id FROM source_grants')).toEqual([{ source_id: 'alpha' }]);
    expect(await versionOf(database, ALICE)).toBe(1);
  });
});
