import { createHash } from 'node:crypto';
import { openedLinkSchema, type AuditSink, type OpenedLink } from '@neburyx/contracts';
import { acceptInvite, createHashingQueue, loadCommonPasswords, openRecovery, replaceAuthenticator, resetPassword, totpStepAt, type Recovery } from '@neburyx/ee-auth/testing';
import { describe, expect, it, vi } from 'vitest';
import { testPool } from '../testing/database.js';
import { codeAt, codeOf, LOGIN, ORIGIN, PASSWORD, useSignInRig, wrongCodeOf } from '../testing/sign-in-rig.js';
import { TOTP_KEY, USER_BASED } from '../testing/totp-key.js';

const REDEEM = '/v1/auth/local/links/redeem';
const NEW_PASSWORD = 'a second synthetic phrase altogether';
const rig = useSignInRig({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
// the lockout cases need fewer failures than the default, and sign in more often than the limits allow
const FILE = rig.mappingFile('recovery', { auth: { ...USER_BASED, lockout: { attempts: 3 }, sign_in_limits: { per_name: 100, per_address: 1000 } }, server: { public_url: ORIGIN } });

type Kind = 'password' | 'authenticator';
type MfaLink = Extract<OpenedLink, { readonly purpose: 'mfa_reset' }>;

async function withSam() {
  const api = await rig.running(FILE);
  const sam = await api.account('sam');
  const person = await api.browser();

  const link = async (kind: Kind = 'password', name = 'sam'): Promise<string> => {
    const run = await api.command('recovery-link', '--reset', kind, name);
    const token = /#t=([A-Za-z0-9_-]{43})$/m.exec(run.stdout)?.[1];
    if (token === undefined) throw new Error(run.stderr);
    return token;
  };
  const redeem = (body: object, more: Record<string, string> = {}) => person.post(REDEEM, body, more);
  const open = async (token: string): Promise<MfaLink> => (await redeem({ token })).json() as MfaLink;

  /** The finishing forms, each with the right factor unless told otherwise. */
  const passwordForm = (token: string, more: object = {}) => ({ token, password: NEW_PASSWORD, code: codeOf(sam.key), ...more });
  const authenticatorForm = (token: string, opened: MfaLink, more: object = {}) => ({ token, currentPassword: PASSWORD, code: codeOf(opened.authenticator.key), ticket: opened.ticket, ...more });

  /** Whether the password and a code of the key sign in, spending no step the test still wants. */
  const signsIn = async (password: string, key: string): Promise<boolean> => {
    await sam.forgetCode();
    const browser = await api.browser();
    const login = await browser.post(LOGIN, { name: 'sam', password });
    const answer = await browser.mfa((login.json() as { challenge: string }).challenge, codeOf(key));
    await sam.forgetCode();
    return answer.statusCode === 204;
  };

  const credentials = async () => (await api.sql('SELECT password_hash, totp_secret, totp_enrolled_at, totp_last_step, password_changed_at, credential_version, failed_attempts, locked_until IS NOT NULL AS locked FROM local_credentials WHERE user_id = $1', [sam.id]))[0] ?? {};
  const openLinks = () => api.sql("SELECT purpose FROM user_invites WHERE purpose <> 'invite' AND used_at IS NULL AND revoked_at IS NULL");
  /** Everything a refused finishing call that counts nothing leaves as it was. */
  const state = async () => ({ credentials: await credentials(), links: await openLinks(), sessions: await api.sql('SELECT revoked_at FROM sessions'), redeemed: await api.sql("SELECT action FROM audit_events WHERE action LIKE '%.redeem' AND action <> 'user.invite.redeem'") });

  return { ...api, sam, person, link, redeem, open, passwordForm, authenticatorForm, signsIn, credentials, openLinks, state };
}

const answerOf = (response: { statusCode: number; json: () => unknown }) => {
  const { error } = response.json() as { error: { code: string; details?: { reason?: string } } };
  return [response.statusCode, error.code, ...(error.details?.reason === undefined ? [] : [error.details.reason])];
};
const DEAD = [404, 'NOT_FOUND'];
const refused = (reason: string) => [400, 'INVALID_REQUEST', reason];

describe('one route for every kind of link', () => {
  it('opens each link as what it is for and uses nothing up, naming nobody for a password reset', async () => {
    const api = await withSam();
    const invited = await api.command('invite', '--role', 'viewer', 'ada');
    const inviteToken = /#t=([A-Za-z0-9_-]{43})$/m.exec(invited.stdout)?.[1] ?? '';
    expect(openedLinkSchema.parse((await api.redeem({ token: inviteToken })).json()).purpose).toBe('invite');

    const password = await api.link('password');
    const answer = await api.redeem({ token: password });
    expect(Object.keys(openedLinkSchema.parse(answer.json()))).toEqual(['purpose', 'expiresAt']);
    expect(answer.json()).toMatchObject({ purpose: 'password_reset' });
    expect((await api.redeem({ token: password })).json()).toEqual(answer.json());

    const token = await api.link('authenticator');
    const [first, second] = [openedLinkSchema.parse(await api.open(token)), openedLinkSchema.parse(await api.open(token))];
    expect(Object.keys(first)).toEqual(['purpose', 'expiresAt', 'authenticator', 'ticket']);
    if (first.purpose !== 'mfa_reset' || second.purpose !== 'mfa_reset') throw new Error('not an authenticator reset');
    expect(second.authenticator.key).not.toBe(first.authenticator.key);
    expect(first.authenticator.uri).toContain(`sam?secret=${first.authenticator.key}`);
    expect(await api.openLinks()).toEqual([{ purpose: 'mfa_reset' }]);
  });

  it('finds no link for a finishing form of another purpose', async () => {
    const api = await withSam();
    const invited = await api.command('invite', '--role', 'viewer', 'ada');
    const invite = /#t=([A-Za-z0-9_-]{43})$/m.exec(invited.stdout)?.[1] ?? '';
    const reset = await api.link('password');
    const before = await api.state();
    const forms = (token: string) => ({
      invite: { token, password: NEW_PASSWORD, code: '123456', ticket: 'x' },
      password: api.passwordForm(token),
      authenticator: { token, currentPassword: PASSWORD, code: '123456', ticket: 'x' },
    });

    for (const body of [forms(invite).password, forms(invite).authenticator, forms(reset).invite, forms(reset).authenticator]) {
      expect(answerOf(await api.redeem(body)), Object.keys(body).join()).toEqual(DEAD);
    }
    expect(await api.state()).toEqual(before);
    expect((await api.redeem({ token: invite })).statusCode).toBe(200);

    const authenticator = await api.link('authenticator');
    const after = await api.state();
    for (const body of [forms(authenticator).invite, forms(authenticator).password]) {
      expect(answerOf(await api.redeem(body)), Object.keys(body).join()).toEqual(DEAD);
    }
    expect(await api.state()).toEqual(after);
  });

  it('refuses a body that is no form before any link is looked for', async () => {
    const api = await withSam();
    const token = 'A'.repeat(43);
    const bodies = [
      { token, currentPassword: PASSWORD, code: '123456' },
      { token, code: '123456' },
      { token, currentPassword: 'p'.repeat(129), code: '123456', ticket: 'x' },
      { token, password: NEW_PASSWORD, currentPassword: PASSWORD, code: '123456', ticket: 'x' },
    ];

    for (const body of bodies) expect(answerOf(await api.redeem(body)), Object.keys(body).join()).toEqual([400, 'INVALID_REQUEST']);
  });
});

describe('the built-in local user', () => {
  it.each(['password_reset', 'mfa_reset'])('has no usable %s link, even one written into the table', async (purpose) => {
    const api = await withSam();
    const token = 'B'.repeat(43);
    await api.sql(
      `INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at)
       SELECT gen_random_uuid(), $1, id, $2, id, now(), now() + interval '1 hour' FROM users WHERE issuer = 'local' AND subject = 'local' AND login_name IS NULL`,
      [purpose, createHash('sha256').update(token).digest()],
    );
    const before = await api.state();
    expect(before.links).toEqual([{ purpose }]);

    for (const body of [{ token }, api.passwordForm(token), { token, currentPassword: PASSWORD, code: '123456', ticket: 'x' }]) {
      expect(answerOf(await api.redeem(body)), Object.keys(body).join()).toEqual(DEAD);
    }
    expect(await api.state()).toEqual(before);
  });
});

describe('a password reset', () => {
  it('replaces the password once, ends every session and starts none, and is recorded', async () => {
    const api = await withSam();
    expect(await api.signsIn(PASSWORD, api.sam.key)).toBe(true);
    const token = await api.link();
    const waiting = await api.browser();
    const challenge = await waiting.login('sam');
    const before = await api.credentials();
    const code = codeOf(api.sam.key);

    const answer = await api.redeem(api.passwordForm(token, { code }));

    expect([answer.statusCode, answer.body, answer.headers['set-cookie'], answer.headers['cache-control']]).toEqual([204, '', undefined, 'no-store']);
    const after = await api.credentials();
    expect(after).toMatchObject({ credential_version: Number(before['credential_version']) + 1, failed_attempts: 0, locked: false, totp_secret: before['totp_secret'] });
    expect(after['password_hash']).not.toBe(before['password_hash']);
    expect(after['password_changed_at']).not.toEqual(before['password_changed_at']);
    expect(await api.openLinks()).toEqual([]);
    expect(await api.sql('SELECT user_id FROM sessions WHERE revoked_at IS NULL')).toEqual([]);
    expect(await api.sql("SELECT actor_id, actor_role, result, resource_type, detail FROM audit_events WHERE action = 'user.password_reset.redeem'")).toEqual([{ actor_id: api.sam.id, actor_role: 'investigator', result: 'success', resource_type: 'user_invite', detail: null }]);
    expect((await waiting.mfa(challenge, codeOf(api.sam.key))).statusCode).toBe(400);
    expect(await api.signsIn(PASSWORD, api.sam.key)).toBe(false);
    expect(await api.signsIn(NEW_PASSWORD, api.sam.key)).toBe(true);
    expect(answerOf(await api.redeem(api.passwordForm(token)))).toEqual(DEAD);
    expect(answerOf(await api.redeem({ token }))).toEqual(DEAD);
    const held = JSON.stringify([await api.sql('SELECT * FROM audit_events'), await api.sql('SELECT * FROM user_invites'), await api.sql('SELECT * FROM local_credentials')]) + api.logged();
    for (const secret of [token, NEW_PASSWORD]) expect(held).not.toContain(secret);
    expect(api.logged()).not.toContain(code);
  });

  describe('when the key of the authenticators was changed after the account was made', () => {
    /** What a stored authenticator is after another key was put in place: bytes the key of the application does not open. */
    const changeKey = (api: Awaited<ReturnType<typeof withSam>>) => api.sql("UPDATE local_credentials SET totp_secret = decode('01' || repeat('ab', 60), 'hex') WHERE user_id = $1", [api.sam.id]);

    it.each([
      ['with a good password', {}],
      ['with a password that breaks the rule', { password: 'short' }],
    ])('answers a password link as a dead one, opening or finishing %s, and counts nothing', async (_name, more) => {
      const api = await withSam();
      const token = await api.link();
      await changeKey(api);
      const before = await api.state();

      expect(answerOf(await api.redeem({ token }))).toEqual(DEAD);
      expect(answerOf(await api.redeem(api.passwordForm(token, { code: '123456', ...more })))).toEqual(DEAD);
      expect(await api.state()).toEqual(before);
      expect(api.logged()).not.toContain('handler_failed');
    });

    it('answers a locked account the same way, and keeps its lock', async () => {
      const api = await withSam();
      const token = await api.link();
      await changeKey(api);
      await api.sql("UPDATE local_credentials SET locked_until = clock_timestamp() + interval '1 hour'");
      const before = await api.state();

      expect(answerOf(await api.redeem({ token }))).toEqual(DEAD);
      expect(answerOf(await api.redeem(api.passwordForm(token, { code: '123456' })))).toEqual(DEAD);
      expect(await api.state()).toEqual(before);
      expect(api.logged()).not.toContain('handler_failed');
    });

    it('still replaces the authenticator, and then a new password link works', async () => {
      const api = await withSam();
      const lost = await api.link('authenticator');
      await changeKey(api);
      const opened = await api.open(lost);
      expect((await api.redeem(api.authenticatorForm(lost, opened))).statusCode).toBe(204);
      const token = await api.link();

      expect((await api.redeem({ token })).statusCode).toBe(200);
      expect((await api.redeem(api.passwordForm(token, { code: codeAt(opened.authenticator.key, totpStepAt(new Date()) + 1) }))).statusCode).toBe(204);
    });
  });

  it('judges the new password before the code, so a refused password spends and counts nothing', async () => {
    const api = await withSam();
    const token = await api.link();
    const before = await api.state();

    expect(answerOf(await api.redeem(api.passwordForm(token, { password: 'elevenchars', code: wrongCodeOf(api.sam.key) })))).toEqual(refused('password-too-short'));
    expect(answerOf(await api.redeem(api.passwordForm(token, { password: 'p'.repeat(129) })))).toEqual(refused('password-too-long'));

    expect(await api.state()).toEqual(before);
  });

  it('answers a locked account before it looks at the new password', async () => {
    const api = await withSam();
    const token = await api.link();
    await api.sql("UPDATE local_credentials SET locked_until = clock_timestamp() + interval '1 hour'");
    const before = await api.state();

    expect(answerOf(await api.redeem(api.passwordForm(token, { password: 'elevenchars' })))).toEqual(refused('code-not-correct'));
    expect(await api.state()).toEqual(before);
  });

  it('counts a wrong or used code and keeps the link, until the account locks', async () => {
    const api = await withSam();
    const used = codeOf(api.sam.key);
    const browser = await api.browser();
    expect((await browser.mfa(await browser.login('sam'), used)).statusCode).toBe(204);
    const token = await api.link();
    const unchanged = (await api.credentials())['password_hash'];

    expect(answerOf(await api.redeem(api.passwordForm(token, { code: used })))).toEqual(refused('code-not-correct'));
    expect(await api.credentials()).toMatchObject({ failed_attempts: 1, locked: false, password_hash: unchanged });
    expect(answerOf(await api.redeem(api.passwordForm(token, { code: wrongCodeOf(api.sam.key) })))).toEqual(refused('code-not-correct'));
    expect(answerOf(await api.redeem(api.passwordForm(token, { code: wrongCodeOf(api.sam.key) })))).toEqual(refused('code-not-correct'));
    expect(await api.credentials()).toMatchObject({ failed_attempts: 0, locked: true, password_hash: unchanged });
    await vi.waitFor(async () => expect(await api.sql("SELECT actor_id FROM audit_events WHERE action = 'auth.lockout'")).toEqual([{ actor_id: api.sam.id }]));

    // locked: the right code is answered as a wrong one and counts nothing, and the link still opens
    await api.sam.forgetCode();
    const locked = await api.state();
    expect(answerOf(await api.redeem(api.passwordForm(token)))).toEqual(refused('code-not-correct'));
    expect(await api.state()).toEqual(locked);
    expect((await api.redeem({ token })).statusCode).toBe(200);

    await api.sql('UPDATE local_credentials SET locked_until = NULL');
    expect((await api.redeem(api.passwordForm(token))).statusCode).toBe(204);
  });

  it.each(['expired', 'revoked', 'disabled account', 'altered'])('is a dead link when %s, and changes nothing', async (how) => {
    const api = await withSam();
    let token = await api.link();
    if (how === 'expired') await api.sql("UPDATE user_invites SET expires_at = clock_timestamp() - interval '1 second' WHERE purpose = 'password_reset'");
    if (how === 'revoked') await api.sql("UPDATE user_invites SET revoked_at = clock_timestamp() WHERE purpose = 'password_reset'");
    if (how === 'disabled account') await api.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [api.sam.id]);
    if (how === 'altered') token = `${token.slice(0, -1)}${token.endsWith('A') ? 'E' : 'A'}`;
    const before = await api.state();

    expect(answerOf(await api.redeem(api.passwordForm(token)))).toEqual(DEAD);
    expect(await api.state()).toEqual(before);
  });

  it('needs the pre-session proof', async () => {
    const api = await withSam();
    const token = await api.link();
    const before = await api.state();

    expect((await api.redeem(api.passwordForm(token), { 'x-neburyx-proof': '' })).statusCode).toBe(403);
    expect(await api.state()).toEqual(before);
  });

  it('succeeds once when two finish one link at the same moment', async () => {
    const api = await withSam();
    const token = await api.link();
    const form = api.passwordForm(token);

    const answers = await api.inLine(api.sam.id, () => api.redeem(form), () => api.redeem(form));

    expect(answers.map((answer) => answer.statusCode)).toEqual([204, 404]);
    expect(await api.sql("SELECT action FROM audit_events WHERE action = 'user.password_reset.redeem'")).toHaveLength(1);
  });

  it.each([
    ['the disable first', true],
    ['the reset first', false],
  ])('never changes the password of an account already disabled: %s', async (_order, disableFirst) => {
    const api = await withSam();
    const token = await api.link();
    const unchanged = (await api.credentials())['password_hash'];
    const disable = async () => (await api.command('disable', 'sam')).code;
    const reset = async () => (await api.redeem(api.passwordForm(token))).statusCode;

    const answers = await api.inLine(api.sam.id, disableFirst ? disable : reset, disableFirst ? reset : disable);

    expect(answers).toEqual(disableFirst ? [0, 404] : [204, 0]);
    expect((await api.credentials())['password_hash'] === unchanged).toBe(disableFirst);
    expect(await api.sql('SELECT status FROM users WHERE id = $1', [api.sam.id])).toEqual([{ status: 'disabled' }]);
  });

  it('changes nothing and keeps the link and the code when its event cannot be written', async () => {
    const api = await withSam();
    const token = await api.link();
    const form = api.passwordForm(token);
    const before = await api.state();
    await api.sql(`REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM "${api.database.appRole}"`);

    expect(answerOf(await api.redeem(form))).toEqual([503, 'AUDIT_UNAVAILABLE']);
    expect(await api.state()).toEqual(before);

    await api.sql(`GRANT EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) TO "${api.database.appRole}"`);
    expect((await api.redeem(form)).statusCode).toBe(204);
  });
});

describe('an authenticator reset', () => {
  it('replaces the authenticator once, keeps the password, and is recorded', async () => {
    const api = await withSam();
    expect(await api.signsIn(PASSWORD, api.sam.key)).toBe(true);
    const token = await api.link('authenticator');
    const opened = await api.open(token);
    await api.sql('UPDATE local_credentials SET failed_attempts = 2');
    const before = await api.credentials();
    const step = totpStepAt(new Date());

    const answer = await api.redeem(api.authenticatorForm(token, opened, { code: codeAt(opened.authenticator.key, step) }));

    expect([answer.statusCode, answer.body, answer.headers['set-cookie'], answer.headers['cache-control']]).toEqual([204, '', undefined, 'no-store']);
    const after = await api.credentials();
    expect(after).toMatchObject({ password_hash: before['password_hash'], password_changed_at: before['password_changed_at'], credential_version: Number(before['credential_version']) + 1, failed_attempts: 0, locked: false });
    expect(after['totp_secret']).not.toEqual(before['totp_secret']);
    expect(after['totp_enrolled_at']).not.toEqual(before['totp_enrolled_at']);
    expect(Number(after['totp_last_step'])).toBe(step);
    expect(await api.sql('SELECT user_id FROM sessions WHERE revoked_at IS NULL')).toEqual([]);
    expect(await api.sql("SELECT actor_id, actor_role, resource_type FROM audit_events WHERE action = 'user.authenticator_reset.redeem'")).toEqual([{ actor_id: api.sam.id, actor_role: 'investigator', resource_type: 'user_invite' }]);
    expect(await api.signsIn(PASSWORD, api.sam.key)).toBe(false);
    expect(await api.signsIn(PASSWORD, opened.authenticator.key)).toBe(true);
    const held = JSON.stringify([await api.sql('SELECT * FROM audit_events'), await api.sql('SELECT * FROM user_invites')]) + api.logged();
    for (const secret of [token, PASSWORD, opened.authenticator.key, opened.ticket]) expect(held).not.toContain(secret);
  });

  it('refuses a setup of another opening or browser and a wrong new code, counting nothing', async () => {
    const api = await withSam();
    const token = await api.link('authenticator');
    const opened = await api.open(token);
    const other = await api.open(token);
    const elsewhere = await api.browser();
    const ofOtherBrowser = (await elsewhere.post(REDEEM, { token })).json() as MfaLink;
    const before = await api.state();

    expect(answerOf(await api.redeem(api.authenticatorForm(token, opened, { ticket: ofOtherBrowser.ticket })))).toEqual(refused('enrolment-expired'));
    expect(answerOf(await api.redeem(api.authenticatorForm(token, opened, { ticket: other.ticket })))).toEqual(refused('code-not-correct'));
    expect(answerOf(await api.redeem(api.authenticatorForm(token, opened, { code: wrongCodeOf(opened.authenticator.key), currentPassword: 'not the password of sam' })))).toEqual(refused('code-not-correct'));
    expect(await api.state()).toEqual(before);
  });

  it('counts a wrong current password and keeps the link, until the account locks', async () => {
    const api = await withSam();
    const token = await api.link('authenticator');
    const opened = await api.open(token);
    const wrong = () => api.authenticatorForm(token, opened, { currentPassword: 'not the password of sam' });

    expect(answerOf(await api.redeem(wrong()))).toEqual(refused('password-not-correct'));
    expect(await api.credentials()).toMatchObject({ failed_attempts: 1, locked: false });
    for (let tries = 0; tries < 2; tries += 1) await api.redeem(wrong());
    expect(await api.credentials()).toMatchObject({ locked: true });

    const locked = await api.state();
    expect(answerOf(await api.redeem(api.authenticatorForm(token, opened)))).toEqual(refused('password-not-correct'));
    expect(await api.state()).toEqual(locked);

    await api.sql('UPDATE local_credentials SET locked_until = NULL');
    expect((await api.redeem(api.authenticatorForm(token, opened))).statusCode).toBe(204);
  });

  it.each(['expired', 'revoked', 'disabled account', 'altered'])('cannot be finished when its link is %s, and changes nothing', async (how) => {
    const api = await withSam();
    let token = await api.link('authenticator');
    const opened = await api.open(token);
    if (how === 'expired') await api.sql("UPDATE user_invites SET expires_at = clock_timestamp() - interval '1 second' WHERE purpose = 'mfa_reset'");
    if (how === 'revoked') await api.sql("UPDATE user_invites SET revoked_at = clock_timestamp() WHERE purpose = 'mfa_reset'");
    if (how === 'disabled account') await api.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [api.sam.id]);
    if (how === 'altered') token = `${token.slice(0, -1)}${token.endsWith('A') ? 'E' : 'A'}`;
    const before = await api.state();

    expect(answerOf(await api.redeem(api.authenticatorForm(token, opened)))).toEqual(DEAD);
    expect(await api.state()).toEqual(before);
  });

  it.each([
    ['the disable first', true],
    ['the reset first', false],
  ])('never changes the authenticator of an account already disabled: %s', async (_order, disableFirst) => {
    const api = await withSam();
    const token = await api.link('authenticator');
    const form = api.authenticatorForm(token, await api.open(token));
    const unchanged = (await api.credentials())['totp_secret'];
    const disable = async () => (await api.command('disable', 'sam')).code;
    const reset = async () => (await api.redeem(form)).statusCode;

    const answers = await api.inLine(api.sam.id, disableFirst ? disable : reset, disableFirst ? reset : disable);

    expect(answers).toEqual(disableFirst ? [0, 404] : [204, 0]);
    expect(Buffer.from((await api.credentials())['totp_secret'] as Buffer).equals(unchanged as Buffer)).toBe(disableFirst);
  });

  it('is a dead link when expired or the account is disabled, succeeds once of two, and stays when its event cannot be written', async () => {
    const api = await withSam();
    const token = await api.link('authenticator');
    const opened = await api.open(token);
    const form = api.authenticatorForm(token, opened);
    const before = await api.state();
    await api.sql(`REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM "${api.database.appRole}"`);
    expect(answerOf(await api.redeem(form))).toEqual([503, 'AUDIT_UNAVAILABLE']);
    expect(await api.state()).toEqual(before);
    await api.sql(`GRANT EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) TO "${api.database.appRole}"`);

    const answers = await api.inLine(api.sam.id, () => api.redeem(form), () => api.redeem(form));
    expect(answers.map((answer) => answer.statusCode)).toEqual([204, 404]);

    const expired = await api.link('authenticator');
    await api.sql("UPDATE user_invites SET expires_at = clock_timestamp() - interval '1 second' WHERE used_at IS NULL AND purpose = 'mfa_reset'");
    expect(answerOf(await api.redeem({ token: expired }))).toEqual(DEAD);
    const disabled = await api.link('authenticator');
    await api.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [api.sam.id]);
    expect(answerOf(await api.redeem({ token: disabled }))).toEqual(DEAD);
  });
});

