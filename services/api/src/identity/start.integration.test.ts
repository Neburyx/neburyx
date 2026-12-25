import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IdentityMode } from '@neburyx/contracts';
import { createIdentityExtension } from '../testing/identity-build.js';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { stringify } from 'yaml';
import { z } from 'zod';
import { createAppStore } from '../app-store.js';
import { runCli } from '../testing/cli.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { authBlockOf, SSO_SECRET_ENV } from '../testing/sign-in-mapping.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { startApi, stopApi, webRoot } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';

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
    expect(stderr).toBe('the database schema is behind this version; run neburyx migrate\n');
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

const modeFolder = mkdtempSync(join(tmpdir(), 'nbx-mode-'));
afterAll(() => {
  rmSync(modeFolder, { recursive: true, force: true });
  removeFixtureFolders();
});
function modeFile(mode: IdentityMode): string {
  const path = join(modeFolder, `${mode}.yaml`);
  writeFileSync(path, stringify({ auth: mode === 'user_based' ? USER_BASED : authBlockOf(mode), server: { public_url: 'http://localhost:8080' }, sources: [] }));
  return path;
}
const SIGN_IN_BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };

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

  it('serves a database set up with a mode to nobody: the start listens, refuses every person and tells the mode', async () => {
    const database = await migrated();
    const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: modeFile('user_based'), ...TOTP_ENVIRONMENT }, undefined, SIGN_IN_BUILD);
    if (result.exitCode !== 0) throw new Error(stderr);
    expect((await result.app.inject({ url: '/v1/me', headers: { host: 'localhost:8080' } })).statusCode).toBe(401);
    expect((await result.app.inject({ url: '/v1/auth/sign-in', headers: { host: 'localhost:8080' } })).json()).toEqual({ identityMode: 'user_based', organization: null, syntheticData: false });
    await stopApi(result);
    expect(await rows(database.ownerUrl, 'SELECT identity_mode FROM deployment')).toEqual([{ identity_mode: 'user_based' }]);
    const without = await startApi({ DATABASE_URL: database.appUrl }, undefined, SIGN_IN_BUILD);
    expect([without.result.exitCode, without.stderr]).toEqual([1, `${mismatch('user_based', 'none')}\n`]);
  });

  it('lets only the server whose mode is stored listen when two start at once on an empty database', async () => {
    const database = await migrated();
    const modes = ['sso', 'user_based'] as const;
    const started = await Promise.all(modes.map((mode) => startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: modeFile(mode), ...TOTP_ENVIRONMENT, ...SSO_SECRET_ENV }, undefined, SIGN_IN_BUILD)));
    const [{ identity_mode: stored }] = z.tuple([z.object({ identity_mode: z.enum(modes) })]).parse(await rows(database.ownerUrl, 'SELECT identity_mode FROM deployment'));
    for (const [index, mode] of modes.entries()) {
      const { result, stderr } = started[index] ?? { result: { exitCode: 1 } as const, stderr: '' };
      expect([result.exitCode, stderr], mode).toEqual(mode === stored ? [0, ''] : [1, `${mismatch(stored, mode)}\n`]);
      if (result.exitCode === 0) await stopApi(result);
    }
  });

  it('keeps the saved work of a database an earlier release set up, started with no mode', async () => {
    const database = await postgres.newDatabase();
    const earlier = fixtureFolder(Object.fromEntries(readdirSync(SHIPPED).filter((name) => name.endsWith('.sql') && name < '0022').map((name) => [name, readFileSync(join(SHIPPED, name), 'utf8')])));
    const first = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }, earlier);
    expect([first.code, first.stderr]).toEqual([0, '']);
    const user = '0192f000-0000-7000-8000-0000000000a1';
    const investigation = '0192f000-0000-7000-8000-0000000000b1';
    await rows(database.ownerUrl, `INSERT INTO deployment (edition, identity_mode) VALUES ('community', 'none')`);
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ('${user}', 'local', 'local', 'Local workspace', 'administrator')`);
    await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('demo', 'Demo', 'neo4j', 'neo4j://graph.example.test', 'neo4j', 'env:DEMO', 'a', 'b')`);
    await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${investigation}', 'demo', 'b', '${user}', 'Synthetic referral')`);
    for (const [id, kind, name] of [['0192f000-0000-7000-8000-0000000000c1', 'draft', null], ['0192f000-0000-7000-8000-0000000000c2', 'named', 'Synthetic view']] as const) {
      await rows(database.ownerUrl, `INSERT INTO saved_views (id, investigation_id, kind, name, notes, layout, query_context, mapping_hash, content_hash, node_count, edge_count, counts_policy_version, created_by) VALUES ($1, $2, $3, $4, 'a synthetic note', '{"nodes":[]}', '{}', 'm', 'c', 2, 1, 'p1', $5)`, [id, investigation, kind, name, user]);
    }
    const work = async () => ({ investigations: await rows(database.ownerUrl, 'SELECT * FROM investigations ORDER BY id'), views: await rows(database.ownerUrl, 'SELECT * FROM saved_views ORDER BY id') });
    const before = await work();

    const upgraded = await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done;
    expect(upgraded.code).toBe(0);
    const { result } = await startApi({ DATABASE_URL: database.appUrl });
    expect(result.exitCode).toBe(0);
    await stopApi(result);

    // the upgrade adds its new columns empty and changes nothing else
    expect(await work()).toEqual({ investigations: before.investigations.map((row) => ({ ...row, title_source: null })), views: before.views.map((row) => ({ ...row, saved_access: null, name_generated: null })) });
    expect(before.views).toHaveLength(2);
    expect(await rows(database.ownerUrl, 'SELECT identity_mode FROM deployment')).toEqual([{ identity_mode: 'none' }]);
    expect(await rows(database.ownerUrl, 'SELECT id, role FROM users')).toEqual([{ id: user, role: 'administrator' }]);
  });
});
