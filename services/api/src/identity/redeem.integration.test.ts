import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openedInviteSchema, type OpenedInvite } from '@neburyx/contracts';
import { createIdentityExtension } from '@neburyx/ee-auth';
import { acceptInvite, createHashingQueue, loadCommonPasswords, openSecret, totpCode, totpStepAt, type Caller, type Redemption } from '@neburyx/ee-auth/testing';
import { pino } from 'pino';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runExtensionCommand } from '../profile/extension-command.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase } from '../testing/postgres.js';
import { authBlockOf, SSO_SECRET_ENV } from '../testing/sign-in-mapping.js';
import { startApi, stopApi } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, TOTP_KEY, USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const ORIGIN = 'http://localhost:8080';
const HOST = 'localhost:8080';
const PATH = '/v1/auth/local/links/redeem';
const PASSWORD = 'a synthetic phrase of some length';
const BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const folder = mkdtempSync(join(tmpdir(), 'redeem-'));

let postgres: Awaited<ReturnType<typeof startPostgres>>;
beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  clearRegisteredExtension();
});

function mappingFile(name: string, auth: Record<string, unknown>): string {
  const path = join(folder, `${name}.yaml`);
  writeFileSync(path, stringify({ auth, server: { public_url: ORIGIN }, sources: [] }));
  return path;
}

const USERS = mappingFile('users', { ...USER_BASED, organization: 'Example & Co' });
const SSO = mappingFile('sso', authBlockOf('sso'));

async function running(file = USERS) {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: file }, SHIPPED, BUILD);
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  let logged = '';
  const logger = pino({ level: 'trace' }, { write: (line: string) => (logged += line) });
  const env = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...TOTP_ENVIRONMENT, ...SSO_SECRET_ENV };
  const { result, stderr } = await startApi(env, undefined, { ...BUILD, logger });
  if (result.exitCode !== 0) throw new Error(stderr);
  const { app } = result;

  const invite = async (name: string, role = 'investigator'): Promise<string> => {
    let out = '';
    const io = { stdout: { write: (text: string) => (out += text) }, stderr: { write: (text: string) => (out += text) } };
    const code = await runExtensionCommand(['admin', 'invite', '--role', role, name], env, io, BUILD.extensionLoader);
    const token = /#t=([A-Za-z0-9_-]{43})$/m.exec(out)?.[1];
    if (code !== 0 || token === undefined) throw new Error(out);
    return token;
  };

  /** A browser that has asked for the sign-in facts, so it holds the pre-session cookie and its proof. */
  const browser = async () => {
    const facts = await app.inject({ url: '/v1/auth/sign-in', headers: { host: HOST, 'x-neburyx-proof-request': '1' } });
    const cookie = String(facts.headers['set-cookie']).split(';')[0] ?? '';
    const headers = { host: HOST, origin: ORIGIN, cookie, 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) };
    return { headers, post: (payload: unknown, more: Record<string, string> = {}) => app.inject({ method: 'POST', url: PATH, headers: { ...headers, ...more }, payload: payload as object }) };
  };

  /** Every row of every table, as text. */
  const everything = async (): Promise<string> => {
    const tables = await rows(database.ownerUrl, `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`);
    return JSON.stringify(await Promise.all(tables.map((table) => rows(database.ownerUrl, `SELECT t::text FROM "${String(table['table_name'])}" t`))));
  };

  const stored = async () => ({
    users: await rows(database.ownerUrl, `SELECT * FROM users WHERE issuer = 'local' AND login_name IS NOT NULL ORDER BY created_at`),
    credentials: await rows(database.ownerUrl, 'SELECT * FROM local_credentials'),
    invites: await rows(database.ownerUrl, 'SELECT * FROM user_invites ORDER BY created_at, id'),
    events: await rows(database.ownerUrl, `SELECT * FROM audit_events WHERE action = 'user.invite.redeem'`),
  });

  return { app, database, invite, browser, stored, everything, logged: () => logged, close: () => stopApi(result) };
}

