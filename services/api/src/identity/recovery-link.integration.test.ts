import { createHash } from 'node:crypto';
import { SYSTEM_ACTOR_ID } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { authBlockOf } from '../testing/sign-in-mapping.js';
import { codeOf, ORIGIN, PASSWORD, useSignInRig } from '../testing/sign-in-rig.js';
import { USER_BASED } from '../testing/totp-key.js';

const { mappingFile, running } = useSignInRig({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const FILE = mappingFile('recovery', { auth: USER_BASED, server: { public_url: ORIGIN } });

type Api = Awaited<ReturnType<typeof running>>;

const tokenIn = (output: string): string => /#t=([A-Za-z0-9_-]{43})$/m.exec(output)?.[1] ?? '';
const issue = (api: Api, name: string, reset = 'password') => api.command('recovery-link', '--reset', reset, name);

const links = (api: Api) =>
  api.sql(`SELECT purpose, user_id, login_name, display_name, email, role, created_by, encode(token_hash, 'hex') AS hash,
    used_at IS NOT NULL AS used, revoked_at IS NOT NULL AS revoked, round(extract(epoch FROM expires_at - created_at) / 3600)::int AS hours
    FROM user_invites WHERE purpose <> 'invite' ORDER BY created_at`);
const liveLinks = (api: Api) => api.sql("SELECT purpose FROM user_invites WHERE purpose <> 'invite' AND used_at IS NULL AND revoked_at IS NULL");

/** Everything a link's issue may change. */
const state = async (api: Api) => ({
  links: await links(api),
  sessions: await api.sql('SELECT user_id FROM sessions WHERE revoked_at IS NULL'),
  credentials: await api.sql('SELECT user_id, failed_attempts, locked_until, credential_version FROM local_credentials ORDER BY user_id'),
  events: await api.sql("SELECT action FROM audit_events WHERE action IN ('user.password_reset', 'user.authenticator_reset')"),
});

async function signedIn(api: Api, name: string, key: string): Promise<void> {
  const person = await api.browser();
  expect((await person.mfa(await person.login(name), codeOf(key))).statusCode).toBe(204);
}

describe('a recovery link issued on the host', () => {
  it.each([
    ['password', 'password_reset', 'user.password_reset'],
    ['authenticator', 'mfa_reset', 'user.authenticator_reset'],
  ])('for a new %s is printed once and stored as a hash for 72 hours, with its event', async (reset, purpose, action) => {
    const api = await running(FILE);
    const sam = await api.account('sam');

    const run = await issue(api, 'Sam', reset);

    const token = tokenIn(run.stdout);
    expect(run).toEqual({ code: 0, stderr: '', stdout: `Recovery link for sam (new ${reset}). It works once, for 72 hours, for whoever holds it:\n${ORIGIN}/recover#t=${token}\n` });
    expect(await links(api)).toEqual([
      { purpose, user_id: sam.id, login_name: null, display_name: null, email: null, role: null, created_by: SYSTEM_ACTOR_ID, hash: createHash('sha256').update(token).digest('hex'), used: false, revoked: false, hours: 72 },
    ]);
    const events = await api.sql('SELECT actor_id, actor_role, result, resource_type, resource_ref, trace_id IS NOT NULL AS traced, detail FROM audit_events WHERE action = $1', [action]);
    const [link] = await api.sql("SELECT id FROM user_invites WHERE purpose <> 'invite'");
    expect(events).toEqual([{ actor_id: SYSTEM_ACTOR_ID, actor_role: 'system', result: 'success', resource_type: 'user_invite', resource_ref: link?.['id'], traced: true, detail: null }]);
    const stored = JSON.stringify([await api.sql('SELECT * FROM audit_events'), await api.sql('SELECT * FROM user_invites')]);
    expect(stored + api.logged()).not.toContain(token);
  });

  it('ends every session, lifts a lockout, changes the credential version and revokes the earlier links of either kind', async () => {
    const api = await running(FILE);
    const sam = await api.account('sam');
    expect((await issue(api, 'sam', 'authenticator')).code).toBe(0);
    // an expired link is one of the earlier ones too
    await api.sql("UPDATE user_invites SET expires_at = clock_timestamp() - interval '1 second' WHERE purpose = 'mfa_reset'");
    await signedIn(api, 'sam', sam.key);
    await api.sql("UPDATE local_credentials SET failed_attempts = 4, locked_until = clock_timestamp() + interval '1 hour'");
    const [before] = await api.sql('SELECT credential_version FROM local_credentials');

    expect((await issue(api, 'sam')).code).toBe(0);

    expect((await links(api)).map(({ purpose, revoked }) => [purpose, revoked])).toEqual([['mfa_reset', true], ['password_reset', false]]);
    expect(await api.sql('SELECT user_id FROM sessions WHERE revoked_at IS NULL')).toEqual([]);
    expect(await api.sql('SELECT failed_attempts, locked_until, credential_version FROM local_credentials')).toEqual([{ failed_attempts: 0, locked_until: null, credential_version: Number(before?.['credential_version']) + 1 }]);
  });

  it('refuses a login challenge made before it', async () => {
    const api = await running(FILE);
    const sam = await api.account('sam');
    const person = await api.browser();
    const challenge = await person.login('sam', PASSWORD);

    expect((await issue(api, 'sam')).code).toBe(0);

    expect((await person.mfa(challenge, codeOf(sam.key))).statusCode).toBe(400);
    expect(await api.sessions()).toEqual([]);
  });

  it('leaves one open link when two are issued at the same moment, and the database refuses a second', async () => {
    const api = await running(FILE);
    const sam = await api.account('sam');

    const [first, second] = await api.inLine(sam.id, () => issue(api, 'sam'), () => issue(api, 'sam', 'authenticator'));

    expect([first.code, second.code]).toEqual([0, 0]);
    expect(await liveLinks(api)).toEqual([{ purpose: 'mfa_reset' }]);
    await expect(api.sql(`INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at)
      VALUES (gen_random_uuid(), 'password_reset', $1, sha256('second'), gen_random_uuid(), now(), now())`, [sam.id])).rejects.toThrow('user_invites_one_open_recovery');
  });

  it.each([
    ['the disable first', true],
    ['the link first', false],
  ])('leaves no open link on a disabled account: %s', async (_order, disableFirst) => {
    const api = await running(FILE);
    const sam = await api.account('sam');
    const disable = () => api.command('disable', 'sam');
    const link = () => issue(api, 'sam');

    const [first, second] = await api.inLine(sam.id, disableFirst ? disable : link, disableFirst ? link : disable);

    expect([first.code, second.code]).toEqual([0, disableFirst ? 1 : 0]);
    expect(await api.sql('SELECT status FROM users WHERE id = $1', [sam.id])).toEqual([{ status: 'disabled' }]);
    expect(await liveLinks(api)).toEqual([]);
  });

  it.each(['password', 'authenticator'])('changes nothing and prints no link for a new %s when its event cannot be written', async (reset) => {
    const api = await running(FILE);
    const sam = await api.account('sam');
    await signedIn(api, 'sam', sam.key);
    await api.sql("UPDATE local_credentials SET failed_attempts = 4");
    const before = await state(api);
    await api.sql(`REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM "${api.database.appRole}"`);

    const run = await issue(api, 'sam', reset);

    expect([run.code, run.stdout]).toEqual([1, '']);
    expect(run.stderr).not.toContain('/recover');
    expect(await state(api)).toEqual(before);
  });
});

describe('a recovery link that is refused', () => {
  it('is one sentence with exit 1 and no change for an account that may not have one', async () => {
    const api = await running(FILE);
    await api.account('sam');
    await api.account('gone');
    await api.account('spare', 'administrator');
    await api.sql("UPDATE users SET status = 'disabled' WHERE login_name = 'gone'");
    await api.sql("UPDATE users SET break_glass = true WHERE login_name = 'spare'");
    const before = await state(api);

    for (const [name, sentence] of [
      ['nobody', 'no active account has this sign-in name'],
      ['gone', 'no active account has this sign-in name'],
      ['local', 'no active account has this sign-in name'],
      ['spare', 'the break-glass account is not recovered with a link'],
    ] as const) {
      expect(await issue(api, name), name).toEqual({ code: 1, stdout: '', stderr: `${sentence}\n` });
    }
    expect(await state(api)).toEqual(before);
  });

  it.each([
    [['sam']],
    [['--reset', 'everything', 'sam']],
    [['--reset', 'password']],
    [['--reset', 'password', 'sam', 'ada']],
    [['--reset', 'password', 'no spaces']],
    [['--reset', 'password', '--force', 'sam']],
  ])('is a usage line with exit 2 for the arguments %j', async (args) => {
    const api = await running(FILE);

    const run = await api.command('recovery-link', ...args);

    expect([run.code, run.stdout]).toEqual([2, '']);
    expect(run.stderr).toMatch(/\nusage: neburyx admin recovery-link --reset <password\|authenticator> <sign-in name>\n$/);
  });

  it('is refused where sign-in is single sign-on', async () => {
    const api = await running(mappingFile('recovery-sso', { auth: authBlockOf('sso'), server: { public_url: ORIGIN } }));

    expect(await issue(api, 'sam')).toEqual({ code: 1, stdout: '', stderr: 'recovery links are for user-based sign-in: set auth.mode to user_based\n' });
    expect(await links(api)).toEqual([]);
  });

  it('makes no password link for an account the authenticator key cannot open, and says to make an authenticator link', async () => {
    const api = await running(FILE);
    const sam = await api.account('sam');
    // a link ends the sign-ins of its account, so the person signs in after it is made
    expect((await issue(api, 'sam', 'authenticator')).code).toBe(0);
    await signedIn(api, 'sam', sam.key);
    await api.sql('UPDATE local_credentials SET failed_attempts = 2 WHERE user_id = $1', [sam.id]);
    await api.sql("UPDATE local_credentials SET totp_secret = decode('01' || repeat('ab', 60), 'hex') WHERE user_id = $1", [sam.id]);
    const before = await state(api);
    expect(before.sessions).not.toEqual([]);
    expect(await liveLinks(api)).toEqual([{ purpose: 'mfa_reset' }]);

    const refused = await issue(api, 'sam');

    expect(refused).toEqual({ code: 1, stdout: '', stderr: "the key in the variable auth.totp_key_env names does not open this account's authenticator, so a password link would not work; use --reset authenticator\n" });
    expect(await state(api)).toEqual(before);
    const other = await issue(api, 'sam', 'authenticator');
    expect(other.code).toBe(0);
    expect(tokenIn(other.stdout)).toHaveLength(43);
  });

  it('needs a public address and the authenticator key', async () => {
    const api = await running(FILE);
    await api.account('sam');
    const before = await state(api);
    const noAddress = mappingFile('recovery-no-address', { auth: USER_BASED });

    for (const [env, sentence] of [
      [{ NEBURYX_CONFIG: noAddress }, /server\.public_url/],
      [{ NEBURYX_CONFIG: FILE, [USER_BASED.totp_key_env]: undefined }, /auth\.totp_key_env/],
    ] as const) {
      const run = await api.commandWith(env, 'recovery-link', '--reset', 'password', 'sam');
      expect([run.code, run.stdout]).toEqual([1, '']);
      expect(run.stderr).toMatch(sentence);
    }
    expect(await state(api)).toEqual(before);
  });
});
