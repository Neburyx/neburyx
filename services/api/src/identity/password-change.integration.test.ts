import { request as send } from 'node:http';
import { errorResponseSchema, localLoginResponseSchema, meResponseSchema } from '@neburyx/contracts';
import { createHashingQueue, createSessionStore, loadCommonPasswords, totpCode, totpStepAt, type HashingQueue } from '@neburyx/ee-auth/testing';
import { describe, expect, it, vi } from 'vitest';
import { testPool } from '../testing/database.js';
import { codeOf, HOST, LOGIN, ORIGIN, PASSWORD, SECURE_ORIGIN, useSignInRig, WRONG_PASSWORD, wrongCodeOf } from '../testing/sign-in-rig.js';
import { authBlockOf } from '../testing/sign-in-mapping.js';
import { USER_BASED } from '../testing/totp-key.js';

const rig = useSignInRig({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const { mappingFile, opened } = rig;

const AUTH = { ...USER_BASED, sign_in_limits: { per_name: 100, per_address: 1000 } };
const USERS = mappingFile('users', { auth: AUTH, server: { public_url: ORIGIN } });
const NONE = mappingFile('none', {});
const SSO = mappingFile('sso', { auth: authBlockOf('sso'), server: { public_url: ORIGIN } });
// requests of the tests come from 127.0.0.1, which stands for the proxy that ends TLS
const SECURE = mappingFile('secure', { auth: AUTH, server: { public_url: SECURE_ORIGIN, trusted_proxies: ['127.0.0.1/32'] } });
const LIMITED = mappingFile('limited', { auth: { ...USER_BASED, sign_in_limits: { per_name: 2, per_address: 1000 } }, server: { public_url: ORIGIN } });

const CHANGE = '/v1/me/password';
const NEW_PASSWORD = 'a different synthetic phrase altogether';
const RESET_PASSWORD = 'a synthetic phrase chosen from the link';

type Api = Awaited<ReturnType<typeof rig.running>>;
/** A person as the rig invites one. */
interface Invited {
  readonly id: string;
  readonly key: string;
  readonly forgetCode: () => Promise<unknown>;
}

interface Answer {
  readonly statusCode: number;
  readonly headers: Record<string, unknown>;
  readonly body: string;
  readonly json: () => unknown;
}

/** One signed-in browser of a person: its cookie, its proof and what it asks. */
async function signedIn(api: Api, name: string, account: Invited) {
  const person = await api.browser();
  const challenge = await person.login(name);
  const done = await person.mfa(challenge, codeOf(account.key));
  expect(done.statusCode, done.body).toBe(204);
  await account.forgetCode();
  return holding(api, cookieOf(done));
}

const cookieOf = (answer: Answer): string => String([answer.headers['set-cookie']].flat()[0]).split(';')[0] ?? '';

async function holding(api: Api, cookie: string) {
  const me = () => api.app().inject({ url: '/v1/me', headers: { host: HOST, cookie } });
  const proof = String((await me()).headers['x-neburyx-proof']);
  const headers = { host: HOST, origin: ORIGIN, cookie, 'x-neburyx-proof': proof };
  const change = (body: object, with_: Record<string, string> = headers): Promise<Answer> => api.app().inject({ method: 'POST', url: CHANGE, headers: with_, payload: body });
  return { cookie, proof, headers, me, change };
}

const valid = (account: Invited) => ({ currentPassword: PASSWORD, code: codeOf(account.key), newPassword: NEW_PASSWORD });

interface Details {
  readonly reason?: string;
  readonly retryAfterMs?: number;
}

const refusalOf = (answer: Answer) => {
  const { code, details } = errorResponseSchema.parse(answer.json()).error;
  return [answer.statusCode, code, (details as Details | undefined)?.reason, answer.headers['set-cookie']];
};

const stored = async (api: Api) =>
  (await api.sql('SELECT password_hash, credential_version, totp_last_step, failed_attempts, locked_until, password_changed_at FROM local_credentials'))[0];
const live = async (api: Api) => (await api.sql('SELECT 1 FROM sessions WHERE revoked_at IS NULL')).length;

/** Everything a change may write, as the given connection sees it. */
const everything = async (read: (text: string) => Promise<unknown>) => ({
  credentials: await read('SELECT * FROM local_credentials ORDER BY user_id'),
  sessions: await read('SELECT id, user_id, expires_at, revoked_at FROM sessions ORDER BY id'),
  links: await read('SELECT id, revoked_at, used_at FROM user_invites ORDER BY id'),
  events: await read("SELECT action, result FROM audit_events WHERE action <> 'auth.signin' ORDER BY action, result"),
});

const recoveryLink = (api: Api, userId: string) =>
  api.sql(`INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'password_reset', $1, sha256(gen_random_uuid()::text::bytea), $1, now(), now() + interval '1 hour')`, [userId]);

/** The connections that wait for the given one, directly or through one that does. */
const BEHIND = `WITH RECURSIVE queue(pid) AS (
    SELECT $1::int
    UNION SELECT a.pid FROM pg_stat_activity a JOIN queue q ON q.pid = ANY(pg_blocking_pids(a.pid))
  ) SELECT pid FROM queue WHERE pid <> $1`;

/** A transaction of its own that takes a lock with `statement`, so that what needs it queues up behind, in the order it asked. */
async function lockedBy(api: Api, statement: string, values: readonly unknown[] = []) {
  const pool = testPool(api.database.ownerUrl);
  opened.push(() => pool.end());
  const client = await pool.connect();
  opened.push(() => client.release());
  await client.query('BEGIN');
  await client.query(statement, [...values]);
  const [self] = (await client.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows;
  const waiting = (count: number) =>
    vi.waitFor(async () => expect(await api.sql(BEHIND, [self?.pid])).toHaveLength(count), { timeout: 5000 });
  const read = async (text: string) => (await client.query(text)).rows;
  return { client, pid: self?.pid, waiting, read, letGo: () => client.query('COMMIT') };
}

async function heldPerson(api: Api, userId: string) {
  // a person just seen has no activity to write, so a request passes the lock and waits only where the change takes it
  await api.sql('UPDATE users SET last_active_at = now() WHERE id = $1', [userId]);
  return lockedBy(api, 'SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
}

const heldSessions = (api: Api) => lockedBy(api, 'SELECT 1 FROM sessions FOR NO KEY UPDATE');

/** Stops a change as it writes the new password: after every check of it, before any session is ended. */
async function heldWrite(api: Api, userId: string) {
  await api.sql('UPDATE users SET last_active_at = now() WHERE id = $1', [userId]);
  await api.sql(`CREATE FUNCTION wait_to_write() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN PERFORM pg_advisory_xact_lock(42); RETURN NEW; END $$`);
  await api.sql('CREATE TRIGGER wait_to_write BEFORE UPDATE OF password_hash ON local_credentials FOR EACH ROW EXECUTE FUNCTION wait_to_write()');
  return lockedBy(api, 'SELECT pg_advisory_xact_lock(42)');
}

const changes = (api: Api) => api.sql(`SELECT actor_id, actor_role, action, result, resource_type, resource_ref, source_id, detail FROM audit_events WHERE action IN ('user.password.change', 'access.denied', 'auth.lockout') ORDER BY action`);

const base32 = (key: string): number[] => {
  const bits = [...key].map((letter) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(letter).toString(2).padStart(5, '0')).join('');
  return (bits.match(/.{8}/g) ?? []).map((byte) => Number.parseInt(byte, 2));
};

/** A change sent over a real connection, which the test may cut. */
function overHttp(api: Api, headers: Record<string, string>, body: object, answered: () => void = () => {}) {
  const text = JSON.stringify(body);
  const sent = send(`http://127.0.0.1:${api.app().addresses()[0]?.port}${CHANGE}`, { method: 'POST', headers: { ...headers, 'content-type': 'application/json', 'content-length': Buffer.byteLength(text) } }, answered);
  sent.on('error', () => {});
  sent.end(text);
  return sent;
}

async function person(api: Api, role = 'investigator') {
  const account = await api.account('jordan', role);
  return { account, here: await signedIn(api, 'jordan', account) };
}

/** A person as a provider's sign-in would leave them: no password here, and a session. */
async function providerPerson(api: Api) {
  const id = '0197a000-0000-7000-8000-000000000001';
  await api.sql("INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, 'https://provider.example', 'synthetic-subject', 'Sam', 'investigator')", [id]);
  return { id, here: await sessionOf(api, id) };
}

async function sessionOf(api: Api, userId: string) {
  const pool = testPool(api.database.appUrl);
  opened.push(() => pool.end());
  const token = await createSessionStore({ pool, limits: { idleMs: 600_000, absoluteMs: 3_600_000 } }).issue(userId);
  return holding(api, `nbx_session=${token}`);
}

describe('a person changing their password', () => {
  it('ends every session they had and gives this browser a new one that ends no later', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const elsewhere = await signedIn(api, 'jordan', account);
    // this browser's session is close to its end, the other one is not
    await api.sql(`UPDATE sessions SET expires_at = date_trunc('milliseconds', now()) + interval '2 minutes', idle_expires_at = now() + interval '1 minute' WHERE created_at = (SELECT min(created_at) FROM sessions)`);
    const [deadline] = await api.sql('SELECT expires_at FROM sessions ORDER BY created_at LIMIT 1');
    await api.sql('UPDATE local_credentials SET failed_attempts = 3');
    const before = await stored(api);

    const earliest = totpStepAt(new Date());
    const answer = await here.change(valid(account));

    expect([answer.statusCode, answer.body]).toEqual([204, '']);
    expect([answer.headers['set-cookie']].flat()).toEqual([expect.stringMatching(/^nbx_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; SameSite=Strict$/)]);
    const after = await stored(api);
    expect(after?.['password_hash']).not.toBe(before?.['password_hash']);
    expect(after?.['password_changed_at']).not.toEqual(before?.['password_changed_at']);
    expect([after?.['credential_version'], after?.['failed_attempts']]).toEqual([Number(before?.['credential_version']) + 1, 0]);
    expect(Number(after?.['totp_last_step'])).toBeGreaterThanOrEqual(earliest);
    expect(Number(after?.['totp_last_step'])).toBeLessThanOrEqual(totpStepAt(new Date()));
    expect([(await here.me()).statusCode, (await elsewhere.me()).statusCode]).toEqual([401, 401]);
    const renewed = await holding(api, cookieOf(answer));
    expect(meResponseSchema.parse((await renewed.me()).json()).principal.id).toBe(account.id);
    expect(renewed.proof).not.toBe(here.proof);
    expect(await api.sql('SELECT expires_at, idle_expires_at FROM sessions WHERE revoked_at IS NULL')).toEqual([{ expires_at: deadline?.['expires_at'], idle_expires_at: deadline?.['expires_at'] }]);
    // the old proof with the new cookie changes nothing; a read asks for no proof
    const oldProof = { ...renewed.headers, 'x-neburyx-proof': here.proof };
    expect((await api.app().inject({ method: 'POST', url: '/v1/auth/logout', headers: oldProof })).statusCode).toBe(403);
    expect((await api.app().inject({ url: '/v1/me', headers: oldProof })).statusCode).toBe(200);
    expect((await changes(api)).filter((event) => event['action'] === 'user.password.change')).toEqual([{ actor_id: account.id, actor_role: 'investigator', action: 'user.password.change', result: 'success', resource_type: 'user', resource_ref: account.id, source_id: null, detail: null }]);
    expect(await api.events()).toHaveLength(2);
  });

  it('gives the new session no longer than the settings now allow, where the absolute limit was lowered', async () => {
    const lasting = (hours: number) => mappingFile('lowered', { auth: { ...AUTH, session: { absolute_hours: hours } }, server: { public_url: ORIGIN } });
    const api = await rig.running(lasting(12));
    const { account, here } = await person(api);
    lasting(1);
    await api.restart();

    const answer = await (await holding(api, here.cookie)).change(valid(account));

    expect(answer.statusCode, answer.body).toBe(204);
    expect(await api.sql('SELECT extract(epoch FROM expires_at - created_at)::int AS seconds FROM sessions WHERE revoked_at IS NULL')).toEqual([{ seconds: 3600 }]);
  });

  it('makes no session where the one it replaces reached its end while it was made', async () => {
    const api = await rig.running(USERS);
    const { account } = await person(api);
    const pool = testPool(api.database.appUrl);
    opened.push(() => pool.end());
    const store = createSessionStore({ pool, limits: { idleMs: 600_000, absoluteMs: 3_600_000 } });

    await expect(store.issue(account.id, (client, _transaction, token) => store.endBy(client, token, new Date(Date.now() - 1000)))).resolves.toBeUndefined();

    expect(await api.sessions()).toHaveLength(1);
  });

  it('gets a cookie only HTTPS carries where the public address is HTTPS', async () => {
    const api = await rig.running(SECURE);
    const account = await api.account('jordan');
    const browser = await api.browser();
    const done = await browser.mfa(await browser.login('jordan'), codeOf(account.key));
    await account.forgetCode();
    const through = { host: 'nbx.example', 'x-forwarded-proto': 'https', cookie: cookieOf(done) };
    const proof = String((await api.app().inject({ url: '/v1/me', headers: through })).headers['x-neburyx-proof']);

    const answer = await api.app().inject({ method: 'POST', url: CHANGE, headers: { ...through, origin: SECURE_ORIGIN, 'x-neburyx-proof': proof }, payload: valid(account) });

    expect([answer.headers['set-cookie']].flat()).toEqual([expect.stringMatching(/^__Host-nbx_session=[A-Za-z0-9_-]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict$/)]);
  });

  it('keeps the change where the answer is lost: the old sessions are over and the new password signs in', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const elsewhere = await signedIn(api, 'jordan', account);
    const held = await heldWrite(api, account.id);
    const answered = vi.fn();
    const client = overHttp(api, here.headers, valid(account), answered);
    await held.waiting(1);

    // the caller goes while the change is being written
    client.destroy();
    await held.letGo();

    await vi.waitFor(async () => expect((await stored(api))?.['credential_version']).toBe(2), { timeout: 5000 });
    await account.forgetCode();
    expect(answered).not.toHaveBeenCalled();
    expect([(await here.me()).statusCode, (await elsewhere.me()).statusCode]).toEqual([401, 401]);
    const again = await api.browser();
    expect((await again.mfa(await again.login('jordan', NEW_PASSWORD), codeOf(account.key))).statusCode).toBe(204);
  });

  it('signs in with the new password alone, and ends a sign-in begun before', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const other = await api.browser();
    const begun = await other.login('jordan');

    expect((await here.change(valid(account))).statusCode).toBe(204);
    await account.forgetCode();

    expect((await other.mfa(begun, codeOf(account.key))).statusCode).toBe(400);
    const browser = await api.browser();
    const tried = await browser.post(LOGIN, { name: 'jordan', password: PASSWORD });
    expect((await browser.mfa(localLoginResponseSchema.parse(tried.json()).challenge, codeOf(account.key))).statusCode).toBe(400);
    // a code spent on the refused sign-in above
    await account.forgetCode();
    const again = await api.browser();
    expect((await again.mfa(await again.login('jordan', NEW_PASSWORD), codeOf(account.key))).statusCode).toBe(204);
  });

  it('revokes the recovery links of the account', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    await recoveryLink(api, account.id);
    await api.sql("UPDATE user_invites SET revoked_at = now() - interval '1 day' WHERE purpose = 'password_reset'");
    const links = () => api.sql("SELECT id, revoked_at FROM user_invites WHERE purpose = 'password_reset' ORDER BY revoked_at NULLS LAST");
    const [before] = await links();
    // a person has one open link at most
    await recoveryLink(api, account.id);

    expect((await here.change(valid(account))).statusCode).toBe(204);

    const after = await links();
    expect(after).toHaveLength(2);
    expect(after[0]).toEqual(before);
    expect(after[1]?.['revoked_at']).toBeInstanceOf(Date);
  });

  /** A link from the operator, which ends the sessions, and then this browser signed in again. */
  async function recovering(api: Api) {
    const account = await api.account('jordan');
    const run = await api.command('recovery-link', '--reset', 'password', 'jordan');
    const token = /#t=([A-Za-z0-9_-]{43})$/m.exec(run.stdout)?.[1];
    expect(run.code, run.stderr).toBe(0);
    const here = await signedIn(api, 'jordan', account);
    const holder = await api.browser();
    const redeem = () => holder.post('/v1/auth/local/links/redeem', { token, password: RESET_PASSWORD, code: codeOf(account.key) });
    return { account, here, redeem };
  }

  it('makes no change where the recovery link is used first', async () => {
    const api = await rig.running(USERS);
    const { account, here, redeem } = await recovering(api);
    const held = await heldPerson(api, account.id);
    const recovery = redeem();
    await held.waiting(1);
    const changing = here.change(valid(account));
    await held.waiting(2);
    await held.letGo();

    expect((await recovery).statusCode).toBe(204);
    expect(refusalOf(await changing)).toEqual([401, 'UNAUTHENTICATED', undefined, undefined]);
    expect(await live(api)).toBe(0);
    expect((await changes(api)).filter((event) => event['action'] === 'user.password.change')).toEqual([]);
    await (await api.browser()).login('jordan', RESET_PASSWORD);
  });

  it('leaves the recovery link dead where the change is made first', async () => {
    const api = await rig.running(USERS);
    const { account, here, redeem } = await recovering(api);
    const held = await heldPerson(api, account.id);
    const changing = here.change(valid(account));
    await held.waiting(1);
    const recovery = redeem();
    await held.waiting(2);
    await held.letGo();

    expect((await changing).statusCode).toBe(204);
    expect((await recovery).statusCode).toBe(404);
    expect(await live(api)).toBe(1);
    await (await api.browser()).login('jordan', NEW_PASSWORD);
  });

  it('makes no change where a recovery link is issued while it waits', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const held = await heldPerson(api, account.id);
    const issuing = api.command('recovery-link', '--reset', 'password', 'jordan');
    await held.waiting(1);
    const changing = here.change(valid(account));
    await held.waiting(2);
    const { password_hash, totp_last_step } = (await stored(api)) ?? {};
    await held.letGo();

    expect((await issuing).code).toBe(0);
    expect(refusalOf(await changing)).toEqual([401, 'UNAUTHENTICATED', undefined, undefined]);
    expect(await stored(api)).toMatchObject({ password_hash, totp_last_step });
    expect(await live(api)).toBe(0);
    expect(await api.sql("SELECT 1 FROM user_invites WHERE purpose = 'password_reset' AND used_at IS NULL AND revoked_at IS NULL")).toHaveLength(1);
  });

  it.each([
    ['cannot be recorded', (api: Api) => api.sql(`REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM "${api.database.appRole}"`), (api: Api) => api.sql(`GRANT EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) TO "${api.database.appRole}"`), [503, 'AUDIT_UNAVAILABLE']],
    [
      'fails at the commit, after its event was inserted',
      async (api: Api) => {
        await api.sql(`CREATE FUNCTION refuse_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'user.password.change' THEN RAISE 'synthetic commit failure'; END IF; RETURN NEW; END $$`);
        await api.sql('CREATE CONSTRAINT TRIGGER refuse_change AFTER INSERT ON audit_events DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refuse_change()');
      },
      (api: Api) => api.sql('DROP TRIGGER refuse_change ON audit_events'),
      [500, 'INTERNAL_ERROR'],
    ],
  ])('changes nothing, and uses no code, where the change %s', async (_, broken, mended, expected) => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const elsewhere = await signedIn(api, 'jordan', account);
    await recoveryLink(api, account.id);
    const before = await everything(api.sql);
    const body = valid(account);
    await broken(api);

    expect(refusalOf(await here.change(body))).toEqual([...expected, undefined, undefined]);

    expect(await everything(api.sql)).toEqual(before);
    expect([(await here.me()).statusCode, (await elsewhere.me()).statusCode]).toEqual([200, 200]);
    await mended(api);
    expect((await here.change(body)).statusCode).toBe(204);
  });

  it('is asked for the session, its proof and this origin, and is not there without sign-in', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const before = await stored(api);
    const { 'x-neburyx-proof': _, ...unproved } = here.headers;

    expect((await here.change(valid(account), unproved)).statusCode).toBe(403);
    expect((await here.change(valid(account), { ...here.headers, origin: 'https://elsewhere.example' })).statusCode).toBe(403);
    const { cookie: __, ...anonymous } = here.headers;
    expect((await here.change(valid(account), anonymous)).statusCode).toBe(401);

    expect([await stored(api), await live(api)]).toEqual([before, 1]);
    const plain = await rig.running(NONE);
    expect((await plain.app().inject({ method: 'POST', url: CHANGE, headers: { host: HOST }, payload: valid(account) })).statusCode).toBe(404);
  });
});

