import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { SYSTEM_ACTOR_ID } from '@neburyx/contracts';
import { createIdentityExtension } from '../testing/identity-build.js';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { runExtensionCommand } from '../profile/extension-command.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestDatabase } from '../testing/postgres.js';
import { authBlockOf, SSO_SECRET_ENV } from '../testing/sign-in-mapping.js';
import { startApi, stopApi } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, TOTP_KEY, TOTP_KEY_ENV, USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PUBLIC_URL = 'https://nbx.example';
const BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const folder = mkdtempSync(join(tmpdir(), 'invite-'));

let postgres: Awaited<ReturnType<typeof startPostgres>>;
beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  clearRegisteredExtension();
});

function mappingFile(name: string, content: Record<string, unknown>): string {
  const path = join(folder, `${name}.yaml`);
  writeFileSync(path, stringify({ sources: [], ...content }));
  return path;
}

const USERS = mappingFile('users', { auth: USER_BASED, server: { public_url: PUBLIC_URL } });
const SSO = mappingFile('sso', { auth: authBlockOf('sso'), server: { public_url: PUBLIC_URL } });
const NO_MODE = mappingFile('no-mode', { server: { public_url: PUBLIC_URL } });
const NO_ADDRESS = mappingFile('no-address', { auth: USER_BASED });
const NO_KEY_SETTING = mappingFile('no-key-setting', { auth: { mode: 'user_based' }, server: { public_url: PUBLIC_URL } });

/** A database the API has started on once, so it stores the identity mode of the file. */
async function installation(file = USERS): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: file }, SHIPPED, BUILD);
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...TOTP_ENVIRONMENT, ...SSO_SECRET_ENV }, undefined, BUILD);
  if (result.exitCode !== 0) throw new Error(stderr);
  await stopApi(result);
  return database;
}

async function admin(database: TestDatabase, args: readonly string[], more: { readonly file?: string; readonly env?: Record<string, string> } = {}) {
  let stdout = '';
  let stderr = '';
  const io = { stdout: { write: (text: string) => (stdout += text) }, stderr: { write: (text: string) => (stderr += text) } };
  const env = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: more.file ?? USERS, ...SSO_SECRET_ENV, ...(more.env ?? TOTP_ENVIRONMENT) };
  const code = await runExtensionCommand(['admin', ...args], env, io, BUILD.extensionLoader);
  return { code, stdout, stderr };
}

const invites = (database: TestDatabase) => rows(database.ownerUrl, 'SELECT * FROM user_invites ORDER BY created_at, id');
const invite = (database: TestDatabase, name: string, role = 'investigator') => admin(database, ['invite', '--role', role, name]);
const tokenOf = (stdout: string): string => /#t=([A-Za-z0-9_-]{43})$/m.exec(stdout)?.[1] ?? '';

const everything = async (database: TestDatabase): Promise<string> => {
  const tables = await rows(database.ownerUrl, `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`);
  const all = await Promise.all(tables.map((table) => rows(database.ownerUrl, `SELECT t::text FROM "${String(table['table_name'])}" t`)));
  return JSON.stringify(all);
};