function fromBase32(text: string): Buffer {
  const bits = [...text].map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

const codeOf = (opened: OpenedInvite, offset = 0): string => totpCode(fromBase32(opened.authenticator.key), totpStepAt(new Date()) + offset);
const wrongCode = (opened: OpenedInvite): string => {
  const taken = new Set([-2, -1, 0, 1, 2].map((offset) => codeOf(opened, offset)));
  return Array.from({ length: 10 }, (_, digit) => String(digit).repeat(6)).find((code) => !taken.has(code)) ?? '';
};
const finishing = (token: string, opened: OpenedInvite, more: Record<string, string> = {}) => ({ token, password: PASSWORD, code: codeOf(opened), ticket: opened.ticket, ...more });
const answerOf = (response: { statusCode: number; json: () => unknown }) => {
  const { error } = response.json() as { error: { code: string; details?: { reason?: string } } };
  return [response.statusCode, error.code, ...(error.details?.reason === undefined ? [] : [error.details.reason])];
};

describe('a live invite', () => {
  it('is opened for a key that nothing stores, then makes one account, once, with no session', async () => {
    const api = await running();
    const token = await api.invite('jordan.example', 'viewer');
    const person = await api.browser();

    const open = await person.post({ token });
    expect(open.statusCode, open.body).toBe(200);
    expect(open.headers['cache-control']).toBe('no-store');
    const opened = openedInviteSchema.parse(open.json());
    expect(opened.role).toBe('viewer');
    expect(opened.issuer).toBeUndefined();
    const label = encodeURIComponent('Neburyx (Example & Co)');
    expect(opened.authenticator.uri).toBe(`otpauth://totp/${label}:jordan.example?secret=${opened.authenticator.key}&issuer=${label}&algorithm=SHA1&digits=6&period=30`);
    expect((await api.stored()).users).toEqual([]);

    const step = totpStepAt(new Date());
    const finish = await person.post(finishing(token, opened));
    expect([finish.statusCode, finish.body, finish.headers['set-cookie']]).toEqual([204, '', undefined]);

    const { users, credentials, invites, events } = await api.stored();
    expect(users).toMatchObject([{ login_name: 'jordan.example', display_name: 'jordan.example', role: 'viewer', status: 'active', break_glass: false }]);
    const userId = String(users[0]?.['id']);
    expect(users[0]?.['subject']).toBe(userId);
    expect(credentials).toMatchObject([{ user_id: userId, failed_attempts: 0, locked_until: null, credential_version: 1 }]);
    expect(String(credentials[0]?.['password_hash'])).toMatch(/^\$argon2id\$v=19\$m=19456,t=2,p=1\$/);
    expect(Math.abs(Number(credentials[0]?.['totp_last_step']) - step)).toBeLessThanOrEqual(1);
    expect(credentials[0]?.['totp_secret']).not.toEqual(fromBase32(opened.authenticator.key));
    expect(invites[0]?.['used_at']).not.toBeNull();
    expect(events).toMatchObject([{ actor_role: 'viewer', result: 'success' }]);
    expect(JSON.stringify(events)).toContain(userId);
    expect(JSON.stringify(events)).toContain(String(invites[0]?.['id']));

    const issued = await rows(api.database.ownerUrl, `SELECT actor_id, resource_ref FROM audit_events WHERE action = 'user.invite'`);
    expect(issued).toMatchObject([{ resource_ref: String(invites[0]?.['id']) }]);
    expect(events[0]?.['resource_ref']).toBe(issued[0]?.['resource_ref']);

    const held = await api.everything();
    for (const secret of [token, PASSWORD, opened.authenticator.key, opened.ticket, fromBase32(opened.authenticator.key).toString('hex')]) {
      expect(held).not.toContain(secret);
      expect(api.logged()).not.toContain(secret);
    }
    expect(answerOf(await person.post({ token }))).toEqual([404, 'NOT_FOUND']);
    expect(answerOf(await person.post(finishing(token, opened)))).toEqual([404, 'NOT_FOUND']);
    await api.close();
  });

  it('gives each opening its own key, and names the person who issued it', async () => {
    const api = await running();
    const token = await api.invite('sam');
    await rows(api.database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ('0198c0de-0000-7000-8000-00000000000a', 'local', 'ada', 'Ada', 'administrator')`);
    await rows(api.database.ownerUrl, `UPDATE user_invites SET created_by = '0198c0de-0000-7000-8000-00000000000a'`);
    const person = await api.browser();

    const first = openedInviteSchema.parse((await person.post({ token })).json());
    const second = openedInviteSchema.parse((await person.post({ token })).json());

    expect(first.issuer).toEqual({ name: 'Ada', role: 'administrator' });
    expect(second.authenticator.key).not.toBe(first.authenticator.key);
    expect((await person.post(finishing(token, first))).statusCode).toBe(204);
    await api.close();
  });
});

describe('a link that cannot be used', () => {
  it('is answered the same whatever is wrong with it, and writes nothing', async () => {
    const api = await running();
    const expired = await api.invite('expired');
    const revoked = await api.invite('revoked');
    const reset = await api.invite('reset');
    await rows(api.database.ownerUrl, `UPDATE user_invites SET expires_at = now() - interval '1 second' WHERE login_name = 'expired'`);
    await rows(api.database.ownerUrl, `UPDATE user_invites SET revoked_at = now() WHERE login_name = 'revoked'`);
    await rows(api.database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ('0198c0de-0000-7000-8000-00000000000a', 'local', 'ada', 'Ada', 'administrator')`);
    await rows(api.database.ownerUrl, `UPDATE user_invites SET purpose = 'password_reset', user_id = '0198c0de-0000-7000-8000-00000000000a' WHERE login_name = 'reset'`);
    const person = await api.browser();
    const before = JSON.stringify(await api.stored());

    const answers = new Set<string>();
    for (const token of ['A'.repeat(43), expired, revoked, reset]) {
      const response = await person.post({ token });
      const { error } = response.json() as { error: Record<string, unknown> };
      delete error['traceId'];
      answers.add(JSON.stringify([response.statusCode, error]));
    }

    expect([...answers]).toEqual([JSON.stringify([404, { code: 'NOT_FOUND', message: 'Not found.', retryable: false }])]);
    expect(JSON.stringify(await api.stored())).toBe(before);
    await api.close();
  });

  it('is every link where accounts are not kept here', async () => {
    const api = await running(SSO);
    const person = await api.browser();

    expect(answerOf(await person.post({ token: 'A'.repeat(43) }))).toEqual([404, 'NOT_FOUND']);
    await api.close();
  });
});

describe('a call that is refused', () => {
  it('needs the pre-session cookie, its proof and this origin before anything is looked at', async () => {
    const api = await running();
    const token = await api.invite('sam');
    const person = await api.browser();
    const other = await api.browser();

    const refused: readonly Record<string, string>[] = [{ cookie: '' }, { 'x-neburyx-proof': '' }, { 'x-neburyx-proof': other.headers['x-neburyx-proof'] }, { origin: 'https://evil.example' }, { host: 'evil.example' }];
    for (const headers of refused) {
      expect((await person.post({ token }, headers)).statusCode, JSON.stringify(headers)).toBe(403);
    }
    expect((await api.stored()).invites[0]?.['used_at']).toBeNull();
    await api.close();
  });

  it('takes one of the two forms only, within the size limits', async () => {
    const api = await running();
    const token = await api.invite('sam');
    const person = await api.browser();
    const whole = { token, password: PASSWORD, code: '123456', ticket: 'x' };

    const bodies: readonly unknown[] = [
      {},
      { token: token.slice(1) },
      { token: `${token}A` },
      { token, password: PASSWORD },
      { token, password: PASSWORD, code: '123456' },
      { ...whole, code: '12345' },
      { ...whole, code: 'abcdef' },
      { ...whole, ticket: 'x'.repeat(513) },
      { ...whole, role: 'administrator' },
      { token, login_name: 'ada' },
      { ...whole, password: 'p'.repeat(9000) },
    ];
    for (const body of bodies) expect(answerOf(await person.post(body)), JSON.stringify(body).slice(0, 80)).toEqual([400, 'INVALID_REQUEST']);
    await api.close();
  });

  it('says what to change and leaves the link usable', async () => {
    const api = await running();
    const token = await api.invite('sam');
    const otherToken = await api.invite('ada');
    const person = await api.browser();
    const elsewhere = await api.browser();
    const opened = openedInviteSchema.parse((await person.post({ token })).json());
    const ofOtherInvite = openedInviteSchema.parse((await person.post({ token: otherToken })).json());
    const ofOtherBrowser = openedInviteSchema.parse((await elsewhere.post({ token })).json());
    const listed = [...loadCommonPasswords()][0] ?? '';
    const altered = `${opened.ticket.slice(0, -4)}${opened.ticket.endsWith('AAAA') ? 'BBBB' : 'AAAA'}`;

    const cases = [
      [{ password: 'elevenchars' }, 'password-too-short'],
      [{ password: 'p'.repeat(129) }, 'password-too-long'],
      [{ password: listed.toUpperCase() }, 'password-too-common'],
      [{ code: wrongCode(opened) }, 'code-not-correct'],
      [{ ticket: altered }, 'enrolment-expired'],
      [{ ticket: ofOtherInvite.ticket }, 'enrolment-expired'],
      [{ ticket: ofOtherBrowser.ticket }, 'enrolment-expired'],
    ] as const;
    for (const [change, reason] of cases) expect(answerOf(await person.post(finishing(token, opened, change))), reason).toEqual([400, 'INVALID_REQUEST', reason]);
    expect((await person.post(finishing('A'.repeat(43), opened))).statusCode).toBe(404);
    for (const secret of [token, PASSWORD, 'elevenchars', opened.authenticator.key, opened.ticket, altered]) expect(api.logged()).not.toContain(secret);

    expect((await api.stored()).users).toEqual([]);
    expect((await person.post(finishing(token, opened))).statusCode).toBe(204);
    await api.close();
  });
});

describe('the claim of a link', () => {
  it('makes one account of two calls at once, with the winner\'s key', async () => {
    const api = await running();
    const token = await api.invite('sam');
    const person = await api.browser();
    const tickets = [openedInviteSchema.parse((await person.post({ token })).json()), openedInviteSchema.parse((await person.post({ token })).json())];

    const answers = await Promise.all(tickets.map((opened) => person.post(finishing(token, opened))));
    const winner = tickets[answers.findIndex((answer) => answer.statusCode === 204)] as OpenedInvite;

    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([204, 404]);
    const { users, credentials, events } = await api.stored();
    expect([users.length, credentials.length, events.length]).toEqual([1, 1, 1]);
    const kept = openSecret(Buffer.from(TOTP_KEY, 'base64'), credentials[0]?.['totp_secret'] as Buffer, { use: 'credential', bound: [String(users[0]?.['id'])] });
    expect(kept).toEqual(fromBase32(winner.authenticator.key));
    const step = Number(credentials[0]?.['totp_last_step']);
    expect(totpCode(kept as Buffer, step)).toBe(codeOf(winner, step - totpStepAt(new Date())));
    await api.close();
  });

  it('is judged after the lock of the name, by the clock of that moment', async () => {
    const api = await running();
    const token = await api.invite('sam');
    const person = await api.browser();
    const opened = openedInviteSchema.parse((await person.post({ token })).json());
    const pool = testPool(api.database.ownerUrl);
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['sign-in-name', 'sam'])]);

    const finish = person.post(finishing(token, opened));
    await vi.waitFor(async () => expect(await rows(api.database.ownerUrl, `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`)).toHaveLength(1));
    await holder.query(`UPDATE user_invites SET expires_at = clock_timestamp() WHERE login_name = 'sam'`);
    await holder.query('COMMIT');
    holder.release();

    expect(answerOf(await finish)).toEqual([404, 'NOT_FOUND']);
    expect((await api.stored()).users).toEqual([]);
    await pool.end();
    await api.close();
  });

  it('is refused when the name has been taken meanwhile', async () => {
    const api = await running();
    const token = await api.invite('sam');
    const person = await api.browser();
    const opened = openedInviteSchema.parse((await person.post({ token })).json());
    await rows(api.database.ownerUrl, `INSERT INTO users (id, issuer, subject, login_name, display_name, role) VALUES (gen_random_uuid(), 'local', 'sam', 'sam', 'Sam', 'viewer')`);

    expect(answerOf(await person.post(finishing(token, opened)))).toEqual([404, 'NOT_FOUND']);
    const { credentials, invites } = await api.stored();
    expect([credentials, invites[0]?.['used_at']]).toEqual([[], null]);
    await api.close();
  });

  it('stores nothing when the event cannot be written, and the link stays usable', async () => {
    const api = await running();
    const token = await api.invite('sam');
    const person = await api.browser();
    const opened = openedInviteSchema.parse((await person.post({ token })).json());
    await rows(api.database.ownerUrl, `REVOKE INSERT ON audit_events FROM "${api.database.appRole}"`);

    expect(answerOf(await person.post(finishing(token, opened)))).toEqual([503, 'AUDIT_UNAVAILABLE']);
    const { users, credentials, invites } = await api.stored();
    expect([users, credentials, invites[0]?.['used_at']]).toEqual([[], [], null]);
    for (const secret of [token, PASSWORD, opened.authenticator.key, opened.ticket]) expect(api.logged()).not.toContain(secret);

    await rows(api.database.ownerUrl, `GRANT INSERT ON audit_events TO "${api.database.appRole}"`);
    expect((await person.post(finishing(token, opened))).statusCode).toBe(204);
    await api.close();
  });
});

