import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { IdentityMode } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppStore } from '../app-store.js';
import { runCli } from '../testing/cli.js';
import { rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { startApi, stopApi, webRoot } from '../testing/start-api.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(webRoot, { recursive: true, force: true });
});

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done;
  expect(result.code).toBe(0);
  return database;
}

async function stored(database: TestDatabase): Promise<{ readonly deployment: readonly Record<string, unknown>[]; readonly users: readonly Record<string, unknown>[] }> {
  return {
    deployment: await rows(database.ownerUrl, 'SELECT * FROM deployment'),
    users: await rows(database.ownerUrl, 'SELECT * FROM users'),
  };
}

describe('a database the API cannot use', () => {
  it('exits 1 with the plain message and nothing else when it cannot be reached', async () => {
    const { result, stderr } = await startApi({ DATABASE_URL: 'postgres://app_user:secret-word@127.0.0.1:1/neburyx' });
    expect(result.exitCode).toBe(1);
    expect(stderr).toBe('the database could not be reached\n');
  });

  it('exits 1 with the plain message when migrate has not run, and creates no table', async () => {
    const database = await postgres.newDatabase();
    const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl });
    expect(result.exitCode).toBe(1);
    expect(stderr).toBe('the database has not been migrated\n');
    expect(await rows(database.ownerUrl, `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`)).toEqual([]);
  });
});

describe('the first start', () => {
  it('creates the community deployment row and the local administrator, whose id is a version 7 UUID', async () => {
    const database = await migrated();
    const { result } = await startApi({ DATABASE_URL: database.appUrl });
    expect(result.exitCode).toBe(0);
    await stopApi(result);

    const { deployment, users } = await stored(database);
    expect(deployment).toHaveLength(1);
    expect(deployment[0]).toMatchObject({ id: true, edition: 'community', identity_mode: 'none' });
    expect(users).toHaveLength(1);
    expect(users[0]).toMatchObject({
      issuer: 'local',
      subject: 'local',
      display_name: 'Local workspace',
      role: 'administrator',
      status: 'active',
      break_glass: false,
    });
    expect(users[0]?.['id']).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });

  it('changes nothing on the next start: one row each, every column the same', async () => {
    const database = await migrated();
    const first = await startApi({ DATABASE_URL: database.appUrl });
    await stopApi(first.result);
    const before = JSON.stringify(await stored(database));

    const second = await startApi({ DATABASE_URL: database.appUrl });
    expect(second.result.exitCode).toBe(0);
    await stopApi(second.result);
    expect(JSON.stringify(await stored(database))).toBe(before);
    expect((await stored(database)).users).toHaveLength(1);
  });
});

/** One first start of a build that has sign-in code, without the server around it. */
async function initialize(database: TestDatabase, mode: IdentityMode): Promise<void> {
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  try {
    await store.initialize(mode);
  } finally {
    await store.close();
  }
}

const mismatch = (stored: IdentityMode, configured: IdentityMode): string =>
  `this database was set up with identity mode ${stored} and the configuration names ${configured}; the mode is fixed at the first start`;

describe('the identity mode of a database', () => {
  it('has no deployment row after migrate alone', async () => {
    const database = await migrated();
    expect(await stored(database)).toEqual({ deployment: [], users: [] });
  });

  it.each(['sso', 'user_based'] as const)('is %s from the first start on, and the same mode starts again', async (mode) => {
    const database = await migrated();
    await initialize(database, mode);
    const first = await stored(database);
    expect(first.deployment[0]).toMatchObject({ identity_mode: mode });
    await initialize(database, mode);
    expect(await stored(database)).toEqual(first);
  });

  it.each([
    ['sso', 'user_based'],
    ['user_based', 'sso'],
    ['none', 'sso'],
    ['sso', 'none'],
    ['user_based', 'none'],
    ['none', 'user_based'],
  ] as const)('stored as %s, refuses %s with both named and changes no record', async (first, other) => {
    const database = await migrated();
    await initialize(database, first);
    const before = JSON.stringify(await stored(database));
    await expect(initialize(database, other)).rejects.toThrow(mismatch(first, other));
    expect(JSON.stringify(await stored(database))).toBe(before);
  });

  it('refused at the start of the server, prints that one message and no address or password', async () => {
    const database = await migrated();
    await initialize(database, 'sso');
    const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl });
    expect(result.exitCode).toBe(1);
    expect(stderr).toBe(`${mismatch('sso', 'none')}\n`);
  });

  it('keeps the saved work of a database an earlier release set up, started with no mode', async () => {
    const database = await migrated();
    const user = '0192f000-0000-7000-8000-0000000000a1';
    const investigation = '0192f000-0000-7000-8000-0000000000b1';
    await rows(database.ownerUrl, `INSERT INTO deployment (edition, identity_mode) VALUES ('community', 'none')`);
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ('${user}', 'local', 'local', 'Local workspace', 'administrator')`);
    await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('demo', 'Demo', 'neo4j', 'neo4j://graph.example.test', 'neo4j', 'env:DEMO', 'a', 'b')`);
    await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${investigation}', 'demo', 'b', '${user}', 'Synthetic referral')`);

    const { result } = await startApi({ DATABASE_URL: database.appUrl });
    expect(result.exitCode).toBe(0);
    await stopApi(result);
    expect(await rows(database.ownerUrl, 'SELECT id, owner_id, title FROM investigations')).toEqual([{ id: investigation, owner_id: user, title: 'Synthetic referral' }]);
  });
});
