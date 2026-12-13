import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ANONYMOUS_ACTOR_ID, errorResponseSchema, localLoginResponseSchema, openedInviteSchema, type AuditSink } from '@neburyx/contracts';
import { createIdentityExtension } from '@neburyx/ee-auth';
import { acceptTotpStep, createHashingQueue, createMemoryLoginChallenges, passwordStep, totpCode, totpStepAt, type LocalSignIn } from '@neburyx/ee-auth/testing';
import { pino } from 'pino';
import { stringify } from 'yaml';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { runExtensionCommand } from '../profile/extension-command.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres } from '../testing/postgres.js';
import { startApi, stopApi } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, TOTP_KEY, USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const ORIGIN = 'http://localhost:8080';
const HOST = 'localhost:8080';
const LOGIN = '/v1/auth/local/login';
const MFA = '/v1/auth/local/mfa';
const PASSWORD = 'a synthetic phrase of some length';
const WRONG_PASSWORD = 'another synthetic phrase entirely';
const BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };
const folder = mkdtempSync(join(tmpdir(), 'sign-in-'));

let postgres: Awaited<ReturnType<typeof startPostgres>>;
const opened: Array<() => unknown> = [];
afterEach(async () => {
  vi.useRealTimers();
  // the last opened goes first, so a held lock or place is let go before what waits on it is closed
  for (const close of opened.splice(0).reverse()) await close();
});
beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  clearRegisteredExtension();
});

function mappingFile(name: string, settings: Record<string, unknown>): string {
  const path = join(folder, `${name}.yaml`);
  writeFileSync(path, stringify({ ...settings, sources: [] }));
  return path;
}

const USERS = mappingFile('users', { auth: USER_BASED, server: { public_url: ORIGIN } });
const SSO = mappingFile('sso', { auth: { mode: 'sso' }, server: { public_url: ORIGIN } });
const NONE = mappingFile('none', {});
// requests of the tests come from 127.0.0.1, which stands for the proxy that ends TLS
const SECURE = mappingFile('secure', { auth: USER_BASED, server: { public_url: 'https://nbx.example', trusted_proxies: ['127.0.0.1/32'] } });

function fromBase32(text: string): Buffer {
  const bits = [...text].map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2)));
}

const codeOf = (key: string): string => totpCode(fromBase32(key), totpStepAt(new Date()));
const wrongCodeOf = (key: string): string => {
  const taken = new Set([-2, -1, 0, 1, 2].map((offset) => totpCode(fromBase32(key), totpStepAt(new Date()) + offset)));
  return Array.from({ length: 10 }, (_, digit) => String(digit).repeat(6)).find((code) => !taken.has(code)) ?? '';
};

interface Answer {
  readonly statusCode: number;
  readonly headers: Record<string, unknown>;
  readonly json: () => unknown;
}

function shapeOf({ statusCode, headers, json }: Answer): unknown {
  const kept = Object.fromEntries(Object.entries(headers).filter(([name]) => !['date', 'x-trace-id'].includes(name)));
  const { traceId: _, ...error } = errorResponseSchema.parse(json()).error;
  return { statusCode, headers: kept, body: { error } };
}

const FAILED = { statusCode: 400, body: { error: { code: 'INVALID_REQUEST', message: 'Sign-in failed. Check your details and try again.', retryable: false, details: { reason: 'sign-in-failed' } } } };

