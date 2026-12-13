import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ExtensionCommand, IdentityMode } from '@neburyx/contracts';
import { accountServiceOpener, accountSubcommands } from '@neburyx/ee-auth';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '../app-store.js';
import { runExtensionCommand } from '../profile/extension-command.js';
import { runCli } from '../testing/cli.js';
import { rows, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { signInNames } from '../testing/sign-in-names.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'account-commands-'));

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
});

async function startedAs(mode: IdentityMode): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  expect((await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done).code).toBe(0);
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  try {
    await store.initialize(mode);
  } finally {
    await store.close();
  }
  return database;
}

async function neburyx(database: TestDatabase, mode: IdentityMode, ...args: readonly string[]) {
  const path = join(folder, `${mode}.yaml`);
  writeFileSync(path, mode === 'none' ? 'sources: []\n' : `auth: {"mode": "${mode}", "organization": "Example Organization"}\nsources: []\n`);
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const subcommands = accountSubcommands(accountServiceOpener(signInNames));
  const admin: ExtensionCommand = {
    name: 'admin',
    usage: 'x',
    needsDeployment: true,
    run: (given, env, out, deployment) => {
      const subcommand = subcommands.find((candidate) => candidate.name === given[0]);
      if (subcommand === undefined || deployment === undefined) throw new Error('no subcommand');
      return subcommand.run(given.slice(1), { env, io: out, deployment });
    },
  };
  const loader = {
    load: () => Promise.resolve({ name: 'test', routeGroups: [], commands: [admin] }),
    loadIdentity: () => Promise.resolve({ name: 'identity', routeGroups: [] }),
  };
  const code = await runExtensionCommand(['admin', ...args], { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: path }, io, loader);
  return { code, stdout, stderr };
}

async function account(database: TestDatabase, loginName: string): Promise<string> {
  const [row] = await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, login_name, display_name, role) VALUES (gen_random_uuid(), 'local', gen_random_uuid()::text, $1, 'Sample Person', 'investigator') RETURNING id`, [loginName]);
  return String(row?.['id']);
}

const statusOf = async (database: TestDatabase, id: string): Promise<unknown> => (await rows(database.ownerUrl, 'SELECT status FROM users WHERE id = $1', [id]))[0]?.['status'];

async function ssoAccount(database: TestDatabase, email: string): Promise<string> {
  const [row] = await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, email, display_name, role) VALUES (gen_random_uuid(), 'https://idp.example.test', gen_random_uuid()::text, $1, 'Sample Person', 'investigator') RETURNING id`, [email]);
  return String(row?.['id']);
}

describe.each([
  ['user_based', (database: TestDatabase) => account(database, 'sample.person'), ['Sample.Person']],
  ['sso', (database: TestDatabase) => ssoAccount(database, 'sample@example.test'), ['--email', 'sample@example.test']],
] as const)('the account commands on an installation in mode %s', (mode, make, selector) => {
  it('disable an account, keeping what it saved, with its event', async () => {
    const database = await startedAs(mode);
    const id = await make(database);
    await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('sample', 'Sample', 'neo4j', 'bolt://localhost:7687', 'neo4j', 'env:UNUSED', 'x', 'x')`);
    await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES (gen_random_uuid(), 'sample', 'x', $1, 'Saved work')`, [id]);
    const saved = await rows(database.ownerUrl, 'SELECT * FROM investigations');

    expect(await neburyx(database, mode, 'disable', ...selector)).toEqual({ code: 0, stdout: `account ${id} is disabled\n`, stderr: '' });
    expect(await statusOf(database, id)).toBe('disabled');
    expect(await rows(database.ownerUrl, 'SELECT * FROM investigations')).toEqual(saved);
    expect((await rows(database.ownerUrl, `SELECT action, resource_ref FROM audit_events WHERE action LIKE 'user.%' ORDER BY at`)).map((row) => [row['action'], row['resource_ref']])).toEqual([
      ['user.disable', id],
    ]);
  });
});

describe('the account commands that cannot run', () => {
  it('change nothing on an installation with no sign-in mode', async () => {
    const database = await startedAs('none');
    const id = await account(database, 'sample.person');

    expect(await neburyx(database, 'none', 'disable', 'sample.person')).toEqual({ code: 1, stdout: '', stderr: 'accounts need auth.mode to be set in the mapping file\n' });
    expect(await statusOf(database, id)).toBe('active');
  });

  it('print no address, password or stack when the database refuses the change', async () => {
    const database = await startedAs('user_based');
    const id = await account(database, 'sample.person');
    await rows(database.ownerUrl, `REVOKE UPDATE ON users FROM ${database.appRole}`);

    const { code, stdout, stderr } = await neburyx(database, 'user_based', 'disable', 'sample.person');

    expect(code).toBe(1);
    expect(stdout).toBe('');
    expect(stderr).not.toMatch(/postgres:|app-password|127\.0\.0\.1|\n\s+at /);
    expect(await statusOf(database, id)).toBe('active');
  });

  it('say one sentence and change nothing when the database drops the connection in the middle', async () => {
    const database = await startedAs('user_based');
    const id = await account(database, 'sample.person');
    const holder = testPool(database.adminUrl);
    const held = await holder.connect();
    try {
      await held.query('BEGIN');
      await signInNames.lock(held, 'sample.person');
      const running = neburyx(database, 'user_based', 'disable', 'sample.person');
      await vi.waitFor(async () => expect(await rows(database.adminUrl, `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`)).toHaveLength(1), { timeout: 10_000 });
      await rows(database.adminUrl, `SELECT pg_terminate_backend(pid) FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`);

      const { code, stdout, stderr } = await running;

      expect({ code, stdout }).toEqual({ code: 1, stdout: '' });
      expect(stderr.trimEnd().split('\n')).toHaveLength(1);
      expect(stderr).not.toMatch(/postgres:|app-password|127\.0\.0\.1/);
    } finally {
      await held.query('ROLLBACK');
      held.release();
      await holder.end();
    }
    expect(await statusOf(database, id)).toBe('active');
  });
});
