import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { IdentityMode } from '@neburyx/contracts';
import { openedInviteSchema } from '@neburyx/contracts';
import { createIdentityExtension, lockSignInName } from '@neburyx/ee-auth';
import { totpCode, totpStepAt } from '@neburyx/ee-auth/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '../app-store.js';
import { runExtensionCommand } from '../profile/extension-command.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { startApi, stopApi } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const folder = mkdtempSync(join(tmpdir(), 'account-commands-'));
const ORIGIN = 'http://localhost:8080';
/** The build with the shipped sign-in code, whose commands and routes invite and accept. */
const SIGN_IN = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  clearRegisteredExtension();
});

/** Migrates as an installation of this mode does: the sign-in tables are there wherever a mode is set. */
async function migrate(database: TestDatabase, mode: IdentityMode): Promise<void> {
  const env = { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: mappingFile(mode) };
  expect((await runInProcess(env, SHIPPED, SIGN_IN)).code).toBe(0);
}

async function startedAs(mode: IdentityMode): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  await migrate(database, mode);
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  try {
    await store.initialize(mode);
  } finally {
    await store.close();
  }
  return database;
}

function mappingFile(mode: IdentityMode): string {
  const path = join(folder, `${mode}.yaml`);
  const auth = mode === 'user_based' ? { ...USER_BASED, organization: 'Example Organization' } : { mode };
  writeFileSync(path, mode === 'none' ? 'sources: []\n' : `auth: ${JSON.stringify(auth)}\nserver: {"public_url": "${ORIGIN}"}\nsources: []\n`);
  return path;
}

