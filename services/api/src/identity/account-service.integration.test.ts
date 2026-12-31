import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAccountService, lockSignInName } from '@neburyx/ee-auth';
import { createIdentityExtension } from '../testing/identity-build.js';
import { createSessionStore } from '@neburyx/ee-auth/testing';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCommandAuditStore } from '../audit/wiring.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { attempt, rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { SSO_SECRET_ENV, authBlockOf } from '../testing/sign-in-mapping.js';
import { uuidv7 } from './uuid.js';

const SEEDED = '00000000-0000-4000-9000-000000000001';
const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
/** A build with the shipped sign-in code, so the sign-in tables are migrated too. */
const SIGN_IN = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const folder = mkdtempSync(join(tmpdir(), 'account-service-'));
const file = join(folder, 'mapping.yaml');
writeFileSync(file, `auth: ${JSON.stringify(authBlockOf('sso'))}\nserver: {"public_url": "https://nbx.example"}\nsources: []\n`);

let postgres: TestPostgres;
let database: TestDatabase;
let pool: pg.Pool;
let audit: ReturnType<typeof createCommandAuditStore>;
let service: ReturnType<typeof createAccountService>;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  clearRegisteredExtension();
});

beforeEach(async () => {
  database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: file, ...SSO_SECRET_ENV }, SHIPPED, SIGN_IN);
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  pool = testPool(database.appUrl);
  audit = createCommandAuditStore({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined, onWriteRefused: () => undefined });
  service = createAccountService({ pool, writer: audit.sink, newId: uuidv7, mode: 'sso' });
  await account({ id: SEEDED, subject: 'local', role: 'administrator', name: 'Local user' });
  return async () => {
    await audit.close();
    await pool.end();
  };
});

interface Account {
  readonly id?: string;
  readonly issuer?: string;
  readonly subject?: string;
  readonly loginName?: string;
  readonly email?: string;
  readonly name?: string;
  readonly role?: string | null;
  readonly status?: 'active' | 'disabled';
  readonly breakGlass?: boolean;
}

async function account(given: Account = {}): Promise<string> {
  const id = given.id ?? randomUUID();
  await rows(
    database.ownerUrl,
    `INSERT INTO users (id, issuer, subject, login_name, email, display_name, role, status, break_glass, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '2026-01-02T03:04:05Z')`,
    [id, given.issuer ?? 'local', given.subject ?? id, given.loginName ?? null, given.email ?? null, given.name ?? 'Sample Person', given.role === undefined ? 'investigator' : given.role, given.status ?? 'active', given.breakGlass ?? false],
  );
  return id;
}

const systemEvent = (action: string, id: string) => ({ actor_id: '00000000-0000-4000-8000-000000000000', actor_role: 'system', action, result: 'success', resource_type: 'user', resource_ref: id, source_id: null, investigation_id: null, detail: null });

