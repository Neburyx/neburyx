import { errorResponseSchema, localLoginResponseSchema, type AuditSink } from '@neburyx/contracts';
import { createHashingQueue, createMemoryLoginChallenges, passwordStep, type LocalSignIn } from '@neburyx/ee-auth/testing';
import { describe, expect, it, vi } from 'vitest';
import { rows, testPool } from '../testing/database.js';
import { codeOf, LOGIN, MFA, ORIGIN, PASSWORD, useSignInRig, WRONG_PASSWORD, wrongCodeOf } from '../testing/sign-in-rig.js';
import { TOTP_KEY, USER_BASED } from '../testing/totp-key.js';

const rig = useSignInRig({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const { mappingFile, opened } = rig;

const WIDE = { per_name: 100, per_address: 1000 };
const file = (name: string, auth: object, server: object = {}) => mappingFile(name, { auth: { ...USER_BASED, ...auth }, server: { public_url: ORIGIN, ...server } });
// the lockout cases sign in more often than the limits of requests allow
const LOCKING = file('locking', { lockout: { attempts: 3 }, sign_in_limits: WIDE });
const COUNTING = file('counting', { sign_in_limits: WIDE });
const BY_NAME = file('by-name', { sign_in_limits: { per_name: 2, per_address: 1000 } });
const TOTAL = file('total', { sign_in_limits: { per_name: 100, per_address: 1000, total: 10 } });
const DIRECT = file('direct', { sign_in_limits: { per_name: 100, per_address: 2 } });
// 10.0.0.1 stands for a proxy the operator trusts
const PROXIED = file('proxied', { sign_in_limits: { per_name: 100, per_address: 2 } }, { trusted_proxies: ['10.0.0.1/32'] });
const DEFAULTS = file('defaults', {});
const PROXY = { trusted_proxies: ['10.0.0.1/32'] };
const BY_NAME_PROXIED = file('by-name-proxied', { sign_in_limits: { per_name: 2, per_address: 1000 } }, PROXY);
const TOTAL_PROXIED = file('total-proxied', { sign_in_limits: { per_name: 100, per_address: 1000, total: 10 } }, PROXY);

type Api = Awaited<ReturnType<typeof rig.running>>;
type Person = Awaited<ReturnType<Api['browser']>>;

const running = async (path: string) => {
  const api = await rig.running(path);
  const credentials = (name: string) => api.sql('SELECT c.failed_attempts AS count, c.locked_until > clock_timestamp() AS locked, round(extract(epoch FROM c.locked_until - clock_timestamp()) / 60) AS minutes FROM local_credentials c JOIN users u ON u.id = c.user_id WHERE u.login_name = $1', [name]).then(([row]) => row);
  const lockouts = () => api.sql("SELECT actor_id, actor_role, action, result FROM audit_events WHERE action = 'auth.lockout'");
  return { ...api, credentials, lockouts };
};

const wrongPassword = (person: Person, name = 'sam') => person.login(name, WRONG_PASSWORD);
const statusOf = async (person: Person, name: string) => (await person.post(LOGIN, { name, password: PASSWORD })).statusCode;
const refusalOf = async (person: Person, name: string) => {
  const response = await person.post(LOGIN, { name, password: PASSWORD });
  return { status: response.statusCode, after: response.headers['retry-after'], error: errorResponseSchema.parse(response.json()).error };
};

describe('an account after repeated failures', () => {
  it('is locked for the set time by wrong passwords and wrong codes together, once, and says so to no one', async () => {
    const api = await running(LOCKING);
    const sam = await api.account('sam');
    const person = await api.browser();

    await wrongPassword(person);
    const challenge = await person.login('sam');
    const made = await person.login('sam');
    await person.mfa(challenge, wrongCodeOf(sam.key));
    expect(await api.credentials('sam')).toMatchObject({ count: 2, locked: null });
    await wrongPassword(person);

    expect(await api.credentials('sam')).toMatchObject({ count: 0, locked: true, minutes: '15' });
    await vi.waitFor(async () => expect(await api.lockouts()).toEqual([{ actor_id: sam.id, actor_role: 'investigator', action: 'auth.lockout', result: 'success' }]));
    expect(api.logged().match(/identity\.account_locked/g)).toHaveLength(1);
    expect(api.logged()).toContain(sam.id);
    // the right password and code now get the one failure, as does a challenge made before the lock
    for (const held of [await person.login('sam'), made]) {
      const answer = await person.mfa(held, codeOf(sam.key));
      expect([answer.statusCode, answer.json().error.details]).toEqual([400, { reason: 'sign-in-failed' }]);
      await sam.forgetCode();
    }
    await wrongPassword(person);
    await person.mfa(await person.login('sam'), wrongCodeOf(sam.key));
    expect(await api.credentials('sam')).toMatchObject({ count: 0, minutes: '15' });
    expect(await api.lockouts()).toHaveLength(1);
    expect(await api.sessions()).toEqual([]);

    await api.restart();
    expect(await api.credentials('sam')).toMatchObject({ locked: true });
  });

  it('is not locked, and not counted, by right passwords and codes that fail only because the key of the authenticators was changed, and the log names the cause', async () => {
    const api = await running(LOCKING);
    const sam = await api.account('sam');
    const person = await api.browser();
    const [kept] = await api.sql('SELECT encode(totp_secret, $2) AS hex FROM local_credentials WHERE user_id = $1', [sam.id, 'hex']);
    await api.sql("UPDATE local_credentials SET totp_secret = decode('01' || repeat('ab', 60), 'hex') WHERE user_id = $1", [sam.id]);

    // the same failure as a wrong code gives, four times: one more than the lock takes
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const answer = await person.mfa(await person.login('sam'), codeOf(sam.key));
      expect([answer.statusCode, answer.json().error.details]).toEqual([400, { reason: 'sign-in-failed' }]);
      await sam.forgetCode();
    }

    expect(await api.credentials('sam')).toMatchObject({ count: 0, locked: null });
    expect(await api.lockouts()).toEqual([]);
    expect(api.logged()).not.toContain('identity.account_locked');
    expect(api.logged().match(/identity\.authenticator_key_mismatch/g)).toHaveLength(4);
    expect(api.logged()).toContain(sam.id);
    expect(await api.sessions()).toEqual([]);
    // each refusal is still recorded
    expect(await api.sql("SELECT actor_id, result FROM audit_events WHERE action = 'auth.signin' AND result = 'refused'")).toEqual(Array.from({ length: 4 }, () => ({ actor_id: sam.id, result: 'refused' })));
    // with the key back, the same person signs in
    await api.sql("UPDATE local_credentials SET totp_secret = decode($2, 'hex') WHERE user_id = $1", [sam.id, kept?.['hex']]);
    expect((await person.mfa(await person.login('sam'), codeOf(sam.key))).statusCode).toBe(204);
  });

  it('is locked by failures that arrive together, with one event', async () => {
    const api = await running(LOCKING);
    await api.account('sam');
    const person = await api.browser();

    await Promise.all(Array.from({ length: 8 }, () => wrongPassword(person)));

    expect(await api.credentials('sam')).toMatchObject({ count: 0, locked: true });
    await vi.waitFor(async () => expect(await api.lockouts()).toHaveLength(1));
    expect(api.logged().match(/identity\.account_locked/g)).toHaveLength(1);
  });

  it('counts every failure that arrives together, also where the database begins transactions as repeatable read', async () => {
    const api = await running(COUNTING);
    await api.account('sam');
    await rows(api.database.adminUrl, `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET default_transaction_isolation = ''repeatable read''', current_database()); END $$`);
    await api.restart();
    const person = await api.browser();

    const pool = testPool(api.database.ownerUrl);
    opened.push(() => pool.end());
    const other = await pool.connect();
    let held = true;
    const release = async () => {
      if (!held) return;
      held = false;
      await other.query('ROLLBACK');
      other.release();
    };
    opened.push(release);
    await other.query('BEGIN');
    // the three wait here to count, so their transactions overlap for certain
    await other.query('SELECT 1 FROM local_credentials FOR UPDATE');
    const asked = Promise.all(Array.from({ length: 3 }, () => wrongPassword(person).then((challenge) => challenge)));
    await vi.waitFor(async () => expect((await api.sql('SELECT count(*)::int AS waiting FROM pg_locks WHERE NOT granted'))[0]).toEqual({ waiting: 3 }), { timeout: 5000 });
    await release();
    await asked;

    expect(await api.credentials('sam')).toMatchObject({ count: 3 });
    expect((await rows(api.database.appUrl, 'SHOW default_transaction_isolation'))[0]).toEqual({ default_transaction_isolation: 'repeatable read' });
  });

  it('writes once for every password step, whoever is named and whether or not the password is right', async () => {
    const api = await running(COUNTING);
    await api.account('sam');
    const person = await api.browser();
    const written = async () => Number((await api.sql('SELECT COALESCE(sum(written + 1), 0) AS n FROM sign_in_commits'))[0]?.['n']);
    const before = await written();

    await person.login('sam');
    await person.login('sam', WRONG_PASSWORD);
    await person.login('nobody');

    expect((await written()) - before).toBe(3);
  });

  it('counts again from nothing after a success, and after the lock is over', async () => {
    const api = await running(LOCKING);
    const sam = await api.account('sam');
    const person = await api.browser();
    const succeed = async () => {
      await sam.forgetCode();
      const browser = await api.browser();
      return (await browser.mfa(await browser.login('sam'), codeOf(sam.key))).statusCode;
    };

    await wrongPassword(person);
    await wrongPassword(person);
    expect(await succeed()).toBe(204);
    expect(await api.credentials('sam')).toMatchObject({ count: 0 });

    for (let tries = 0; tries < 3; tries += 1) await wrongPassword(person);
    expect(await succeed()).toBe(400);
    await api.sql("UPDATE local_credentials SET locked_until = clock_timestamp() - interval '1 second'");
    await wrongPassword(person);
    expect(await api.credentials('sam')).toMatchObject({ count: 1, locked: false });
    expect(await succeed()).toBe(204);
    expect(await api.credentials('sam')).toMatchObject({ count: 0 });
  });

  it('counts nothing for a name that is unknown, disabled or has no authenticator, nor for a challenge that cannot be used', async () => {
    const api = await running(LOCKING);
    const sam = await api.account('sam');
    for (const name of ['gone', 'unenrolled']) await api.account(name);
    await api.sql("UPDATE users SET status = 'disabled' WHERE login_name = 'gone'");
    await api.sql("UPDATE local_credentials SET totp_enrolled_at = NULL WHERE user_id = (SELECT id FROM users WHERE login_name = 'unenrolled')");
    const person = await api.browser();

    for (const name of ['nobody', 'gone', 'unenrolled', 'not a name!']) for (let tries = 0; tries < 3; tries += 1) await wrongPassword(person, name);
    // another browser's challenge is refused without being a guess at the code
    await (await api.browser()).mfa(await person.login('sam'), wrongCodeOf(sam.key));
    await person.mfa('A'.repeat(43), wrongCodeOf(sam.key));

    expect(await api.sql('SELECT sum(failed_attempts)::int AS count, count(locked_until)::int AS locks FROM local_credentials')).toEqual([{ count: 0, locks: 0 }]);
    expect(await api.lockouts()).toEqual([]);
  });

  it('stays locked when its event cannot be written', async () => {
    const api = await running(LOCKING);
    await api.account('sam');
    const person = await api.browser();
    await api.sql(`REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM "${api.database.appRole}"`);

    for (let tries = 0; tries < 3; tries += 1) await wrongPassword(person);

    expect(await api.credentials('sam')).toMatchObject({ locked: true });
  });
});

describe('the settings', () => {
  it('stop the start when one is outside its bounds, naming the key', async () => {
    for (const [name, auth, key] of [['bad-lockout', { lockout: { attempts: 1 } }, 'auth.lockout.attempts'], ['bad-limits', { sign_in_limits: { total: 1 } }, 'auth.sign_in_limits.total']] as const) {
      await expect(rig.running(file(name, auth))).rejects.toThrow(`${key} is not a value that is allowed`);
    }
  });
});

describe('the limits on requests', () => {
  it('holds one name to its limit, in any case, whether or not anybody has it', async () => {
    const api = await running(BY_NAME);
    await api.account('sam');
    const person = await api.browser();
    const answers = [];
    for (const names of [['sam', 'SAM', 'Sam'], ['nobody', 'NOBODY', 'Nobody']]) {
      expect([await statusOf(person, names[0] ?? ''), await statusOf(person, names[1] ?? '')]).toEqual([200, 200]);
      const { status, after, error } = await refusalOf(person, names[2] ?? '');
      expect(Number(after)).toBeGreaterThan(0);
      expect(error.details).toEqual({ retryAfterMs: expect.any(Number) });
      answers.push({ status, code: error.code, message: error.message });
    }
    expect(answers).toEqual([{ status: 429, code: 'RATE_LIMITED', message: answers[0]?.message }, answers[0]]);

    // a request that is refused for its shape or proof counts towards nothing
    for (let tries = 0; tries < 3; tries += 1) {
      expect((await person.post(LOGIN, { name: 'ada' })).statusCode).toBe(400);
      expect((await person.post(LOGIN, { name: 'ada', password: PASSWORD }, { 'x-neburyx-proof': 'wrong' })).statusCode).toBe(403);
    }
    expect(await statusOf(person, 'ada')).toBe(200);
  });

  it('says it is busy once everybody together reaches the limit, and records none of it', async () => {
    const api = await running(TOTAL);
    const person = await api.browser();
    for (let at = 0; at < 10; at += 1) expect(await statusOf(person, `name-${at}`)).toBe(200);
    const written = () => api.sql('SELECT count(*)::int AS events FROM audit_events');
    const before = await written();

    const { status, error } = await refusalOf(person, 'name-10');

    expect([status, error.details]).toEqual([429, { reason: 'busy', retryAfterMs: expect.any(Number) }]);
    expect(await written()).toEqual(before);
    expect(api.logged()).not.toContain('name-10');
  });

  it('starts again after a restart, which also ends a sign-in in progress', async () => {
    const api = await running(BY_NAME);
    const sam = await api.account('sam');
    const person = await api.browser();
    const challenge = await person.login('sam');
    await person.login('sam');
    expect(await statusOf(person, 'sam')).toBe(429);

    await api.restart();
    const again = await api.browser();

    expect((await again.mfa(challenge, codeOf(sam.key))).statusCode).toBe(400);
    expect(await statusOf(again, 'sam')).toBe(200);
  });

  it('refuses before it reads, hashes or opens a challenge', async () => {
    const api = await running(DEFAULTS);
    const pool = testPool(api.database.appUrl);
    opened.push(() => pool.end());
    const queue = createHashingQueue();
    let hashed = 0;
    const challenges = createMemoryLoginChallenges();
    const unused: AuditSink = { record: () => Promise.reject(new Error('a password step records nothing')) };
    const signIn: LocalSignIn = {
      pool,
      accounts: 'every',
      totpKey: Buffer.from(TOTP_KEY, 'base64'),
      hashing: { run: (work, signal) => ((hashed += 1), queue.run(work, signal)) },
      challenges,
      sessions: { issue: () => Promise.reject(new Error('a password step starts no session')) },
      writer: unused,
      refusalAudit: unused,
      onUnrecorded: () => undefined,
      throttle: { admit: () => Promise.resolve({ admitted: false, limit: 'name', retryAfterMs: 5000 }), admitBreakGlass: () => Promise.reject(new Error('every account signs in here')), admitBreakGlassChange: () => Promise.reject(new Error('no password is changed here')), countBreakGlassFailure: () => Promise.reject(new Error('no code is judged here')), breakGlassEpoch: () => Promise.reject(new Error('no code is judged here')), forgetBreakGlass: () => undefined },
      allows: () => true,
      lockout: { attempts: 10, minutes: 15 },
      onLocked: () => Promise.reject(new Error('nothing is locked here')),
      onAuthenticatorUnopenable: () => undefined,
    };
    // any read would now fail
    await api.sql(`REVOKE SELECT ON users FROM "${api.database.appRole}"`);

    await expect(passwordStep(signIn, { name: 'sam', password: PASSWORD }, { preSession: 'p', clientAddress: undefined, traceId: 't' })).rejects.toMatchObject({ code: 'RATE_LIMITED', retryAfterMs: 5000 });

    expect([hashed, challenges.contents().size]).toEqual([0, 0]);
  });

  it('holds one address to its limit, whatever it says it forwards for', async () => {
    const api = await running(DIRECT);
    const first = await api.browser({ remoteAddress: '203.0.113.5', forwardedFor: '198.51.100.1' });
    const forged = await api.browser({ remoteAddress: '203.0.113.5', forwardedFor: '198.51.100.2' });
    const mapped = await api.browser({ remoteAddress: '::ffff:203.0.113.5' });
    const other = await api.browser({ remoteAddress: '203.0.113.6' });

    expect([await statusOf(first, 'a'), await statusOf(forged, 'b')]).toEqual([200, 200]);
    expect([await statusOf(forged, 'c'), await statusOf(mapped, 'd'), await statusOf(other, 'e')]).toEqual([429, 429, 200]);
    const { error } = await refusalOf(first, 'f');
    expect(error.details).toEqual({ retryAfterMs: expect.any(Number) });
  });

  it('counts the clients behind a trusted proxy apart, by the /64 for IPv6', async () => {
    const api = await running(PROXIED);
    const behind = (address: string) => api.browser({ remoteAddress: '10.0.0.1', forwardedFor: address });
    const [one, two, three, sixth] = [await behind('198.51.100.1'), await behind('198.51.100.2'), await behind('2001:db8:1:2::1'), await behind('2001:db8:1:2::2')];

    expect([await statusOf(one, 'a'), await statusOf(one, 'b'), await statusOf(one, 'c')]).toEqual([200, 200, 429]);
    expect([await statusOf(two, 'd'), await statusOf(three, 'e'), await statusOf(sixth, 'f'), await statusOf(sixth, 'g')]).toEqual([200, 200, 200, 429]);
    // a hop the proxy did not add is not believed
    const chained = await behind('192.0.2.9, 198.51.100.1');
    expect(await statusOf(chained, 'h')).toBe(429);
  });

  it('holds a name and everybody to their limits also behind a trusted proxy', async () => {
    const byName = await running(BY_NAME_PROXIED);
    const behind = (api: Api, address: string) => api.browser({ remoteAddress: '10.0.0.1', forwardedFor: address });
    expect([await statusOf(await behind(byName, '198.51.100.1'), 'sam'), await statusOf(await behind(byName, '198.51.100.2'), 'sam')]).toEqual([200, 200]);
    expect((await refusalOf(await behind(byName, '198.51.100.3'), 'sam')).error.details).toEqual({ retryAfterMs: expect.any(Number) });

    const all = await running(TOTAL_PROXIED);
    for (let at = 0; at < 10; at += 1) expect(await statusOf(await behind(all, `198.51.100.${at}`), `name-${at}`)).toBe(200);
    expect((await refusalOf(await behind(all, '198.51.100.10'), 'name-10')).error.details).toMatchObject({ reason: 'busy' });
  });

  it('keeps no more than the total of any count through a flood of new names and addresses, and drops them when their time is over', async () => {
    const api = await running(TOTAL_PROXIED);
    for (let at = 0; at < 40; at += 1) await statusOf(await api.browser({ remoteAddress: '10.0.0.1', forwardedFor: `203.0.113.${at}` }), `flood-${at}`);
    expect(api.counted()).toEqual([10, 10, 1, 0, 0]);

    api.later(60_000);
    expect(await statusOf(await api.browser({ remoteAddress: '10.0.0.1', forwardedFor: '198.51.100.1' }), 'sam')).toBe(200);

    expect(api.counted()).toEqual([1, 1, 1, 0, 0]);
  });

  it('does not limit the code step, which the challenge bounds', async () => {
    const api = await running(BY_NAME);
    const sam = await api.account('sam');
    const person = await api.browser();
    const challenges = [await person.login('sam'), await person.login('sam')];

    for (let tries = 0; tries < 5; tries += 1) expect((await person.post(MFA, { challenge: 'A'.repeat(43), code: '123456' })).statusCode).toBe(400);
    expect((await person.mfa(challenges[1] ?? '', codeOf(sam.key))).statusCode).toBe(204);
  });

  it('answers a login as usual below every limit', async () => {
    const api = await running(DEFAULTS);
    const person = await api.browser();

    const response = await person.post(LOGIN, { name: 'nobody', password: PASSWORD });

    expect(localLoginResponseSchema.safeParse(response.json()).success).toBe(true);
  });
});