async function running(file = USERS) {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: file }, SHIPPED, BUILD);
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  let logged = '';
  const logger = pino({ level: 'trace' }, { write: (line: string) => (logged += line) });
  const env = { DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...TOTP_ENVIRONMENT };
  const start = async () => {
    const { result, stderr } = await startApi(env, undefined, { ...BUILD, logger });
    if (result.exitCode !== 0) throw new Error(stderr);
    return result;
  };
  let server = await start();
  opened.push(() => stopApi(server));

  const origin = file === SECURE ? 'https://nbx.example' : ORIGIN;
  const from: Record<string, string> = file === SECURE ? { host: 'nbx.example', 'x-forwarded-proto': 'https' } : { host: HOST };

  const browser = async () => {
    const facts = await server.app.inject({ url: '/v1/auth/sign-in', headers: { ...from, 'x-neburyx-proof-request': '1' } });
    const cookie = String(facts.headers['set-cookie']).split(';')[0] ?? '';
    const headers = { ...from, origin, cookie, 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) };
    const post = (url: string, payload: unknown, more: Record<string, string> = {}) => server.app.inject({ method: 'POST', url, headers: { ...headers, ...more }, payload: payload as object });
    const login = async (name: string, password = PASSWORD): Promise<string> => {
      const response = await post(LOGIN, { name, password });
      expect(response.statusCode, response.body).toBe(200);
      return localLoginResponseSchema.parse(response.json()).challenge;
    };
    return { headers, post, login, mfa: (challenge: string, code: string) => post(MFA, { challenge, code }) };
  };

  const sql = (text: string, values: readonly unknown[] = []) => rows(database.ownerUrl, text, values);

  // made the way a person gets one: the command on the host, then the invite link
  const account = async (name: string, role = 'investigator') => {
    let out = '';
    const io = { stdout: { write: (text: string) => (out += text) }, stderr: { write: (text: string) => (out += text) } };
    const code = await runExtensionCommand(['admin', 'invite', '--role', role, name], env, io, BUILD.extensionLoader);
    const token = /#t=([A-Za-z0-9_-]{43})$/m.exec(out)?.[1];
    if (code !== 0 || token === undefined) throw new Error(out);
    const person = await browser();
    const redeem = '/v1/auth/local/links/redeem';
    const opened = openedInviteSchema.parse((await person.post(redeem, { token })).json());
    const { key } = opened.authenticator;
    const finished = await person.post(redeem, { token, password: PASSWORD, code: codeOf(key), ticket: opened.ticket });
    expect(finished.statusCode, finished.body).toBe(204);
    const [user] = await sql("SELECT id FROM users WHERE login_name = $1 AND status = 'active'", [name.toLowerCase()]);
    const id = String(user?.['id']);
    // the code that finished the invite is used up; the tests sign in within the same half minute
    const forgetCode = () => sql('UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1', [id]);
    await forgetCode();
    return { id, key, forgetCode };
  };

  const sessions = () => sql('SELECT user_id FROM sessions');
  const events = () => sql(`SELECT actor_id, actor_role, action, result FROM audit_events WHERE action = 'auth.signin' ORDER BY result, actor_id`);
  const restart = async () => {
    await stopApi(server);
    server = await start();
  };

  return { database, account, browser, sql, sessions, events, restart, logged: () => logged, app: () => server.app };
}

describe('a sign-in with a name, a password and a code', () => {
  it('goes from an invite to the person\'s own request, in any letter case of the name, and is recorded', async () => {
    const api = await running();
    const jordan = await api.account('jordan.example', 'viewer');
    const person = await api.browser();

    const first = await person.post(LOGIN, { name: 'Jordan.EXAMPLE', password: PASSWORD });
    expect([first.statusCode, Object.keys(first.json() as object), first.headers['set-cookie']]).toEqual([200, ['challenge'], undefined]);
    expect(await api.sessions()).toEqual([]);
    const second = await person.mfa(localLoginResponseSchema.parse(first.json()).challenge, codeOf(jordan.key));

    expect([second.statusCode, second.body]).toEqual([204, '']);
    const [session, cleared] = [second.headers['set-cookie']].flat().map(String);
    expect(session).toMatch(/^nbx_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict$/);
    expect(cleared).toBe('nbx_pre=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict');
    const me = await api.app().inject({ url: '/v1/me', headers: { host: HOST, cookie: String(session).split(';')[0] ?? '' } });
    expect(me.json()).toMatchObject({ principal: { id: jordan.id, role: 'viewer' } });
    expect(await api.events()).toEqual([{ actor_id: jordan.id, actor_role: 'viewer', action: 'auth.signin', result: 'success' }]);
  });

  it('leaves no session and no cookie when its event cannot be written', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const challenge = await person.login('sam');
    await api.sql(`REVOKE INSERT ON audit_events FROM "${api.database.appRole}"`);

    const answer = await person.mfa(challenge, codeOf(sam.key));

    expect([answer.statusCode, (answer.json() as { error: { code: string } }).error.code, answer.headers['set-cookie']]).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);
    expect(await api.sessions()).toEqual([]);
  });
});