const lockWaiterCount = async (): Promise<number> => (await rows(database.adminUrl, `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).length;

/** Runs the work while another connection holds what the statement locks, starting the next only when the one before waits, then changes what it likes and commits. */
async function queued<Result>(held: string | ((holder: pg.PoolClient) => Promise<unknown>), work: readonly (() => Promise<Result>)[], meanwhile: (holder: pg.PoolClient) => Promise<unknown> = () => Promise.resolve()): Promise<readonly Result[]> {
  const admin = testPool(database.adminUrl);
  const holder = await admin.connect();
  const started: Promise<Result>[] = [];
  try {
    await holder.query('BEGIN');
    await (typeof held === 'string' ? lockSignInName(holder, held) : held(holder));
    for (const one of work) {
      const running = one();
      started.push(running);
      const endedEarly = running.then(() => {
        throw new Error('the work finished without waiting for the lock');
      });
      await Promise.race([vi.waitFor(async () => expect(await lockWaiterCount()).toBe(started.length), { timeout: 10_000 }), endedEarly]);
    }
    await meanwhile(holder);
    await holder.query('COMMIT');
  } finally {
    holder.release(true);
    await admin.end();
    await Promise.allSettled(started);
  }
  return Promise.all(started);
}

const sso = (given: Account = {}): Promise<string> => account({ issuer: 'https://idp.example.test', ...given });

const userOf = async (id: string): Promise<Record<string, unknown>> => (await rows(database.ownerUrl, 'SELECT * FROM users WHERE id = $1', [id]))[0] ?? {};
const statusOf = async (id: string): Promise<unknown> => (await userOf(id))['status'];
const events = (): Promise<readonly Record<string, unknown>[]> => rows(database.ownerUrl, `SELECT * FROM audit_events WHERE action LIKE 'user.%' ORDER BY at, action`);

describe('disabling an account', () => {
  it.each([
    ['a local account by its sign-in name in any letter case', () => account({ loginName: 'sample.person' }), () => ({ by: 'name' as const, value: 'Sample.PERSON' })],
    ['an SSO account by its email address in any letter case', () => sso({ email: 'Sample@example.test' }), () => ({ by: 'email' as const, value: 'sample@EXAMPLE.test' })],
    ['any account by its id', () => sso(), (id: string) => ({ by: 'id' as const, value: id.toUpperCase() })],
  ])('disables %s, changing nothing else, and records it', async (_name, make, selector) => {
    const id = await make();
    const before = await userOf(id);

    expect(await service.disable(selector(id))).toEqual({ kind: 'done', id });

    const after = await userOf(id);
    // the version a console page saves against rises with the status
    expect(after).toEqual({ ...before, status: 'disabled', account_version: Number(before['account_version']) + 1, updated_at: after['updated_at'] });
    expect(after['updated_at']).not.toEqual(before['updated_at']);
    const recorded = await events();
    expect(recorded).toEqual([expect.objectContaining(systemEvent('user.disable', id))]);
    expect(recorded[0]?.['at']).toBeInstanceOf(Date);
    expect(recorded[0]?.['trace_id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(recorded)).not.toMatch(/sample|example\.test/i);
  });

  it('leaves the account active when its event cannot be written', async () => {
    const id = await account({ loginName: 'sample.person' });
    await attempt(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM ${database.appRole}`);

    await expect(service.disable({ by: 'id', value: id })).rejects.toThrow();

    expect(await statusOf(id)).toBe('active');
  });

  it.each([
    ['no account has the name', { by: 'name' as const, value: 'nobody' }, 'not-found'],
    ['no account has the id', { by: 'id' as const, value: '00000000-0000-4000-9000-00000000ffff' }, 'not-found'],
    ['the id is not one', { by: 'id' as const, value: 'sample' }, 'not-found'],
    ['no SSO account has the address', { by: 'email' as const, value: 'local@example.test' }, 'not-found'],
    ['the account is already disabled', { by: 'name' as const, value: 'gone.person' }, 'unchanged'],
    ['the account is the break-glass one', { by: 'name' as const, value: 'break.glass' }, 'break-glass'],
    ['the account is the built-in local user', { by: 'id' as const, value: SEEDED }, 'seeded'],
  ])('changes and records nothing when %s', async (_name, selector, kind) => {
    await account({ loginName: 'gone.person', status: 'disabled' });
    await account({ loginName: 'gone.person', status: 'disabled' });
    await account({ loginName: 'break.glass', role: 'administrator', breakGlass: true });
    await account({ loginName: 'local.person', email: 'local@example.test' });
    const before = await rows(database.ownerUrl, 'SELECT * FROM users ORDER BY id');

    expect(await service.disable(selector)).toEqual({ kind });

    expect(await rows(database.ownerUrl, 'SELECT * FROM users ORDER BY id')).toEqual(before);
    expect(await events()).toEqual([]);
  });

  it('chooses none of several SSO accounts of one address, an active and a disabled one among them', async () => {
    const active = await sso({ email: 'shared@example.test', name: 'First Sample' });
    const disabled = await sso({ email: 'Shared@example.test', name: 'Second Sample', status: 'disabled' });

    const outcome = await service.disable({ by: 'email', value: 'shared@example.test' });

    expect(outcome).toEqual({ kind: 'ambiguous', candidates: expect.arrayContaining([expect.objectContaining({ id: active, displayName: 'First Sample', status: 'active' }), expect.objectContaining({ id: disabled, displayName: 'Second Sample', status: 'disabled' })]) });
    expect(await statusOf(active)).toBe('active');
    expect(await events()).toEqual([]);
  });
});