describe('an invite from the host', () => {
  it('stores one invite with the hash of its token, records it and prints the link once', async () => {
    const database = await installation();

    const run = await admin(database, ['invite', '--role', 'administrator', '--name', 'Jordan Example', '--email', 'jordan@example.test', 'Jordan.Example']);

    expect([run.code, run.stderr]).toEqual([0, '']);
    const token = tokenOf(run.stdout);
    expect(run.stdout.split('\n')).toContain(`${PUBLIC_URL}/invite#t=${token}`);
    expect(run.stdout.split(token)).toHaveLength(2);
    const [stored, ...others] = await invites(database);
    expect(others).toEqual([]);
    expect(stored).toMatchObject({ purpose: 'invite', user_id: null, login_name: 'jordan.example', display_name: 'Jordan Example', email: 'jordan@example.test', role: 'administrator', created_by: SYSTEM_ACTOR_ID, used_at: null, revoked_at: null });
    expect(stored?.['token_hash']).toEqual(createHash('sha256').update(token).digest());
    expect((stored?.['expires_at'] as Date).getTime() - (stored?.['created_at'] as Date).getTime()).toBe(24 * 60 * 60 * 1000);
    const [event, ...more] = await rows(database.ownerUrl, `SELECT * FROM audit_events WHERE action = 'user.invite'`);
    expect(more).toEqual([]);
    expect(event).toMatchObject({ actor_role: 'system', result: 'success' });
    expect(JSON.stringify(event)).toContain(String(stored?.['id']));
    for (const private_ of ['jordan', 'Jordan', token]) expect(JSON.stringify(event)).not.toContain(private_);
    expect(await everything(database)).not.toContain(token);
  });

  it('names the person after the sign-in name when no name is given', async () => {
    const database = await installation();

    expect((await invite(database, 'sam')).code).toBe(0);

    expect(await invites(database)).toMatchObject([{ display_name: 'sam', email: null }]);
  });

  it('refuses the name of an active account or an open invite, in any letter case', async () => {
    const database = await installation();
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, login_name, display_name, role) VALUES (gen_random_uuid(), 'local', 'a', 'ada', 'Ada', 'viewer')`);
    expect((await invite(database, 'sam')).code).toBe(0);
    const before = JSON.stringify(await invites(database));

    for (const [name, what] of [['ADA', 'already has'], ['Sam', 'still open']] as const) {
      const run = await invite(database, name);
      expect([run.code, run.stdout], name).toEqual([1, '']);
      expect(run.stderr).toContain(what);
    }
    expect(JSON.stringify(await invites(database))).toBe(before);
  });

  it('gives the name of an expired invite or a disabled account again, and leaves the account as it was', async () => {
    const database = await installation();
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, login_name, display_name, role, status) VALUES (gen_random_uuid(), 'local', 'a', 'ada', 'Ada', 'viewer', 'disabled')`);
    const account = JSON.stringify(await rows(database.ownerUrl, `SELECT * FROM users WHERE login_name = 'ada'`));
    expect((await invite(database, 'sam')).code).toBe(0);
    await rows(database.ownerUrl, `UPDATE user_invites SET created_at = now() - interval '25 hours', expires_at = now() - interval '1 hour'`);

    expect((await invite(database, 'sam')).code).toBe(0);
    expect((await invite(database, 'ada')).code).toBe(0);

    expect((await invites(database)).map((row) => [row['login_name'], row['revoked_at'] === null])).toEqual([['sam', false], ['sam', true], ['ada', true]]);
    expect(JSON.stringify(await rows(database.ownerUrl, `SELECT * FROM users WHERE login_name = 'ada'`))).toBe(account);
  });

  it('issues one invite when several runs ask for one name at once', async () => {
    const database = await installation();

    const runs = await Promise.all(['sam', 'SAM', 'Sam', 'sam'].map((name) => invite(database, name)));

    expect(runs.map((run) => run.code).sort()).toEqual([0, 1, 1, 1]);
    for (const run of runs.filter((one) => one.code === 1)) expect(run.stderr).toContain('still open');
    expect(await invites(database)).toHaveLength(1);
  });

  it('refuses arguments that do not fit, storing nothing', async () => {
    const database = await installation();
    const role = ['--role', 'viewer'];
    const cases: readonly (readonly [readonly string[], string])[] = [
      [['sam'], '--role'],
      [['--role', 'superuser', 'sam'], '--role'],
      [[...role], 'one sign-in name'],
      [[...role, 'sam', 'ada'], 'one sign-in name'],
      [[...role, 'ab'], 'a sign-in name'],
      [[...role, 'a'.repeat(65)], 'a sign-in name'],
      [[...role, 'sam smith'], 'a sign-in name'],
      [[...role, 'Kim'], 'a sign-in name'],
      [[...role, '--name', '', 'sam'], '--name'],
      [[...role, '--name', 'x'.repeat(201), 'sam'], '--name'],
      [[...role, '--name', 'Sam\nSmith', 'sam'], '--name'],
      [[...role, '--email', 'not-an-address', 'sam'], '--email'],
      [[...role, '--team', 'x', 'sam'], 'option'],
      [['sam', '--role'], 'option'],
    ];
    for (const [args, said] of cases) {
      const run = await admin(database, ['invite', ...args]);
      expect([run.code, run.stdout], JSON.stringify(args)).toEqual([2, '']);
      expect(run.stderr, JSON.stringify(args)).toContain(said);
      expect(run.stderr).toContain('usage: neburyx admin invite');
    }
    for (const args of [[], ['uninvite']]) {
      const run = await admin(database, args);
      expect([run.code, run.stderr]).toEqual([2, expect.stringContaining('neburyx admin invite --role')]);
    }
    expect(await invites(database)).toEqual([]);
  });

  it('refuses where no invite could be accepted, saying which setting', async () => {
    const database = await installation();
    const args = ['invite', '--role', 'viewer', 'sam'];
    const cases = [
      [NO_ADDRESS, TOTP_ENVIRONMENT, 'server.public_url'],
      [NO_KEY_SETTING, TOTP_ENVIRONMENT, 'auth.totp_key_env'],
      [USERS, {}, 'auth.totp_key_env'],
      [USERS, { [TOTP_KEY_ENV]: TOTP_KEY.slice(4) }, 'auth.totp_key_env'],
    ] as const;
    for (const [file, env, said] of cases) {
      const run = await admin(database, args, { file, env });
      expect([run.code, run.stdout], said).toEqual([1, '']);
      expect(run.stderr).toContain(said);
      expect(run.stderr).not.toContain(TOTP_KEY.slice(4));
    }
    expect(await invites(database)).toEqual([]);

    const local = await installation(NO_MODE);
    const unmoded = await admin(local, args, { file: NO_MODE });
    expect([unmoded.code, unmoded.stderr]).toEqual([1, expect.stringContaining('user_based')]);

    const single = await installation(SSO);
    const run = await admin(single, args, { file: SSO });
    expect([run.code, run.stderr]).toEqual([1, expect.stringContaining('user_based')]);
    expect(await invites(single)).toEqual([]);
  });

  it('leaves no invite and prints no link when the audit event cannot be written', async () => {
    const database = await installation();
    await rows(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM "${database.appRole}"`);

    const run = await invite(database, 'sam');

    expect([run.code, run.stdout]).toEqual([1, '']);
    expect(await invites(database)).toEqual([]);
  });
});