describe('a password step', () => {
  it('answers every name alike and writes nothing', async () => {
    const api = await running();
    for (const name of ['right', 'gone', 'held', 'unenrolled']) await api.account(name);
    await api.sql(`UPDATE users SET status = 'disabled' WHERE login_name = 'gone'`);
    await api.sql(`UPDATE local_credentials SET locked_until = now() + interval '1 hour' WHERE user_id = (SELECT id FROM users WHERE login_name = 'held')`);
    await api.sql(`UPDATE local_credentials SET totp_enrolled_at = NULL WHERE user_id = (SELECT id FROM users WHERE login_name = 'unenrolled')`);
    const person = await api.browser();
    const written = () => api.sql('SELECT (SELECT count(*) FROM audit_events) AS events, (SELECT count(*) FROM sessions) AS sessions, (SELECT sum(failed_attempts) FROM local_credentials) AS attempts');
    const before = await written();

    const answers = [];
    const asked = [['right', PASSWORD], ['right', WRONG_PASSWORD], ['nobody', PASSWORD], ['not a name!', PASSWORD], ['gone', PASSWORD], ['held', PASSWORD], ['unenrolled', PASSWORD]] as const;
    for (const [name, password] of asked) {
      const response = await person.post(LOGIN, { name, password });
      const { challenge } = localLoginResponseSchema.parse(response.json());
      answers.push({ statusCode: response.statusCode, length: response.headers['content-length'], type: response.headers['content-type'], cookie: response.headers['set-cookie'], challenge });
    }

    expect(new Set(answers.map(({ challenge }) => challenge)).size).toBe(asked.length);
    expect(new Set(answers.map(({ challenge: _, ...rest }) => JSON.stringify(rest))).size).toBe(1);
    expect(await written()).toEqual(before);
  });

  it('refuses a request that does not fit, the same for a name that exists and one that does not', async () => {
    const api = await running();
    await api.account('sam');
    const person = await api.browser();

    // a lookup would now fail, so a 400 shows that none was made
    await api.sql(`REVOKE SELECT ON users FROM "${api.database.appRole}"`);

    const refused = [{}, { name: 'sam' }, { name: 'sam', password: 'p'.repeat(129) }, { name: 'sam', password: PASSWORD, extra: 1 }, { name: 'sam', password: 'p'.repeat(9000) }];
    for (const body of refused) {
      const known = await person.post(LOGIN, body);
      const unknown = await person.post(LOGIN, 'name' in body ? { ...body, name: 'kim' } : body);
      expect(known.statusCode, JSON.stringify(body).slice(0, 60)).toBe(400);
      expect(shapeOf(known)).toEqual(shapeOf(unknown));
    }
    expect((await person.post(LOGIN, { name: 'n'.repeat(255), password: PASSWORD })).statusCode).toBe(400);
    expect((await person.post(MFA, { challenge: 'A'.repeat(43), code: '1'.repeat(9000) })).statusCode).toBe(400);
  });

  it('takes a body of 8 KiB and no more, in JSON alone', async () => {
    const api = await running();
    await api.account('sam');
    const person = await api.browser();
    const sized = async (url: string, body: unknown, bytes: number) => {
      const text = JSON.stringify(body);
      return (await person.post(url, text + ' '.repeat(bytes - text.length), { 'content-type': 'application/json' })).statusCode;
    };

    expect(await sized(LOGIN, { name: 'sam', password: PASSWORD }, 8192)).toBe(200);
    expect(await sized(LOGIN, { name: 'sam', password: PASSWORD }, 8193)).toBe(400);
    const step = { challenge: 'A'.repeat(43), code: '123456' };
    expect(await sized(MFA, step, 8192)).toBe(400);
    expect(shapeOf(await person.post(MFA, step))).toMatchObject(FAILED);
    expect((await person.post(MFA, JSON.stringify(step) + ' '.repeat(8193), { 'content-type': 'application/json' })).json()).not.toMatchObject({ error: { details: { reason: 'sign-in-failed' } } });
    for (const url of [LOGIN, MFA]) expect((await person.post(url, 'name=sam', { 'content-type': 'application/x-www-form-urlencoded' })).statusCode, url).toBe(415);
  });

  it('verifies one password whoever is named, and none when the queue is full', async () => {
    const api = await running();
    await api.account('sam');
    for (const name of ['gone', 'held', 'unenrolled']) await api.account(name);
    await api.sql(`UPDATE users SET status = 'disabled' WHERE login_name = 'gone'`);
    await api.sql(`UPDATE local_credentials SET locked_until = now() + interval '1 hour' WHERE user_id = (SELECT id FROM users WHERE login_name = 'held')`);
    await api.sql(`UPDATE local_credentials SET totp_enrolled_at = NULL WHERE user_id = (SELECT id FROM users WHERE login_name = 'unenrolled')`);
    const pool = testPool(api.database.appUrl);
    opened.push(() => pool.end());
    const queue = createHashingQueue({ atOnce: 1, waiting: 0, waitMs: 1000 });
    let verified = 0;
    const challenges = createMemoryLoginChallenges();
    const unused: AuditSink = { record: () => Promise.reject(new Error('a password step records nothing')) };
    const signIn: LocalSignIn = {
      pool,
      totpKey: Buffer.from(TOTP_KEY, 'base64'),
      hashing: { run: (work, signal) => queue.run(() => ((verified += 1), work()), signal) },
      challenges,
      sessions: { issue: () => Promise.reject(new Error('a password step starts no session')) },
      writer: unused,
      refusalAudit: unused,
      onUnrecorded: () => undefined,
    };

    const caller = { preSession: 'a pre-session value', traceId: 't' };
    const asked = [['sam', PASSWORD], ['sam', WRONG_PASSWORD], ['nobody', PASSWORD], ['gone', PASSWORD], ['held', PASSWORD], ['unenrolled', PASSWORD], ['not a name!', PASSWORD]] as const;
    for (const [name, password] of asked) await passwordStep(signIn, { name, password }, caller);
    expect(verified).toBe(asked.length);
    const kept = [...challenges.contents().values()];
    for (const entry of kept) expect(entry).toEqual({ challenge: { browser: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/), account: entry === kept[2] || entry === kept[3] || entry === kept[6] ? undefined : { userId: expect.any(String), credentialVersion: 1 }, passwordOk: expect.any(Boolean) }, expiresAt: expect.any(Number) });
    for (const typed of [PASSWORD, WRONG_PASSWORD, 'not a name!', caller.preSession]) expect(JSON.stringify(kept)).not.toContain(typed);

    let release = (): void => undefined;
    const holding = queue.run(() => new Promise<void>((resolve) => (release = resolve)));
    for (const name of ['sam', 'nobody', 'gone']) {
      await expect(passwordStep(signIn, { name, password: PASSWORD }, caller)).rejects.toMatchObject({ code: 'RATE_LIMITED', reason: 'busy', retryAfterMs: 1000 });
    }
    expect([verified, challenges.contents().size]).toEqual([asked.length, asked.length]);
    release();
    await holding;
  });
});