describe('a password change that is refused', () => {
  it('names a wrong current password or code and counts it, using no code', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const before = await stored(api);
    const failed = async (body: object, reason: string, count: number, unchanged = before) => {
      expect(refusalOf(await here.change(body))).toEqual([400, 'INVALID_REQUEST', reason, undefined]);
      expect(await stored(api)).toEqual({ ...unchanged, failed_attempts: count });
    };
    const expired = totpCode(Buffer.from(base32(account.key)), totpStepAt(new Date()) - 10);

    await failed({ ...valid(account), currentPassword: WRONG_PASSWORD }, 'password-not-correct', 1);
    // the password is judged before the code
    await failed({ ...valid(account), currentPassword: WRONG_PASSWORD, code: wrongCodeOf(account.key) }, 'password-not-correct', 2);
    await failed({ ...valid(account), code: wrongCodeOf(account.key) }, 'code-not-correct', 3);
    await failed({ ...valid(account), code: expired }, 'code-not-correct', 4);
    // the last step used is far ahead, so every current code counts as used
    await api.sql('UPDATE local_credentials SET totp_last_step = 2000000000');
    await failed(valid(account), 'code-not-correct', 5, { ...before, totp_last_step: '2000000000' });
    expect([await live(api), await changes(api)]).toEqual([1, []]);
  });

  it('refuses the very code a change used, though it is still the current one', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const body = valid(account);
    const renewed = await holding(api, cookieOf(await here.change(body)));
    const before = await stored(api);

    expect(refusalOf(await renewed.change({ ...body, currentPassword: NEW_PASSWORD, newPassword: PASSWORD }))).toEqual([400, 'INVALID_REQUEST', 'code-not-correct', undefined]);

    expect(await stored(api)).toEqual({ ...before, failed_attempts: 1 });
  });

  it('judges the new password and the body first, and checks and counts nothing', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const before = await stored(api);
    const wrong = { currentPassword: WRONG_PASSWORD, code: wrongCodeOf(account.key) };
    const common = [...loadCommonPasswords()].find((password) => [...password].length >= 15) ?? '';

    expect(refusalOf(await here.change({ ...wrong, newPassword: 'short' }))).toEqual([400, 'INVALID_REQUEST', 'password-too-short', undefined]);
    expect(refusalOf(await here.change({ ...wrong, newPassword: 'x'.repeat(129) }))).toEqual([400, 'INVALID_REQUEST', 'password-too-long', undefined]);
    expect(refusalOf(await here.change({ ...wrong, newPassword: common }))).toEqual([400, 'INVALID_REQUEST', 'password-too-common', undefined]);
    for (const body of [{ ...wrong, newPassword: NEW_PASSWORD, extra: 1 }, { ...wrong }, { ...wrong, code: '12345', newPassword: NEW_PASSWORD }, { ...wrong, currentPassword: 'x'.repeat(129), newPassword: NEW_PASSWORD }, { ...wrong, newPassword: 'x'.repeat(9000) }]) {
      expect(refusalOf(await here.change(body))).toEqual([400, 'INVALID_REQUEST', undefined, undefined]);
    }

    expect([await stored(api), await changes(api)]).toEqual([before, []]);
  });

  it('counts the code points of a password after NFC, and takes the current password as the new one', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    // 128 characters written as 256 code points
    const longest = 'e\u0301'.repeat(128);

    const answer = await here.change({ ...valid(account), newPassword: longest });
    expect(answer.statusCode, answer.body).toBe(204);
    await account.forgetCode();
    const renewed = await holding(api, cookieOf(answer));
    expect((await renewed.change({ currentPassword: longest, code: codeOf(account.key), newPassword: longest.normalize('NFC') })).statusCode).toBe(204);
  });

  it('is not held back by the limit on sign-in attempts', async () => {
    const api = await rig.running(LIMITED);
    const { account, here } = await person(api);
    const browser = await api.browser();
    await browser.post(LOGIN, { name: 'jordan', password: PASSWORD });
    expect((await browser.post(LOGIN, { name: 'jordan', password: PASSWORD })).statusCode).toBe(429);

    expect((await here.change(valid(account))).statusCode).toBe(204);
  });

  it('locks the account at the failure that is one too many, wrong passwords and codes together, and then checks nothing', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const wrong = attempt % 2 === 0 ? { currentPassword: WRONG_PASSWORD } : { code: wrongCodeOf(account.key) };
      expect((await here.change({ ...valid(account), ...wrong })).statusCode).toBe(400);
    }
    const before = await stored(api);

    const answer = await here.change(valid(account));

    expect(refusalOf(answer)).toEqual([429, 'RATE_LIMITED', 'locked', undefined]);
    const wait = (errorResponseSchema.parse(answer.json()).error.details as Details | undefined)?.retryAfterMs ?? 0;
    expect([wait > 14 * 60_000, wait <= 15 * 60_000, answer.headers['retry-after'] !== undefined]).toEqual([true, true, true]);
    expect([await stored(api), await live(api), (await here.me()).statusCode]).toEqual([before, 1, 200]);
    expect((await changes(api)).map((event) => event['action'])).toEqual(['auth.lockout']);
  });

  it('counts the failures of the break-glass account and never locks it', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api, 'administrator');
    await api.sql('UPDATE users SET break_glass = true WHERE id = $1', [account.id]);

    for (let attempt = 0; attempt < 11; attempt += 1) expect((await here.change({ ...valid(account), currentPassword: WRONG_PASSWORD })).statusCode).toBe(400);

    expect(await stored(api)).toMatchObject({ failed_attempts: 11, locked_until: null });
  });

  it('is denied to a person who signs in through a provider, and recorded', async () => {
    const api = await rig.running(SSO);
    const { id, here } = await providerPerson(api);

    expect(refusalOf(await here.change({ currentPassword: PASSWORD, code: '123456', newPassword: NEW_PASSWORD }))).toEqual([403, 'ACCESS_DENIED', undefined, undefined]);

    await vi.waitFor(async () => expect(await changes(api)).toMatchObject([{ actor_id: id, action: 'access.denied', result: 'denied' }]));
  });

  it('tells a call that was checked before the lock only that the account is locked, whichever factor was wrong', async () => {
    for (const factor of ['currentPassword', 'code'] as const) {
      const api = await rig.running(USERS);
      const { account, here } = await person(api);
      const held = await heldPerson(api, account.id);
      const changing = here.change({ ...valid(account), [factor]: factor === 'code' ? wrongCodeOf(account.key) : WRONG_PASSWORD });
      await held.waiting(1);
      // as ten failed sign-ins of the same moment do
      await api.sql(`UPDATE local_credentials SET locked_until = now() + interval '15 minutes'`);
      await held.letGo();

      expect(refusalOf(await changing)).toEqual([429, 'RATE_LIMITED', 'locked', undefined]);
      expect((await stored(api))?.['failed_attempts']).toBe(0);
    }
  });

  it('judges the lock as it stands after its waits, not as it was met', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const person_ = await heldPerson(api, account.id);
    const session = await heldSessions(api);
    const changing = here.change(valid(account));
    await person_.waiting(1);
    // set after the request read the account, and over before it has the session
    await api.sql(`UPDATE local_credentials SET failed_attempts = 3, locked_until = now() + interval '1 second'`);
    await person_.letGo();
    await session.waiting(1);
    await vi.waitFor(async () => expect(await api.sql('SELECT 1 FROM local_credentials WHERE locked_until <= now()')).toHaveLength(1), { timeout: 5000 });
    await session.letGo();

    expect((await changing).statusCode).toBe(204);
    expect((await stored(api))?.['failed_attempts']).toBe(0);
  });

  it.each([
    ['a right password', {}],
    ['a wrong password', { currentPassword: WRONG_PASSWORD }],
  ])('changes and counts nothing where the session reaches its idle end while the change waits for it, with %s', async (_, altered) => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    await api.sql('UPDATE users SET last_active_at = now() WHERE id = $1', [account.id]);
    await api.sql("UPDATE sessions SET idle_expires_at = now() + interval '3 seconds'");
    const held = await heldSessions(api);
    const before = await everything(api.sql);
    const changing = here.change({ ...valid(account), ...altered });
    await held.waiting(1);
    await vi.waitFor(async () => expect(await api.sql('SELECT 1 FROM sessions WHERE idle_expires_at <= now()')).toHaveLength(1), { timeout: 5000 });
    await held.letGo();

    expect(refusalOf(await changing)).toEqual([401, 'UNAUTHENTICATED', undefined, undefined]);
    const after = await everything(api.sql);
    expect([after.credentials, after.events]).toEqual([before.credentials, before.events]);
    expect(await api.sql('SELECT 1 FROM sessions')).toHaveLength(1);
  });

  it.each([
    ['from the same session', false],
    ['from another session of the person', true],
  ])('is made once of two changes under way at once %s, the other told its session is over', async (_, separate) => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const other = separate ? await signedIn(api, 'jordan', account) : here;
    const held = await heldPerson(api, account.id);
    // both were let in and checked, and wait for the person
    const both = [here.change(valid(account)), other.change(valid(account))];
    await held.waiting(2);
    await held.letGo();

    const answers = await Promise.all(both);

    expect(answers.map((answer) => answer.statusCode).sort()).toEqual([204, 401]);
    expect(answers.find((answer) => answer.statusCode === 401)?.headers['set-cookie']).toBeUndefined();
    expect([(await stored(api))?.['failed_attempts'], (await stored(api))?.['credential_version'], await live(api)]).toEqual([0, 2, 1]);
    expect((await changes(api)).map((event) => event['action'])).toEqual(['user.password.change']);
  });

  it.each([
    ['a right password', {}],
    ['a wrong password', { currentPassword: WRONG_PASSWORD }],
  ])('changes and counts nothing where the account was disabled first, with %s', async (_, altered) => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const held = await heldPerson(api, account.id);
    const disabling = api.command('disable', 'jordan');
    await held.waiting(1);
    const changing = here.change({ ...valid(account), ...altered });
    await held.waiting(2);
    const { password_hash, totp_last_step, failed_attempts } = (await stored(api)) ?? {};
    await held.letGo();

    expect((await disabling).code).toBe(0);
    expect(refusalOf(await changing)).toEqual([401, 'UNAUTHENTICATED', undefined, undefined]);
    expect(await stored(api)).toMatchObject({ password_hash, totp_last_step, failed_attempts });
    expect(await live(api)).toBe(0);
    expect((await changes(api)).filter((event) => event['action'] !== 'user.disable')).toEqual([]);
  });

  it.each([
    // what issuing a recovery link does to an account
    ['a recovery link ended every session and moved the credentials on', ['UPDATE sessions SET revoked_at = now() WHERE user_id = $1', 'UPDATE local_credentials SET credential_version = credential_version + 1 WHERE user_id = $1']],
    ['the credentials moved on and the session stayed', ['UPDATE local_credentials SET credential_version = credential_version + 1 WHERE user_id = $1']],
    ['the person signed out', ['UPDATE sessions SET revoked_at = now() WHERE user_id = $1']],
    ['the session reached its end', ["UPDATE sessions SET idle_expires_at = now() - interval '1 second' WHERE user_id = $1"]],
  ])('changes and counts nothing where, meanwhile, %s', async (_, statements) => {
    for (const altered of [{}, { currentPassword: WRONG_PASSWORD }]) {
      const api = await rig.running(USERS);
      const { account, here } = await person(api);
      const held = await heldPerson(api, account.id);
      const changing = here.change({ ...valid(account), ...altered });
      await held.waiting(1);
      for (const statement of statements) await held.client.query(statement, [account.id]);
      const before = await everything(held.read);
      await held.letGo();

      expect(refusalOf(await changing)).toEqual([401, 'UNAUTHENTICATED', undefined, undefined]);
      expect(await everything(api.sql)).toEqual(before);
    }
  });

  it('holds a sign-out back until the change that replaces the session is made', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const held = await heldWrite(api, account.id);
    const changing = here.change(valid(account));
    await held.waiting(1);
    const [writer] = await api.sql(BEHIND, [held.pid]);
    const leaving = api.app().inject({ method: 'POST', url: '/v1/auth/logout', headers: here.headers });
    // the sign-out waits for the change itself, which holds the session it asks to end
    await vi.waitFor(async () => expect(await api.sql(BEHIND, [writer?.['pid']])).toHaveLength(1), { timeout: 5000 });
    await held.letGo();

    expect((await changing).statusCode).toBe(204);
    expect((await leaving).statusCode).toBe(204);
    // the sign-out found its session already ended, so nothing says it ended one
    expect([await live(api), await api.sql("SELECT 1 FROM audit_events WHERE action = 'auth.signout'")]).toEqual([1, []]);
  });

  it('keeps no password, code, token or hash where it should not be, in an answer, a log line or a row', async () => {
    const api = await rig.running(USERS);
    const { account, here } = await person(api);
    const code = codeOf(account.key);
    const wrongCode = wrongCodeOf(account.key);
    const bodies = [
      { currentPassword: WRONG_PASSWORD, code, newPassword: NEW_PASSWORD },
      { currentPassword: PASSWORD, code: wrongCode, newPassword: NEW_PASSWORD },
      { currentPassword: PASSWORD, code, newPassword: 'tiny-secret' },
      { currentPassword: PASSWORD, code, newPassword: NEW_PASSWORD, extra: PASSWORD },
    ];
    const answers = [];
    for (const body of bodies) answers.push(await here.change(body));
    const done = await here.change({ currentPassword: PASSWORD, code, newPassword: NEW_PASSWORD });
    expect([...answers.map((answer) => answer.statusCode), done.statusCode]).toEqual([400, 400, 400, 400, 204]);

    // bytes as text, so a secret kept as bytes would be seen too
    const written = async (table: string) =>
      JSON.stringify(await api.sql(`SELECT * FROM ${table}`), (_, value: unknown) => (typeof value === 'object' && value !== null && 'type' in value && value.type === 'Buffer' && 'data' in value ? Buffer.from(value.data as number[]).toString('latin1') : value));
    const hash = String((await stored(api))?.['password_hash']);
    const elsewhere = [JSON.stringify(answers.map((answer) => [answer.headers, answer.body])), api.logged(), await written('audit_events'), await written('sessions'), await written('user_invites'), await written('users')];
    const credentials = await written('local_credentials');
    const token = cookieOf(done).split('=')[1] ?? '';
    for (const secret of [PASSWORD, WRONG_PASSWORD, NEW_PASSWORD, 'tiny-secret', token, here.cookie.split('=')[1] ?? '']) {
      expect([...elsewhere, credentials].filter((text) => text.includes(secret)), secret).toEqual([]);
    }
    // six digits on their own, not a part of a longer number
    for (const sent of [code, wrongCode]) expect([...elsewhere, credentials].filter((text) => new RegExp(`(?<![0-9])${sent}(?![0-9])`).test(text)), sent).toEqual([]);
    expect([elsewhere.filter((text) => text.includes(hash)), credentials.includes(hash)]).toEqual([[], true]);
    expect([done.body, JSON.stringify(done.headers).includes(token)]).toEqual(['', true]);
  });

  it('is told the server is busy where no place to hash comes free, and is dropped when its caller goes', async () => {
    const real = createHashingQueue({ atOnce: 1, waiting: 1, waitMs: 60_000 });
    const asked: ReturnType<HashingQueue['run']>[] = [];
    const hashing: HashingQueue = {
      run: <T>(work: () => Promise<T>, signal?: AbortSignal) => {
        const run = real.run(work, signal);
        asked.push(run);
        return run;
      },
    };
    const api = await rig.running(USERS, { hashing });
    const { account, here } = await person(api);
    const before = await stored(api);
    let release = () => {};
    const held = real.run(() => new Promise<void>((resolve) => (release = resolve)));
    const already = asked.length;

    const leaving = overHttp(api, here.headers, { currentPassword: WRONG_PASSWORD, code: wrongCodeOf(account.key), newPassword: NEW_PASSWORD });
    await vi.waitFor(() => expect(asked).toHaveLength(already + 1), { timeout: 5000 });
    const busy = await here.change(valid(account));

    expect(refusalOf(busy)).toEqual([429, 'RATE_LIMITED', 'busy', undefined]);
    expect([errorResponseSchema.parse(busy.json()).error.details, busy.headers['retry-after']]).toEqual([{ reason: 'busy', retryAfterMs: 1000 }, '1']);
    leaving.destroy();
    await expect(asked[already]).resolves.toEqual({ ok: false, reason: 'cancelled' });
    release();
    await held;
    expect([await stored(api), await live(api), await changes(api)]).toEqual([before, 1, []]);
  });

  it('is told the account is locked where the lock lands as it gets its place to hash, and counts nothing', async () => {
    const real = createHashingQueue();
    let lockFirst: (() => Promise<unknown>) | undefined;
    const hashing: HashingQueue = {
      run: <T>(work: () => Promise<T>, signal?: AbortSignal) =>
        real.run(async () => {
          await lockFirst?.();
          return work();
        }, signal),
    };
    const api = await rig.running(USERS, { hashing });
    const { account, here } = await person(api);
    lockFirst = () => api.sql(`UPDATE local_credentials SET locked_until = now() + interval '15 minutes'`);

    expect(refusalOf(await here.change({ ...valid(account), currentPassword: WRONG_PASSWORD }))).toEqual([429, 'RATE_LIMITED', 'locked', undefined]);
    expect([(await stored(api))?.['failed_attempts'], await live(api), await changes(api)]).toEqual([0, 1, []]);
  });

  it('is told the account is locked, not that the server is busy, where the lock landed while it waited to hash', async () => {
    const real = createHashingQueue();
    let giveUp: (() => void) | undefined;
    let full = false;
    const hashing: HashingQueue = {
      run: <T>(work: () => Promise<T>, signal?: AbortSignal) =>
        full ? new Promise<{ ok: false; reason: 'busy' }>((resolve) => (giveUp = () => resolve({ ok: false, reason: 'busy' }))) : real.run(work, signal),
    };
    const api = await rig.running(USERS, { hashing });
    const { account, here } = await person(api);
    full = true;
    const changing = here.change(valid(account));
    await vi.waitFor(() => expect(giveUp).toBeDefined(), { timeout: 5000 });
    await api.sql(`UPDATE local_credentials SET locked_until = now() + interval '15 minutes'`);
    giveUp?.();

    const answer = await changing;
    expect(refusalOf(answer)).toEqual([429, 'RATE_LIMITED', 'locked', undefined]);
    expect((errorResponseSchema.parse(answer.json()).error.details as Details | undefined)?.retryAfterMs).toBeGreaterThan(14 * 60_000);
  });

  it.each([
    ['the person signed out', 'UPDATE sessions SET revoked_at = now() WHERE user_id = $1'],
    ['the credentials moved on', 'UPDATE local_credentials SET credential_version = credential_version + 1 WHERE user_id = $1'],
  ])('is told its session is over, not that the server is busy, where %s while it waited to hash', async (_, statement) => {
    const real = createHashingQueue();
    let giveUp: (() => void) | undefined;
    let full = false;
    const hashing: HashingQueue = {
      run: <T>(work: () => Promise<T>, signal?: AbortSignal) =>
        full ? new Promise<{ ok: false; reason: 'busy' }>((resolve) => (giveUp = () => resolve({ ok: false, reason: 'busy' }))) : real.run(work, signal),
    };
    const api = await rig.running(USERS, { hashing });
    const { account, here } = await person(api);
    full = true;
    const changing = here.change(valid(account));
    await vi.waitFor(() => expect(giveUp).toBeDefined(), { timeout: 5000 });
    await api.sql(statement, [account.id]);
    giveUp?.();

    expect(refusalOf(await changing)).toEqual([401, 'UNAUTHENTICATED', undefined, undefined]);
  });
});