describe('what a reset costs', () => {
  /** An opening by the same caller that finishes: its ticket is bound to that browser. */
  async function setup(recovery: Recovery, token: string, caller: Parameters<typeof replaceAuthenticator>[2]): Promise<MfaLink> {
    return (await openRecovery(recovery, token, 'mfa_reset', caller)) as MfaLink;
  }

  /** The reset's own code over the application's database, with a hashing queue the test counts or stands in for. */
  async function direct(hashing?: (work: () => Promise<unknown>) => Promise<unknown>) {
    const api = await withSam();
    const pool = testPool(api.database.appUrl);
    rig.opened.push(() => pool.end());
    const queue = createHashingQueue();
    let places = 0;
    const writer: AuditSink = { record: () => Promise.resolve() };
    const recovery = {
      pool, writer, newId: () => 'unused', organization: undefined, common: loadCommonPasswords(), totpKey: Buffer.from(TOTP_KEY, 'base64'),
      lockout: { attempts: 3, minutes: 15 }, onLocked: () => Promise.resolve(),
      hashing: { run: (work: () => Promise<unknown>, signal?: AbortSignal) => ((places += 1), hashing === undefined ? queue.run(work, signal) : hashing(work)) },
    } as unknown as Recovery;
    const caller = { preSession: 'a browser', stillValid: () => true, traceId: '00000000-0000-4000-8000-00000000000f' };
    return { api, recovery, caller, places: () => places };
  }

  it('takes no place in the hashing queue for a refused rule, a wrong code, a locked account or a wrong new code', async () => {
    const { api, recovery, caller, places } = await direct();
    const token = await api.link();

    await expect(resetPassword(recovery, api.passwordForm(token, { password: 'elevenchars' }), caller)).rejects.toMatchObject({ reason: 'password-too-short' });
    await expect(resetPassword(recovery, api.passwordForm(token, { code: wrongCodeOf(api.sam.key) }), caller)).rejects.toMatchObject({ reason: 'code-not-correct' });
    await api.sql("UPDATE local_credentials SET locked_until = clock_timestamp() + interval '1 hour'");
    await expect(resetPassword(recovery, api.passwordForm(token), caller)).rejects.toMatchObject({ reason: 'code-not-correct' });
    const other = await api.link('authenticator');
    await api.sql("UPDATE local_credentials SET locked_until = clock_timestamp() + interval '1 hour'");
    await expect(replaceAuthenticator(recovery, { token: other, currentPassword: PASSWORD, code: '123456', ticket: 'x' }, caller)).rejects.toMatchObject({ reason: 'password-not-correct' });
    await api.sql('UPDATE local_credentials SET locked_until = NULL');
    await expect(replaceAuthenticator(recovery, { token: other, currentPassword: PASSWORD, code: '123456', ticket: 'x' }, caller)).rejects.toMatchObject({ reason: 'enrolment-expired' });
    const opened = await setup(recovery, other, caller);
    await expect(replaceAuthenticator(recovery, api.authenticatorForm(other, opened, { code: wrongCodeOf(opened.authenticator.key) }), caller)).rejects.toMatchObject({ reason: 'code-not-correct' });

    expect(places()).toBe(0);
  });

  it('takes no place in the hashing queue for a finishing form of another purpose', async () => {
    const { api, recovery, caller, places } = await direct();
    const invited = await api.command('invite', '--role', 'viewer', 'ada');
    const invite = /#t=([A-Za-z0-9_-]{43})$/m.exec(invited.stdout)?.[1] ?? '';
    const form = (token: string) => ({ token, password: NEW_PASSWORD, currentPassword: PASSWORD, code: '123456', ticket: 'x' });
    const reset = await api.link();

    await expect(resetPassword(recovery, form(invite), caller)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(replaceAuthenticator(recovery, form(invite), caller)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(acceptInvite(recovery, form(reset), caller)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(replaceAuthenticator(recovery, form(reset), caller)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const authenticator = await api.link('authenticator');
    await expect(acceptInvite(recovery, form(authenticator), caller)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(resetPassword(recovery, form(authenticator), caller)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(places()).toBe(0);
  });

  it('hashes nothing for a link revoked while it waited for its place', async () => {
    let meanwhile: () => Promise<unknown> = () => Promise.resolve();
    let hashed = false;
    const { api, recovery, caller } = await direct(async (work) => {
      await meanwhile();
      const value = await work();
      hashed = true;
      return { ok: true, value };
    });
    const token = await api.link();
    const before = await api.credentials();
    meanwhile = () => api.sql("UPDATE user_invites SET revoked_at = clock_timestamp() WHERE purpose = 'password_reset'");

    await expect(resetPassword(recovery, api.passwordForm(token), caller)).rejects.toMatchObject({ code: 'NOT_FOUND' });

    expect(hashed).toBe(false);
    expect(await api.credentials()).toEqual(before);
  });

  it('answers busy when the queue is full, with the code and the link unspent', async () => {
    const { api, recovery, caller } = await direct(() => Promise.resolve({ ok: false }));
    const token = await api.link();
    const before = await api.state();

    await expect(resetPassword(recovery, api.passwordForm(token), caller)).rejects.toMatchObject({ code: 'RATE_LIMITED', reason: 'busy' });
    expect(await api.state()).toEqual(before);
  });

  it('answers busy to an authenticator reset too, with the link unused', async () => {
    const { api, recovery, caller } = await direct(() => Promise.resolve({ ok: false }));
    const token = await api.link('authenticator');
    const form = api.authenticatorForm(token, await setup(recovery, token, caller));
    const before = await api.state();

    await expect(replaceAuthenticator(recovery, form, caller)).rejects.toMatchObject({ code: 'RATE_LIMITED', reason: 'busy' });
    expect(await api.state()).toEqual(before);
  });

  it('counts a failure and changes nothing when a sign-in used the code while the new password waited', async () => {
    let meanwhile: () => Promise<unknown> = () => Promise.resolve();
    const { api, recovery, caller } = await direct(async (work) => {
      await meanwhile();
      return { ok: true, value: await work() };
    });
    const token = await api.link();
    const before = await api.credentials();
    meanwhile = () => api.sql('UPDATE local_credentials SET totp_last_step = $1', [Math.floor(Date.now() / 30_000) + 1]);

    await expect(resetPassword(recovery, api.passwordForm(token), caller)).rejects.toMatchObject({ reason: 'code-not-correct' });

    expect(await api.credentials()).toMatchObject({ failed_attempts: 1, password_hash: before['password_hash'], credential_version: before['credential_version'] });
    expect(await api.openLinks()).toEqual([{ purpose: 'password_reset' }]);
  });
});