describe('a sign-in that fails', () => {
  it('is answered the same whatever was wrong, names only an active account, and starts nothing', async () => {
    const api = await running();
    const names = ['right', 'gone', 'held', 'unenrolled', 'changed', 'left'];
    const made = new Map<string, Awaited<ReturnType<typeof api.account>>>();
    for (const name of names) made.set(name, await api.account(name));
    const of = (name: string) => made.get(name) ?? { id: '', key: 'A'.repeat(32) };
    await api.sql(`UPDATE users SET status = 'disabled' WHERE login_name = 'gone'`);
    await api.sql("UPDATE local_credentials SET locked_until = now() + interval '1 hour' WHERE user_id = $1", [of('held').id]);
    await api.sql("UPDATE local_credentials SET totp_enrolled_at = NULL WHERE user_id = $1", [of('unenrolled').id]);
    const person = await api.browser();

    const changed = await person.login('changed');
    await api.sql("UPDATE local_credentials SET credential_version = 2 WHERE user_id = $1", [of('changed').id]);
    const left = await person.login('left');
    await api.sql(`UPDATE users SET status = 'disabled' WHERE login_name = 'left'`);
    const used = await person.login('right', WRONG_PASSWORD);

    const attempts: readonly (readonly [string, string, string])[] = [
      ['a wrong code', await person.login('right'), wrongCodeOf(of('right').key)],
      ['a wrong password', used, codeOf(of('right').key)],
      ['a used challenge', used, codeOf(of('right').key)],
      ['an unknown challenge', 'A'.repeat(43), codeOf(of('right').key)],
      ['an unknown name', await person.login('nobody'), '000000'],
      ['a disabled account', await person.login('gone'), codeOf(of('gone').key)],
      ['a locked account', await person.login('held'), codeOf(of('held').key)],
      ['no authenticator', await person.login('unenrolled'), codeOf(of('unenrolled').key)],
      ['changed since the password step', changed, codeOf(of('changed').key)],
      ['disabled since the password step', left, codeOf(of('left').key)],
    ];
    const answers: unknown[] = [];
    for (const [label, challenge, code] of attempts) {
      const response = await person.mfa(challenge, code);
      expect(response.headers['set-cookie'], label).toBeUndefined();
      answers.push(shapeOf(response));
    }

    expect(answers[0]).toMatchObject(FAILED);
    for (const [index, answer] of answers.entries()) expect(answer, attempts[index]?.[0]).toEqual(answers[0]);
    expect(await api.sessions()).toEqual([]);
    const anonymous = { actor_id: ANONYMOUS_ACTOR_ID, actor_role: null };
    const named = (name: string) => ({ actor_id: of(name).id, actor_role: 'investigator' });
    const expected = [named('right'), named('right'), anonymous, anonymous, anonymous, anonymous, named('held'), named('unenrolled'), named('changed'), anonymous].map((actor) => ({ ...actor, action: 'auth.signin', result: 'refused' }));
    await vi.waitFor(async () => expect(await api.events()).toHaveLength(expected.length));
    const sorted = (events: readonly unknown[]) => events.map((event) => JSON.stringify(event, Object.keys(event as object).sort())).sort();
    expect(sorted(await api.events())).toEqual(sorted(expected));
  });

  it('is what a challenge gets after five minutes, and after a restart', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();

    const old = await person.login('sam');
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 5 * 60_000 });
    try {
      expect(shapeOf(await person.mfa(old, codeOf(sam.key)))).toMatchObject(FAILED);
    } finally {
      vi.useRealTimers();
    }
    const before = await person.login('sam');
    await api.restart();
    expect(shapeOf(await (await api.browser()).mfa(before, codeOf(sam.key)))).toMatchObject(FAILED);
    expect(await api.sessions()).toEqual([]);
  });

  it('takes one code once, even from two requests at the same moment', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const [first, second, third] = [await person.login('sam'), await person.login('sam'), await person.login('sam')];
    const code = codeOf(sam.key);

    const together = await Promise.all([person.mfa(first, code), person.mfa(second, code)]);

    expect(together.map((response) => response.statusCode).sort()).toEqual([204, 400]);
    expect((await person.mfa(third, code)).statusCode).toBe(400);
    expect(await api.sessions()).toHaveLength(1);
  });

  it('lets one challenge be used once, whatever comes with it, also by two requests at once', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const code = codeOf(sam.key);

    const shared = await person.login('sam');
    const together = await Promise.all([person.mfa(shared, code), person.mfa(shared, code)]);
    expect(together.map((response) => response.statusCode).sort()).toEqual([204, 400]);

    await sam.forgetCode();
    for (const malformed of ['', '12345', 'abcdef', '1234567']) {
      const challenge = await person.login('sam');
      expect(shapeOf(await person.mfa(challenge, malformed)), malformed).toMatchObject(FAILED);
      expect(shapeOf(await person.mfa(challenge, codeOf(sam.key))), malformed).toMatchObject(FAILED);
    }
  });

  it('refuses a challenge brought by another browser, and spends no code on it', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const other = await api.browser();

    expect(shapeOf(await other.mfa(await person.login('sam'), codeOf(sam.key)))).toMatchObject(FAILED);

    expect(await api.sql('SELECT totp_last_step FROM local_credentials')).toEqual([{ totp_last_step: null }]);
    expect(await api.sessions()).toEqual([]);
  });

  it('spends no code of credentials that changed since the password step', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const challenge = await person.login('sam');
    await api.sql("UPDATE local_credentials SET credential_version = 2 WHERE user_id = $1", [sam.id]);

    expect(shapeOf(await person.mfa(challenge, codeOf(sam.key)))).toMatchObject(FAILED);
    expect(await api.sql('SELECT totp_last_step FROM local_credentials')).toEqual([{ totp_last_step: null }]);

    // and where the change lands between the read and the write, the write does nothing
    const pool = testPool(api.database.appUrl);
    opened.push(() => pool.end());
    expect(await acceptTotpStep(pool, sam.id, 10, 1)).toBe(false);
    expect(await api.sql('SELECT totp_last_step FROM local_credentials')).toEqual([{ totp_last_step: null }]);
    expect(await acceptTotpStep(pool, sam.id, 10, 2)).toBe(true);
  });

  it('refuses a wrong password as usual when the used code cannot be stored, and fails a sign-in that needed it', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const [wrong, right] = [await person.login('sam', WRONG_PASSWORD), await person.login('sam')];
    await api.sql(`REVOKE UPDATE ON local_credentials FROM "${api.database.appRole}"`);

    expect(shapeOf(await person.mfa(wrong, codeOf(sam.key)))).toMatchObject(FAILED);
    expect((await person.mfa(right, codeOf(sam.key))).statusCode).toBe(500);
    expect(await api.sessions()).toEqual([]);
  });

  it('keeps no record of a success that made no session', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const challenge = await person.login('sam');
    await api.sql(`REVOKE INSERT ON sessions FROM "${api.database.appRole}"`);

    const answer = await person.mfa(challenge, codeOf(sam.key));

    expect([answer.statusCode, answer.headers['set-cookie']]).toEqual([500, undefined]);
    expect(await api.events()).toEqual([]);
  });

  it('uses up the code of an account even when the password was wrong', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const code = codeOf(sam.key);

    expect((await person.mfa(await person.login('sam', WRONG_PASSWORD), code)).statusCode).toBe(400);
    expect((await person.mfa(await person.login('sam'), code)).statusCode).toBe(400);
    expect(await api.sessions()).toEqual([]);
  });

  it.each([
    ['a disable', "UPDATE users SET status = 'disabled' WHERE id = $1"],
    ['a change of credentials', 'UPDATE local_credentials SET credential_version = credential_version + 1 WHERE user_id = $1'],
  ])('gives no session when %s commits while the session waits to be made', async (_label, change) => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const challenge = await person.login('sam');
    const pool = testPool(api.database.ownerUrl);
    opened.push(() => pool.end());
    const other = await pool.connect();
    opened.push(async () => {
      await other.query('ROLLBACK');
      other.release();
    });
    const [backend] = (await other.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows;
    await other.query('BEGIN');
    await other.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [sam.id]);

    // a request is not sent until something waits for its answer; what blocks what shows the wait of another role, which the activity view hides
    const answer = person.mfa(challenge, codeOf(sam.key)).then((response) => response);
    await vi.waitFor(async () => expect(await api.sql('SELECT 1 FROM pg_locks WHERE NOT granted AND $1::integer = ANY(pg_blocking_pids(pid))', [backend?.pid])).not.toEqual([]));
    await other.query(change, [sam.id]);
    await other.query('COMMIT');

    expect((await answer).statusCode).toBe(400);
    expect(await api.sessions()).toEqual([]);
  });

  it('answers the same when its event cannot be written', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const usual = shapeOf(await person.mfa(await person.login('sam'), wrongCodeOf(sam.key)));
    await api.sql(`REVOKE INSERT ON audit_events FROM "${api.database.appRole}"`);

    expect(shapeOf(await person.mfa(await person.login('sam'), wrongCodeOf(sam.key)))).toEqual(usual);
  });
});