describe('the lock of a sign-in name', () => {
  it.each([
    ['by the name itself', () => ({ by: 'name' as const, value: 'Sample.Person' })],
    ['by the id of its account', (id: string) => ({ by: 'id' as const, value: id })],
  ])('is waited for before an account named %s is read and changed', async (_name, selector) => {
    const id = await account({ loginName: 'sample.person' });

    const [outcome] = await queued('sample.person', [() => service.disable(selector(id))], async (holder) => {
      expect(await statusOf(id)).toBe('active');
      await holder.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [id]);
    });

    expect(outcome).toEqual({ kind: 'unchanged' });
    expect(await events()).toEqual([]);
  });
});

describe('a change made while the command waits', () => {
  it.each([
    ['the account is removed', 'DELETE FROM users WHERE id = $1', { kind: 'not-found' }],
    ['the account is made the break-glass one', 'UPDATE users SET break_glass = true WHERE id = $1', { kind: 'break-glass' }],
  ])('is what the command acts on when %s', async (_name, statement, expected) => {
    const id = await account();

    const [outcome] = await queued((holder) => holder.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id]), [() => service.disable({ by: 'id', value: id })], (holder) => holder.query(statement, [id]));

    expect(outcome).toEqual(expected);
    expect(await events()).toEqual([]);
  });

  it('stamps the account with the time of its change, not of the command\'s start', async () => {
    const id = await account({ loginName: 'sample.person' });
    let released: Date | undefined;

    await queued('sample.person', [() => service.disable({ by: 'id', value: id })], async (holder) => {
      released = (await holder.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]?.now;
    });

    expect(released).toBeDefined();
    expect((await userOf(id))['updated_at']).toEqual(expect.any(Date));
    expect(Number((await userOf(id))['updated_at'])).toBeGreaterThanOrEqual(Number(released));
  });
});