async function neburyx(database: TestDatabase, mode: IdentityMode, ...args: readonly string[]) {
  const env = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: mappingFile(mode), ...TOTP_ENVIRONMENT };
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const code = await runExtensionCommand(['admin', ...args], env, io, SIGN_IN.extensionLoader);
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
  it('disable and enable an account, keeping what it saved, each with its event', async () => {
    const database = await startedAs(mode);
    const id = await make(database);
    await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('sample', 'Sample', 'neo4j', 'bolt://localhost:7687', 'neo4j', 'env:UNUSED', 'x', 'x')`);
    await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES (gen_random_uuid(), 'sample', 'x', $1, 'Saved work')`, [id]);
    const saved = await rows(database.ownerUrl, 'SELECT * FROM investigations');

    expect(await neburyx(database, mode, 'disable', ...selector)).toEqual({ code: 0, stdout: `account ${id} is disabled\n`, stderr: '' });
    expect(await statusOf(database, id)).toBe('disabled');
    expect(await rows(database.ownerUrl, 'SELECT * FROM investigations')).toEqual(saved);
    expect(await neburyx(database, mode, 'enable', '--id', id)).toEqual({ code: 0, stdout: `account ${id} is enabled\n`, stderr: '' });
    expect(await statusOf(database, id)).toBe('active');
    expect(await rows(database.ownerUrl, 'SELECT * FROM investigations')).toEqual(saved);
    expect((await rows(database.ownerUrl, `SELECT action, resource_ref FROM audit_events WHERE action LIKE 'user.%' ORDER BY at`)).map((row) => [row['action'], row['resource_ref']])).toEqual([
      ['user.disable', id],
      ['user.enable', id],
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
      await lockSignInName(held, 'sample.person');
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

const INVITED_REFUSAL = 'an open invite holds this sign-in name, so the account stays disabled\n';

/** An installation the shipped sign-in code has migrated, which is what an invite needs. */
async function inviting() {
  const database = await postgres.newDatabase();
  const file = mappingFile('user_based');
  await migrate(database, 'user_based');
  const env = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...TOTP_ENVIRONMENT };
  const { result, stderr } = await startApi(env, undefined, SIGN_IN);
  if (result.exitCode !== 0) throw new Error(stderr);
  const invite = async (name: string, role = 'investigator') => {
    let out = '';
    const io = { stdout: { write: (text: string) => (out += text) }, stderr: { write: (text: string) => (out += text) } };
    const code = await runExtensionCommand(['admin', 'invite', '--role', role, name], env, io, SIGN_IN.extensionLoader);
    return { code, out, token: /#t=([A-Za-z0-9_-]{43})$/m.exec(out)?.[1] ?? '' };
  };
  const redeem = async (token: string) => {
    const host = new URL(ORIGIN).host;
    const facts = await result.app.inject({ url: '/v1/auth/sign-in', headers: { host, 'x-neburyx-proof-request': '1' } });
    const headers = { host, origin: ORIGIN, cookie: String(facts.headers['set-cookie']).split(';')[0] ?? '', 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) };
    const post = (payload: object) => result.app.inject({ method: 'POST', url: '/v1/auth/local/links/redeem', headers, payload });
    const opened = openedInviteSchema.parse((await post({ token })).json());
    const bits = [...opened.authenticator.key].map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
    const secret = Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
    const finished = await post({ token, password: 'a synthetic phrase of some length', code: totpCode(secret, totpStepAt(new Date())), ticket: opened.ticket });
    expect([finished.statusCode, finished.body]).toEqual([204, '']);
  };
  return { database, invite, redeem, close: () => stopApi(result) };
}

describe('an enable and an invite of one sign-in name', () => {
  it('holds the name for the invite, then for the account the invite made', async () => {
    const api = await inviting();
    try {
      const old = await account(api.database, 'sample.person');
      expect((await neburyx(api.database, 'user_based', 'disable', 'sample.person')).code).toBe(0);
      const invited = await api.invite('sample.person');
      expect(invited.code).toBe(0);

      expect(await neburyx(api.database, 'user_based', 'enable', 'sample.person')).toEqual({ code: 1, stdout: '', stderr: INVITED_REFUSAL });
      await api.redeem(invited.token);
      expect(await neburyx(api.database, 'user_based', 'enable', '--id', old)).toEqual({ code: 1, stdout: '', stderr: 'another active account has this sign-in name, so the account stays disabled\n' });
      expect(await statusOf(api.database, old)).toBe('disabled');

      // once the new account is disabled too, the used invite reserves nothing
      expect((await neburyx(api.database, 'user_based', 'disable', 'sample.person')).code).toBe(0);
      expect((await neburyx(api.database, 'user_based', 'enable', '--id', old)).code).toBe(0);
    } finally {
      await api.close();
    }
  });

  it.each(['enable', 'invite'] as const)('lets only the %s write when it is first in the name\'s queue', async (first) => {
    const api = await inviting();
    const holder = testPool(api.database.adminUrl);
    const held = await holder.connect();
    const waiting = async (count: number) =>
      vi.waitFor(async () => expect(await rows(api.database.adminUrl, `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`)).toHaveLength(count), { timeout: 10_000 });
    try {
      const old = await account(api.database, 'sample.person');
      expect((await neburyx(api.database, 'user_based', 'disable', 'sample.person')).code).toBe(0);
      await held.query('BEGIN');
      await lockSignInName(held, 'sample.person');

      const running = { enable: () => neburyx(api.database, 'user_based', 'enable', '--id', old).then((run) => run.code), invite: () => api.invite('sample.person').then((run) => run.code) };
      const second = first === 'enable' ? 'invite' : 'enable';
      const earlier = running[first]();
      await waiting(1);
      const later = running[second]();
      await waiting(2);
      await held.query('COMMIT');

      expect([await earlier, await later]).toEqual([0, 1]);
      expect(await statusOf(api.database, old)).toBe(first === 'enable' ? 'active' : 'disabled');
      expect(await rows(api.database.ownerUrl, 'SELECT 1 FROM user_invites')).toHaveLength(first === 'invite' ? 1 : 0);
      expect(await rows(api.database.ownerUrl, `SELECT 1 FROM audit_events WHERE action IN ('user.enable', 'user.invite')`)).toHaveLength(1);
    } finally {
      held.release(true);
      await holder.end();
      await api.close();
    }
  });
});

describe('a disable and the acceptance of an invite of one name', () => {
  it('leaves the link dead when the disable is first', async () => {
    const api = await inviting();
    try {
      const invited = await api.invite('sample.person');

      const run = await neburyx(api.database, 'user_based', 'disable', 'sample.person');

      expect(run.code).toBe(0);
      expect(run.stdout).toMatch(/^invite [0-9a-f-]{36} is revoked\n$/);
      await expect(api.redeem(invited.token)).rejects.toThrow();
      expect(await rows(api.database.ownerUrl, `SELECT 1 FROM users WHERE login_name = 'sample.person'`)).toEqual([]);
    } finally {
      await api.close();
    }
  });

  it.each([
    ['disabled', 'investigator', 0, 'disabled'],
    ['refused as the only Administrator', 'administrator', 1, 'active'],
  ])('acts on the account the acceptance made when that is first: it is %s', async (_name, role, code, status) => {
    const api = await inviting();
    try {
      const invited = await api.invite('sample.person', role);
      await api.redeem(invited.token);

      expect((await neburyx(api.database, 'user_based', 'disable', 'sample.person')).code).toBe(code);

      expect(await rows(api.database.ownerUrl, `SELECT status FROM users WHERE login_name = 'sample.person'`)).toEqual([{ status }]);
      expect(await rows(api.database.ownerUrl, `SELECT 1 FROM audit_events WHERE action = 'user.invite.revoke'`)).toEqual([]);
    } finally {
      await api.close();
    }
  });
});