describe('a sign-in request from elsewhere', () => {
  it('needs the pre-session cookie, its proof and this origin, and uses nothing up without them', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const other = await api.browser();
    const challenge = await person.login('sam');
    const denied = () => api.sql(`SELECT 1 FROM audit_events WHERE action = 'access.denied'`);
    const before = (await denied()).length;

    const refused: readonly Record<string, string>[] = [{ cookie: '' }, { 'x-neburyx-proof': '' }, { 'x-neburyx-proof': other.headers['x-neburyx-proof'] }, { origin: 'https://evil.example' }, { host: 'evil.example' }];
    for (const headers of refused) {
      expect((await person.post(LOGIN, { name: 'sam', password: PASSWORD }, headers)).statusCode, JSON.stringify(headers)).toBe(403);
      expect((await person.post(MFA, { challenge, code: codeOf(sam.key) }, headers)).statusCode, JSON.stringify(headers)).toBe(403);
    }

    // a value an hour old, and two cookies of the name
    const stale = await api.browser();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 60 * 60_000 });
    expect((await stale.post(LOGIN, { name: 'sam', password: PASSWORD })).json()).toMatchObject({ error: { code: 'ACCESS_DENIED' } });
    vi.useRealTimers();
    expect((await person.post(LOGIN, { name: 'sam', password: PASSWORD }, { cookie: `${person.headers.cookie}; ${other.headers.cookie}` })).statusCode).toBe(403);
    await vi.waitFor(async () => expect(await denied()).toHaveLength(before + refused.length * 2 + 2));
    expect(await api.events()).toEqual([]);
    expect((await person.mfa(challenge, codeOf(sam.key))).statusCode).toBe(204);
  });

  it('sets cookies only the host itself may set over https, and only behind the proxy it trusts', async () => {
    const api = await running(SECURE);
    const sam = await api.account('sam', 'investigator');
    const person = await api.browser();
    expect(person.headers.cookie).toMatch(/^__Host-nbx_pre=/);

    const signedIn = await person.mfa(await person.login('sam'), codeOf(sam.key));

    const [session, cleared] = [signedIn.headers['set-cookie']].flat().map(String);
    expect(session).toMatch(/^__Host-nbx_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
    expect(cleared).toBe('__Host-nbx_pre=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict');
    expect(signedIn.headers['cache-control']).toBe('no-store');
    const direct = await api.app().inject({ method: 'POST', url: LOGIN, remoteAddress: '203.0.113.9', headers: person.headers, payload: { name: 'sam', password: PASSWORD } });
    expect([direct.statusCode, direct.headers['set-cookie']]).toEqual([403, undefined]);
    expect(direct.json()).toMatchObject({ error: { code: 'ACCESS_DENIED' } });
  });

  it('answers that sign-in is busy once the places and the line are full, reading nothing for it', async () => {
    const api = await running();
    await api.account('sam');
    const person = await api.browser();
    const pool = testPool(api.database.ownerUrl);
    opened.push(() => pool.end());
    const other = await pool.connect();
    let locked = true;
    const unlock = async () => {
      if (!locked) return;
      locked = false;
      await other.query('ROLLBACK');
      other.release();
    };
    opened.push(unlock);
    await other.query('BEGIN');
    // the four places wait here on their read, so the line behind them fills
    await other.query('LOCK TABLE users IN ACCESS EXCLUSIVE MODE');

    const asked = Array.from({ length: 21 }, () => person.post(LOGIN, { name: 'sam', password: PASSWORD }).then((response) => response));
    const first = await Promise.race(asked);
    await unlock();

    expect([first.statusCode, first.headers['retry-after']]).toEqual([429, '1']);
    expect(first.json()).toMatchObject({ error: { code: 'RATE_LIMITED', details: { reason: 'busy', retryAfterMs: 1000 } } });
    expect((await Promise.all(asked)).map((response) => response.statusCode).filter((status) => status === 200)).toHaveLength(20);
  });

  it('finds no route where accounts are not kept here, and none where there is no sign-in', async () => {
    const sso = await running(SSO);
    const person = await sso.browser();
    expect((await person.post(LOGIN, { name: 'sam', password: PASSWORD })).statusCode).toBe(404);
    expect((await person.mfa('A'.repeat(43), '000000')).statusCode).toBe(404);

    const none = await running(NONE);
    for (const url of [LOGIN, MFA]) expect((await none.app().inject({ method: 'POST', url, headers: { host: HOST }, payload: {} })).statusCode).toBe(404);
  });
});