describe('what a disable ends', () => {
  const sessionOf = (userId: string) =>
    rows(database.ownerUrl, `INSERT INTO sessions (id, user_id, created_at, last_seen_at, idle_expires_at, expires_at) VALUES (sha256(gen_random_uuid()::text::bytea), $1, now(), now(), now() + interval '1 hour', now() + interval '8 hours')`, [userId]);
  const credentialsOf = (userId: string) =>
    rows(database.ownerUrl, `INSERT INTO local_credentials (user_id, password_hash, totp_secret, password_changed_at) VALUES ($1, 'synthetic', '\\x00', now())`, [userId]);
  const linkOf = (userId: string, purpose: 'password_reset' | 'mfa_reset') =>
    rows(
      database.ownerUrl,
      `INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), $2, $1, sha256(gen_random_uuid()::text::bytea), '00000000-0000-4000-8000-000000000000', now(), now() + interval '1 day')`,
      [userId, purpose],
    );
  /** What is still usable of each account, and the version its credentials are at. */
  const held = async (userId: string) => ({
    sessions: (await rows(database.ownerUrl, 'SELECT 1 FROM sessions WHERE user_id = $1 AND revoked_at IS NULL', [userId])).length,
    links: (await rows(database.ownerUrl, 'SELECT 1 FROM user_invites WHERE user_id = $1 AND revoked_at IS NULL', [userId])).length,
    version: (await rows(database.ownerUrl, 'SELECT credential_version FROM local_credentials WHERE user_id = $1', [userId]))[0]?.['credential_version'],
  });

  async function signedIn(purpose: 'password_reset' | 'mfa_reset'): Promise<string> {
    const id = await account();
    await sessionOf(id);
    await sessionOf(id);
    await credentialsOf(id);
    await linkOf(id, purpose);
    return id;
  }

  const UNTOUCHED = { sessions: 2, links: 1, version: 1 };
  const ENDED = { sessions: 0, links: 0, version: 2 };

  it.each(['password_reset', 'mfa_reset'] as const)('is every session, the credential version and an outstanding %s link of that account only', async (purpose) => {
    const id = await signedIn(purpose);
    const other = await signedIn(purpose);

    expect(await service.disable({ by: 'id', value: id })).toEqual({ kind: 'done', id });

    expect(await held(id)).toEqual(ENDED);
    expect(await held(other)).toEqual(UNTOUCHED);
    expect((await events()).map((event) => event['action'])).toEqual(['user.disable']);

    expect(await service.enable({ by: 'id', value: id })).toEqual({ kind: 'done', id });
    expect(await held(id)).toEqual(ENDED);
  });

  it('ends the session of an account that has no credentials, for good', async () => {
    const id = await sso();
    await sessionOf(id);

    expect(await service.disable({ by: 'id', value: id })).toEqual({ kind: 'done', id });
    expect((await held(id)).sessions).toBe(0);
    expect(await service.enable({ by: 'id', value: id })).toEqual({ kind: 'done', id });
    expect((await held(id)).sessions).toBe(0);
  });

  const sessionsOfApp = (of: pg.Pool) => createSessionStore({ pool: of, limits: { absoluteMs: 3_600_000, idleMs: 600_000 } });
  const onPersonRow = (id: string) => (holder: pg.PoolClient) => holder.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id]);

  it('sweeps up a session whose issue was first in line', async () => {
    const id = await sso();
    const sessions = sessionsOfApp(pool);

    const outcomes = await queued<unknown>(onPersonRow(id), [() => sessions.issue(id), () => service.disable({ by: 'id', value: id })]);

    expect(outcomes).toEqual([expect.any(String), { kind: 'done', id }]);
    expect(await sessions.lookup(String(outcomes[0]))).toBeUndefined();
    expect(await rows(database.ownerUrl, 'SELECT 1 FROM sessions WHERE user_id = $1 AND revoked_at IS NOT NULL', [id])).toHaveLength(1);
  });

  it('gives no session to an issue that was behind it in line', async () => {
    const id = await sso();

    const outcomes = await queued<unknown>(onPersonRow(id), [() => service.disable({ by: 'id', value: id }), () => sessionsOfApp(pool).issue(id)]);

    expect(outcomes).toEqual([{ kind: 'done', id }, undefined]);
    expect(await rows(database.ownerUrl, 'SELECT 1 FROM sessions WHERE user_id = $1', [id])).toEqual([]);
  });

  it.each(['UPDATE ON sessions', 'UPDATE ON local_credentials', 'UPDATE ON user_invites', 'EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb)'])('changes nothing when the database refuses the %s', async (privilege) => {
    const id = await signedIn('password_reset');
    await attempt(database.ownerUrl, `REVOKE ${privilege} FROM ${database.appRole}`);

    await expect(service.disable({ by: 'id', value: id })).rejects.toThrow();

    expect(await statusOf(id)).toBe('active');
    expect(await held(id)).toEqual(UNTOUCHED);
    expect(await events()).toEqual([]);
  });
});