describe('the wait for a hashing place', () => {
  async function accepting(database: TestDatabase, payload: ReturnType<typeof finishing>, caller: Partial<Caller> & { readonly preSession: string }, hashing: Redemption['hashing'], writer: Redemption['writer'] = { record: async () => {} }) {
    const pool = testPool(database.appUrl);
    const redemption: Redemption = { pool, hashing, writer, newId: () => '0198c0de-0000-7000-8000-0000000000ff', totpKey: Buffer.from(TOTP_KEY, 'base64'), organization: undefined, common: loadCommonPasswords() };
    const outcome = await acceptInvite(redemption, payload, { stillValid: () => true, traceId: 't', ...caller }).then(
      () => 'made',
      (error: unknown) => error as { code?: string; reason?: string; retryAfterMs?: number; message: string },
    );
    await pool.end();
    return outcome;
  }

  async function openedFor(api: Awaited<ReturnType<typeof running>>) {
    const token = await api.invite('sam');
    const person = await api.browser();
    const opened = openedInviteSchema.parse((await person.post({ token })).json());
    return { token, opened, preSession: person.headers.cookie.slice(person.headers.cookie.indexOf('=') + 1) };
  }

  const nothingMade = async (api: Awaited<ReturnType<typeof running>>): Promise<void> => {
    const { users, credentials, invites } = await api.stored();
    expect([users, credentials, invites[0]?.['used_at']]).toEqual([[], [], null]);
  };

  /** A queue that runs the work at once, with what happens during the wait, and counts the places asked for. */
  function counted(during: () => Promise<unknown> = async () => {}) {
    const asked = { places: 0, finished: 0 };
    const hashing: Redemption['hashing'] = {
      run: async (work) => {
        asked.places += 1;
        await during();
        const value = await work();
        asked.finished += 1;
        return { ok: true, value };
      },
    };
    return { asked, hashing };
  }

  it('is not asked for by a call that is refused', async () => {
    const api = await running();
    const { token, opened, preSession } = await openedFor(api);
    const { asked, hashing } = counted();
    const refused = [
      finishing('A'.repeat(43), opened),
      finishing(token, opened, { ticket: 'AAAA' }),
      finishing(token, opened, { password: 'short' }),
      finishing(token, opened, { code: wrongCode(opened) }),
    ];

    for (const payload of refused) expect(await accepting(api.database, payload, { preSession }, hashing)).not.toBe('made');

    expect(asked.places).toBe(0);
    await api.close();
  });

  it('lets the copy of the audit event leave only once the account is committed', async () => {
    const api = await running();
    const { token, opened, preSession } = await openedFor(api);
    const copied: string[] = [];
    const early: number[] = [];
    const writer: Redemption['writer'] = {
      record: async (event, options) => {
        options?.transaction?.afterCommit?.(() => copied.push(event.action));
        early.push(copied.length);
      },
    };

    expect(await accepting(api.database, finishing(token, opened), { preSession }, createHashingQueue(), writer)).toBe('made');

    expect([early, copied]).toEqual([[0], ['user.invite.redeem']]);
    await api.close();
  });

  it('makes no account and copies nothing when the commit answers that the transaction was rolled back', async () => {
    const api = await running();
    const { token, opened, preSession } = await openedFor(api);
    const copied: string[] = [];
    const writer: Redemption['writer'] = {
      record: async (event, options) => {
        options?.transaction?.afterCommit?.(() => copied.push(event.action));
        await options?.transaction?.query('SELECT 1 FROM no_such_table').catch(() => undefined);
      },
    };

    expect(await accepting(api.database, finishing(token, opened), { preSession }, createHashingQueue(), writer)).not.toBe('made');

    expect(copied).toEqual([]);
    await nothingMade(api);
    await api.close();
  });

  it('is answered busy when too many wait, with the link unused', async () => {
    const api = await running();
    const { token, opened, preSession } = await openedFor(api);
    const hashing = createHashingQueue({ atOnce: 1, waiting: 0, waitMs: 1000 });
    let release = (): void => undefined;
    const held = hashing.run(() => new Promise<void>((resolve) => (release = resolve)));

    expect(await accepting(api.database, finishing(token, opened), { preSession }, hashing)).toMatchObject({ code: 'RATE_LIMITED', reason: 'busy', retryAfterMs: 1000 });

    release();
    await held;
    await nothingMade(api);
    await api.close();
  });

  it('hashes nothing for a caller that has gone', async () => {
    const api = await running();
    const { token, opened, preSession } = await openedFor(api);
    const hashing = createHashingQueue({ atOnce: 1, waiting: 1, waitMs: 60_000 });
    let release = (): void => undefined;
    const held = hashing.run(() => new Promise<void>((resolve) => (release = resolve)));
    const caller = new AbortController();

    const accepted = accepting(api.database, finishing(token, opened), { preSession, signal: caller.signal }, hashing);
    setTimeout(() => caller.abort(), 100);

    expect(await accepted).not.toBe('made');
    release();
    await held;
    await nothingMade(api);
    await api.close();
  });

  it.each([
    ['revoked', 'UPDATE user_invites SET revoked_at = now()'],
    ['expired', `UPDATE user_invites SET expires_at = now() - interval '1 second'`],
  ])('gives its place back without hashing when the link was %s meanwhile', async (_, change) => {
    const api = await running();
    const { token, opened, preSession } = await openedFor(api);
    const { asked, hashing } = counted(() => rows(api.database.ownerUrl, change));

    expect(await accepting(api.database, finishing(token, opened), { preSession }, hashing)).toMatchObject({ code: 'NOT_FOUND' });
    expect(asked).toEqual({ places: 1, finished: 0 });
    await api.close();
  });

  it.each([
    ['while it waited', 0, 0],
    ['while it was hashed', 1, 1],
  ])('refuses a browser value that lapsed %s', async (_, validFor, finished) => {
    const api = await running();
    const { token, opened, preSession } = await openedFor(api);
    const { asked, hashing } = counted();
    let asks = 0;

    const outcome = await accepting(api.database, finishing(token, opened), { preSession, stillValid: () => (asks += 1) <= validFor }, hashing);

    expect(outcome).toMatchObject({ code: 'INVALID_REQUEST', reason: 'enrolment-expired' });
    expect(asked.finished).toBe(finished);
    await nothingMade(api);
    await api.close();
  });

  it('stores nothing when the hash fails', async () => {
    const api = await running();
    const { token, opened, preSession } = await openedFor(api);
    const hashing: Redemption['hashing'] = { run: () => Promise.reject(new Error('the hash failed')) };

    expect(await accepting(api.database, finishing(token, opened), { preSession }, hashing)).toMatchObject({ message: 'the hash failed' });
    await nothingMade(api);
    await api.close();
  });
});

describe('issuing and finishing one name at the instant a link expires', () => {
  it('gives the name a new invite and the old link nothing', async () => {
    const api = await running();
    const token = await api.invite('sam');
    const person = await api.browser();
    const opened = openedInviteSchema.parse((await person.post({ token })).json());
    const pool = testPool(api.database.ownerUrl);
    const holder = await pool.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['sign-in-name', 'sam'])]);
    const waiting = () => rows(api.database.ownerUrl, `SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`);

    const finish = person.post(finishing(token, opened));
    await vi.waitFor(async () => expect(await waiting()).toHaveLength(1));
    await holder.query(`UPDATE user_invites SET expires_at = clock_timestamp()`);
    const again = api.invite('sam');
    await holder.query('COMMIT');
    holder.release();

    expect(answerOf(await finish)).toEqual([404, 'NOT_FOUND']);
    expect(await again).not.toBe(token);
    const { users, invites } = await api.stored();
    expect([users, invites.map((row) => [row['used_at'], row['revoked_at'] === null])]).toEqual([[], [[null, false], [null, true]]]);
    await pool.end();
    await api.close();
  });
});