describe('what a sign-in leaves behind', () => {
  it('is no password, code, challenge or session token in any row or log line', async () => {
    const api = await running();
    const sam = await api.account('sam');
    const person = await api.browser();
    const refusal = await person.mfa(await person.login('sam', WRONG_PASSWORD), codeOf(sam.key));
    await sam.forgetCode();
    const challenge = await person.login('sam');
    const code = codeOf(sam.key);
    const signedIn = await person.mfa(challenge, code);
    const session = /nbx_session=([A-Za-z0-9_-]{43})/.exec(String(signedIn.headers['set-cookie']))?.[1] ?? '';
    expect(session).not.toBe('');
    await vi.waitFor(async () => expect(await api.events()).toHaveLength(2));

    const tables = await api.sql(`SELECT table_name FROM information_schema.tables WHERE table_schema = 'public'`);
    const held = JSON.stringify(await Promise.all(tables.map((table) => api.sql(`SELECT t::text FROM "${String(table['table_name'])}" t`))));
    const preSession = person.headers.cookie.split('=')[1] ?? '';
    for (const secret of [PASSWORD, WRONG_PASSWORD, challenge, session, preSession, person.headers['x-neburyx-proof']]) {
      expect(held).not.toContain(secret);
      expect(api.logged()).not.toContain(secret);
      expect(`${refusal.body}${JSON.stringify(refusal.headers)}`).not.toContain(secret);
    }
    expect(api.logged()).not.toContain(`"${code}"`);
  });
});