describe('the open invite of a sign-in name', () => {
  const invite = async (loginName: string, state: 'open' | 'used' | 'revoked' | 'expired' = 'open'): Promise<string> => {
    const [row] = await rows(
      database.ownerUrl,
      `INSERT INTO user_invites (id, purpose, login_name, display_name, role, token_hash, created_by, created_at, expires_at, used_at, revoked_at)
       VALUES (gen_random_uuid(), 'invite', $1, 'Sample Person', 'investigator', sha256(gen_random_uuid()::text::bytea), '00000000-0000-4000-8000-000000000000', now() - interval '2 days', now() + $2::interval, $3, $4) RETURNING id`,
      [loginName, state === 'expired' ? '-1 hour' : '1 day', state === 'used' ? new Date() : null, state === 'revoked' ? new Date() : null],
    );
    return String(row?.['id']);
  };
  const revokedAt = async (id: string): Promise<unknown> => (await rows(database.ownerUrl, 'SELECT revoked_at FROM user_invites WHERE id = $1', [id]))[0]?.['revoked_at'];
  const inviteEvent = (id: string) => ({ ...systemEvent('user.invite.revoke', id), resource_type: 'user_invite' });
  const disable = () => service.disable({ by: 'name', value: 'Sample.Person' });

  it.each([0, 1, 2])('is revoked and recorded when %i disabled accounts and no active one have the name', async (accounts) => {
    for (let made = 0; made < accounts; made += 1) await account({ loginName: 'sample.person', status: 'disabled' });
    const id = await invite('sample.person');

    expect(await disable()).toEqual({ kind: 'invite-revoked', inviteId: id });

    expect(await revokedAt(id)).toBeInstanceOf(Date);
    expect(await events()).toEqual([expect.objectContaining(inviteEvent(id))]);
  });

  it('is revoked with the disabling of the active account of its name, both recorded', async () => {
    const accountId = await account({ loginName: 'sample.person' });
    const id = await invite('sample.person');
    const unrelated = await invite('other.person');

    expect(await service.disable({ by: 'id', value: accountId })).toEqual({ kind: 'done', id: accountId, inviteId: id });

    expect(await revokedAt(id)).toBeInstanceOf(Date);
    expect(await revokedAt(unrelated)).toBeNull();

    expect(await statusOf(accountId)).toBe('disabled');
    expect(await events()).toEqual(expect.arrayContaining([expect.objectContaining(systemEvent('user.disable', accountId)), expect.objectContaining(inviteEvent(id))]));
    expect(await events()).toHaveLength(2);
  });

  it.each([
    ['the last active Administrator', { role: 'administrator' }, 'last-administrator'],
    ['the break-glass account', { role: 'administrator', breakGlass: true }, 'break-glass'],
  ] as const)('stays with the account of its name that is %s', async (_name, given, kind) => {
    const accountId = await account({ loginName: 'sample.person', ...given });
    const id = await invite('sample.person');

    expect(await disable()).toEqual({ kind });

    expect([await statusOf(accountId), await revokedAt(id)]).toEqual(['active', null]);
    expect(await events()).toEqual([]);
  });

  it.each(['used', 'expired'] as const)('is not revoked once %s, and the command is refused as with no invite', async (state) => {
    const id = await invite('sample.person', state);

    expect(await disable()).toEqual({ kind: 'not-found' });

    expect(await revokedAt(id)).toBeNull();
    expect(await events()).toEqual([]);
  });
});