describe('who has a password', () => {
  it('is said of a local account, and not where there is no sign-in', async () => {
    const api = await rig.running(USERS);
    const { here } = await person(api);
    expect(meResponseSchema.parse((await here.me()).json()).principal.localAccount).toBe(true);

    const plain = await rig.running(NONE);
    const me = await plain.app().inject({ url: '/v1/me', headers: { host: HOST } });
    expect(Object.keys(meResponseSchema.parse(me.json()).principal).sort()).toEqual(['displayName', 'id', 'role']);
  });

  it('is said of the break-glass account in SSO mode, and of nobody the provider signs in', async () => {
    const api = await rig.running(SSO);
    const { here } = await providerPerson(api);
    expect(Object.keys(meResponseSchema.parse((await here.me()).json()).principal).sort()).toEqual(['displayName', 'id', 'role']);

    const id = '0197a000-0000-7000-8000-000000000002';
    await api.sql("INSERT INTO users (id, issuer, subject, display_name, role, login_name, break_glass) VALUES ($1, 'local', 'break-glass', 'Kit', 'administrator', 'kit', true)", [id]);
    // only that there are credentials is read here, so these open nothing
    await api.sql("INSERT INTO local_credentials (user_id, password_hash, totp_secret, password_changed_at) VALUES ($1, 'no-hash', '\\x00', now())", [id]);
    const kit = await sessionOf(api, id);
    expect(meResponseSchema.parse((await kit.me()).json()).principal.localAccount).toBe(true);
  });
});