describe('the last active Administrator', () => {
  const administrator = (given: Account = {}): Promise<string> => account({ role: 'administrator', ...given });

  it('stays active, whatever else is an Administrator only in name', async () => {
    const only = await administrator({ loginName: 'only.admin' });
    await administrator({ status: 'disabled' });
    await account({ role: 'viewer' });
    await account({ role: null });

    expect(await service.disable({ by: 'id', value: only })).toEqual({ kind: 'last-administrator' });

    expect(await statusOf(only)).toBe('active');
    expect(await events()).toEqual([]);
  });

  it('is disabled when the break-glass account remains, which is itself refused as break-glass when it is the only one', async () => {
    const breakGlass = await administrator({ breakGlass: true });
    const other = await administrator();

    expect(await service.disable({ by: 'id', value: other })).toEqual({ kind: 'done', id: other });
    expect(await service.disable({ by: 'id', value: breakGlass })).toEqual({ kind: 'break-glass' });
  });

  it('keeps one of two where the database reads a snapshot for a whole transaction by default', async () => {
    const pair = [await administrator(), await administrator()];
    await rows(database.adminUrl, `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET default_transaction_isolation = ''repeatable read''', current_database()); END $$`);
    const fresh = testPool(database.appUrl);
    const isolated = createAccountService({ pool: fresh, writer: audit.sink, newId: uuidv7, mode: 'sso' });
    try {
      const outcomes = await queued(
        (holder) => holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['active-administrators'])]),
        pair.map((id) => () => isolated.disable({ by: 'id', value: id })),
      );

      expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['done', 'last-administrator']);
      expect(await rows(database.ownerUrl, `SELECT id FROM users WHERE id = ANY($1) AND status = 'active'`, [pair])).toHaveLength(1);
      expect(await events()).toHaveLength(1);
    } finally {
      await fresh.end();
    }
  });

  it('does not count, in user-based mode, an emergency or provider account left from another setup', async () => {
    const userBased = createAccountService({ pool, writer: audit.sink, newId: uuidv7, mode: 'user_based' });
    const only = await administrator({ loginName: 'only.admin' });
    const provider = await sso({ role: 'administrator' });
    await administrator({ breakGlass: true });

    expect(await userBased.disable({ by: 'id', value: only })).toEqual({ kind: 'last-administrator' });
    expect(await statusOf(only)).toBe('active');
    expect(await events()).toEqual([]);

    // the leftover account is no Administrator here, so nothing keeps it
    expect(await userBased.disable({ by: 'id', value: provider })).toEqual({ kind: 'done', id: provider });
  });

  it('lets an account of another role be disabled when there is one Administrator', async () => {
    await administrator();
    const viewer = await account({ role: 'viewer' });

    expect(await service.disable({ by: 'id', value: viewer })).toEqual({ kind: 'done', id: viewer });
  });

  it('keeps one of two disabled at the same moment', async () => {
    for (let round = 0; round < 10; round += 1) {
      const pair = [await administrator(), await administrator()];

      const outcomes = await Promise.all(pair.map((id) => service.disable({ by: 'id', value: id })));

      expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['done', 'last-administrator']);
      const active = await rows(database.ownerUrl, `SELECT id FROM users WHERE id = ANY($1) AND status = 'active'`, [pair]);
      expect(active).toHaveLength(1);
      await rows(database.ownerUrl, `UPDATE users SET status = 'disabled' WHERE id = ANY($1)`, [pair]);
    }
    expect(await events()).toHaveLength(10);
  });
});

describe('enabling an account', () => {
  it.each([
    ['local', () => account({ loginName: 'sample.person', status: 'disabled' })],
    ['SSO', () => sso({ status: 'disabled' })],
  ])('gives a disabled %s account back as it was, and records it', async (_mode, make) => {
    const id = await make();
    const before = await userOf(id);

    expect(await service.enable({ by: 'id', value: id })).toEqual({ kind: 'done', id });

    const after = await userOf(id);
    // the version a console page saves against rises with the status
    expect(after).toEqual({ ...before, status: 'active', account_version: Number(before['account_version']) + 1, updated_at: after['updated_at'] });
    const recorded = await events();
    expect(recorded).toEqual([expect.objectContaining(systemEvent('user.enable', id))]);
    expect(recorded[0]?.['at']).toBeInstanceOf(Date);
    expect(recorded[0]?.['trace_id']).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('leaves the account disabled when its event cannot be written', async () => {
    const id = await account({ status: 'disabled' });
    const before = await userOf(id);
    await attempt(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM ${database.appRole}`);

    await expect(service.enable({ by: 'id', value: id })).rejects.toThrow();

    expect(await userOf(id)).toEqual(before);
    expect(await events()).toEqual([]);
  });

  it('refuses an account whose sign-in name another active account holds', async () => {
    const old = await account({ loginName: 'sample.person', status: 'disabled' });
    await account({ loginName: 'sample.person' });

    expect(await service.enable({ by: 'id', value: old })).toEqual({ kind: 'name-taken' });
    expect(await service.enable({ by: 'name', value: 'sample.person' })).toEqual({ kind: 'unchanged' });
    expect(await statusOf(old)).toBe('disabled');
    expect(await events()).toEqual([]);
  });

  const inviteOf = (loginName: string, state: 'open' | 'used' | 'revoked' | 'expired') =>
    rows(
      database.ownerUrl,
      `INSERT INTO user_invites (id, purpose, login_name, display_name, role, token_hash, created_by, created_at, expires_at, used_at, revoked_at)
       VALUES (gen_random_uuid(), 'invite', $1, 'Sample Person', 'investigator', sha256(gen_random_uuid()::text::bytea), '00000000-0000-4000-8000-000000000000', now() - interval '2 days', now() + $2::interval, $3, $4)`,
      [loginName, state === 'expired' ? '-1 hour' : '1 day', state === 'used' ? new Date() : null, state === 'revoked' ? new Date() : null],
    );

  it.each([
    ['its sign-in name', () => ({ by: 'name' as const, value: 'Sample.Person' })],
    ['its id', (id: string) => ({ by: 'id' as const, value: id })],
  ])('refuses an account whose sign-in name an open invite holds, named by %s', async (_name, selector) => {
    const id = await account({ loginName: 'sample.person', status: 'disabled' });
    await inviteOf('sample.person', 'open');

    expect(await service.enable(selector(id))).toEqual({ kind: 'name-invited' });
    expect(await statusOf(id)).toBe('disabled');
    expect(await events()).toEqual([]);
  });

  it.each(['used', 'revoked', 'expired'] as const)('is not stopped by a %s invite of the name', async (state) => {
    const id = await account({ loginName: 'sample.person', status: 'disabled' });
    await inviteOf('sample.person', state);

    expect(await service.enable({ by: 'id', value: id })).toEqual({ kind: 'done', id });
  });

  it('asks which of several disabled accounts of one sign-in name is meant, with when each last changed', async () => {
    const first = await account({ loginName: 'sample.person', status: 'disabled', name: 'First Sample' });
    const second = await account({ loginName: 'sample.person', status: 'disabled', name: 'Second Sample' });

    const outcome = await service.enable({ by: 'name', value: 'sample.person' });

    const lastChanged = new Date('2026-01-02T03:04:05Z');
    expect(outcome).toEqual({ kind: 'ambiguous', candidates: expect.arrayContaining([{ id: first, displayName: 'First Sample', status: 'disabled', lastChanged }, { id: second, displayName: 'Second Sample', status: 'disabled', lastChanged }]) });
    expect(await events()).toEqual([]);
  });

  it('leaves one active of two accounts of one name enabled at once', async () => {
    for (let round = 0; round < 10; round += 1) {
      const loginName = `person.${round}`;
      const pair = [await account({ loginName, status: 'disabled' }), await account({ loginName, status: 'disabled' })];

      const outcomes = await Promise.all(pair.map((id) => service.enable({ by: 'id', value: id })));

      expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['done', 'name-taken']);
    }
  });

  it.each([
    ['disable', 'enable', ['done', 'done'], 'active', ['user.disable', 'user.enable']],
    ['enable', 'disable', ['unchanged', 'done'], 'disabled', ['user.disable']],
  ] as const)('runs a %s and then an %s of one account one after the other', async (first, second, kinds, status, actions) => {
    const id = await account({ loginName: 'sample.person' });

    const outcomes = await queued('sample.person', [() => service[first]({ by: 'id', value: id }), () => service[second]({ by: 'id', value: id })]);

    expect(outcomes.map((outcome) => outcome.kind)).toEqual(kinds);
    expect(await statusOf(id)).toBe(status);
    expect((await events()).map((event) => event['action'])).toEqual(actions);
  });
});
