import type { ExtensionCommandTerminal } from '@neburyx/contracts';
import { totpStepAt } from '@neburyx/ee-auth/testing';
import { CLIENT_ID, CLIENT_SECRET, startTestIdp, testBrowser } from '@neburyx/test-idp';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { COMMAND_RULES, ROUTE_RULES } from '../audit/route-rules.js';
import { runExtensionCommand } from '../profile/extension-command.js';
import { marked, MARKER, markerPaths } from '../testing/audit-markers.js';
import { createIdentityExtension } from '../testing/identity-build.js';
import { authBlockOf, SSO_SECRET_ENV } from '../testing/sign-in-mapping.js';
import { baseSource } from '../testing/mapping.js';
import { codeAt, codeOf, HOST, LOGIN, ORIGIN, useSignInRig, wrongCodeOf } from '../testing/sign-in-rig.js';
import { TOTP_ENVIRONMENT, TOTP_KEY_ENV, USER_BASED } from '../testing/totp-key.js';

/** The account and grant commands and the sign-in routes: their events are written beside the account tables, so only a database can show them. */
const RULES_PROVED = [
  'admin invite',
  'admin recovery-link',
  'admin disable',
  'admin enable',
  'admin break-glass',
  'grant',
  'revoke',
  'POST /v1/auth/local/mfa',
  'POST /v1/auth/local/links/redeem',
  'POST /v1/auth/logout',
  'POST /v1/me/password',
  'PUT /v1/admin/users/:id/grants',
  'PUT /v1/admin/users/:id/role',
  'POST /v1/admin/users/:id/reset-password',
  'POST /v1/admin/users/:id/reset-mfa',
  'POST /v1/admin/users/:id/disable',
  'POST /v1/admin/users/:id/enable',
  'POST /v1/admin/users/:id/transfer-investigations',
  'POST /v1/admin/users',
  'GET /v1/admin/invites',
  'DELETE /v1/admin/invites/:id',
  'POST /v1/admin/teams',
  'PUT /v1/admin/teams/:id',
  'DELETE /v1/admin/teams/:id',
  'POST /v1/admin/teams/:id/members',
  'DELETE /v1/admin/teams/:id/members/:userId',
  'GET /v1/auth/oidc/callback',
] as const;
type Rule = (typeof RULES_PROVED)[number];

const rig = useSignInRig({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const LIMITS = { sign_in_limits: { per_name: 100, per_address: 1000 }, lockout: { attempts: 3 } };
const USERS = rig.mappingFile('users', { auth: { ...USER_BASED, ...LIMITS, organization: marked('organization') }, server: { public_url: ORIGIN }, sources: [baseSource()] });
const SOURCE_ENV = { DEMO_USER: 'synthetic', DEMO_PASSWORD: 'synthetic-only' };
const SSO = rig.mappingFile('sso', { auth: authBlockOf('sso', { ...LIMITS, totp_key_env: TOTP_KEY_ENV }), server: { public_url: ORIGIN } });
const REDEEM = '/v1/auth/local/links/redeem';
const AGENT = { 'user-agent': marked('agent'), 'x-trace-id': marked('trace') };

const NAME = marked('person');
const INVITED_ONLY = marked('invited');
const EMERGENCY = marked('emergency');
const EMAIL = `${marked('mail')}@${MARKER}.example.test`;
const PASSWORDS = { first: marked('first synthetic phrase'), changed: marked('changed synthetic phrase'), reset: marked('reset synthetic phrase'), wrong: marked('wrong synthetic phrase'), emergency: marked('emergency synthetic phrase'), replaced: marked('replaced synthetic phrase') };

type Api = Awaited<ReturnType<typeof rig.running>>;
const rowSchema = z.object({ id: z.string(), action: z.string(), result: z.string(), line: z.string() });
const challengeSchema = z.object({ challenge: z.string() });
const openedSchema = z.object({ ticket: z.string(), authenticator: z.object({ key: z.string() }) });

const namedBy = (rule: Rule): readonly string[] => {
  const found = { ...ROUTE_RULES, ...COMMAND_RULES }[rule];
  return found !== undefined && 'events' in found ? found.events.map((event) => event.name) : [];
};

const eventsOf = async (api: Api) => z.array(rowSchema).parse(await api.sql('SELECT e.id::text AS id, e.action, e.result, row_to_json(e)::text AS line FROM audit_events e ORDER BY e.at, e.id'));

/** Runs what a rule stands for and waits for the events it is expected to add, as a success or a partial one; a queued one is written after the answer. */
function recorder(api: Api, written: Map<Rule, Set<string>>) {
  return async (rule: Rule, expected: readonly string[], act: () => Promise<unknown>): Promise<void> => {
    const before = new Set((await eventsOf(api)).map((row) => row.id));
    await act();
    await vi.waitFor(async () => {
      const added = (await eventsOf(api)).filter((row) => !before.has(row.id) && (row.result === 'success' || row.result === 'partial')).map((row) => row.action);
      expect(added, rule).toEqual(expect.arrayContaining([...expected]));
      written.set(rule, new Set([...(written.get(rule) ?? []), ...added]));
    });
  };
}

const loaderOf = { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() };

/** `grant` and `revoke` are commands of their own, not words of `admin`, which is all the rig runs. */
async function hostCommand(api: Api, ...args: readonly string[]): Promise<void> {
  let stderr = '';
  const io = { stdout: { write: () => true }, stderr: { write: (text: string) => (stderr += text) } };
  const code = await runExtensionCommand([...args], { DATABASE_URL: api.database.appUrl, NEBURYX_CONFIG: USERS, ...TOTP_ENVIRONMENT, ...SOURCE_ENV }, io, loaderOf);
  expect([code, stderr]).toEqual([0, '']);
}

async function admin(api: Api, ...args: readonly string[]): Promise<string> {
  const run = await api.command(...args);
  expect([run.code, run.stderr]).toEqual([0, '']);
  return run.stdout;
}

/** A recovery link this account issued for another, which losing the role takes back. */
const leftLink = (api: Api, issuer: string, person: string) =>
  api.sql("INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'password_reset', $2, sha256(gen_random_uuid()::text::bytea), $1, now(), now() + interval '1 day')", [issuer, person]);

const linkToken = (printed: string): string => /#t=([A-Za-z0-9_-]{43})$/m.exec(printed)?.[1] ?? '';

async function userBased(api: Api, written: Map<Rule, Set<string>>): Promise<void> {
  const record = recorder(api, written);
  const person = await api.browser();
  const redeem = (body: object) => person.post(REDEEM, body, AGENT);
  let id = '';
  let key = '';
  // a code is taken once, and every step here falls within one half minute
  const forgetCode = () => api.sql('UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1', [id]);

  let token = '';
  await record('admin invite', ['user.invite'], async () => {
    token = linkToken(await admin(api, 'invite', '--role', 'investigator', '--name', marked('display name'), '--email', EMAIL, NAME));
  });
  await record('POST /v1/auth/local/links/redeem', ['user.invite.redeem'], async () => {
    const opened = openedSchema.parse((await redeem({ token })).json());
    key = opened.authenticator.key;
    expect((await redeem({ token, password: PASSWORDS.first, code: codeOf(key), ticket: opened.ticket })).statusCode).toBe(204);
    // refused: the link is used up
    await redeem({ token, password: PASSWORDS.first, code: codeOf(key), ticket: opened.ticket });
  });
  id = String((await api.sql('SELECT id FROM users WHERE login_name = $1', [NAME]))[0]?.['id']);
  await forgetCode();

  const signedIn = async (password: string) => {
    const browser = await api.browser();
    const challenge = challengeSchema.parse((await browser.post(LOGIN, { name: NAME, password }, AGENT)).json()).challenge;
    const done = await browser.mfa(challenge, codeOf(key));
    expect(done.statusCode, done.body).toBe(204);
    await forgetCode();
    const cookie = String([done.headers['set-cookie']].flat()[0]).split(';')[0] ?? '';
    const me = await api.app().inject({ url: '/v1/me', headers: { host: HOST, cookie } });
    const headers = { host: HOST, origin: ORIGIN, cookie, 'x-neburyx-proof': String(me.headers['x-neburyx-proof']), ...AGENT };
    return (url: string, payload: object | undefined, method: 'GET' | 'POST' | 'PUT' | 'DELETE' = 'POST', extra: Record<string, string> = {}) => api.app().inject({ method, url, headers: { ...headers, ...extra }, ...(payload === undefined ? {} : { payload }) });
  };

  await record('POST /v1/auth/local/mfa', ['auth.signin'], async () => {
    const browser = await api.browser();
    await browser.post(LOGIN, { name: marked('nobody'), password: PASSWORDS.wrong }, AGENT);
    const challenge = await browser.login(NAME, PASSWORDS.first);
    await browser.mfa(challenge, wrongCodeOf(key));
    await browser.mfa(marked('challenge').padEnd(43, 'a'), codeOf(key));
    await signedIn(PASSWORDS.first);
  });
  await record('POST /v1/me/password', ['user.password.change'], async () => {
    const post = await signedIn(PASSWORDS.first);
    await post('/v1/me/password', { currentPassword: PASSWORDS.wrong, code: codeOf(key), newPassword: PASSWORDS.changed });
    const changed = await post('/v1/me/password', { currentPassword: PASSWORDS.first, code: codeOf(key), newPassword: PASSWORDS.changed });
    expect(changed.statusCode, changed.body).toBeLessThan(300);
    await forgetCode();
  });
  await record('POST /v1/auth/logout', ['auth.signout'], async () => {
    const post = await signedIn(PASSWORDS.changed);
    expect((await post('/v1/auth/logout', {})).statusCode).toBeLessThan(400);
  });

  await record('admin recovery-link', ['user.password_reset'], async () => {
    token = linkToken(await admin(api, 'recovery-link', '--reset', 'password', NAME));
  });
  await record('POST /v1/auth/local/links/redeem', ['user.password_reset.redeem'], async () => {
    const done = await redeem({ token, password: PASSWORDS.reset, code: codeOf(key) });
    expect(done.statusCode, done.body).toBe(204);
    await forgetCode();
  });
  await record('admin recovery-link', ['user.authenticator_reset'], async () => {
    token = linkToken(await admin(api, 'recovery-link', '--reset', 'authenticator', NAME));
  });
  await record('POST /v1/auth/local/links/redeem', ['user.authenticator_reset.redeem'], async () => {
    const opened = openedSchema.parse((await redeem({ token })).json());
    key = opened.authenticator.key;
    const done = await redeem({ token, currentPassword: PASSWORDS.reset, code: codeOf(key), ticket: opened.ticket });
    expect(done.statusCode, done.body).toBe(204);
    await forgetCode();
  });

  await record('grant', ['admin.grants.update'], () => hostCommand(api, 'grant', '--sensitive', NAME, 'demo'));
  await record('revoke', ['admin.grants.update'], () => hostCommand(api, 'revoke', NAME, 'demo'));
  // the console's own save, by an Administrator who is also the person changed
  await api.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [id]);
  await record('PUT /v1/admin/users/:id/grants', ['admin.grants.update'], async () => {
    const send = await signedIn(PASSWORDS.reset);
    const version = Number((await api.sql('SELECT grants_version FROM users WHERE id = $1', [id]))[0]?.['grants_version']);
    const saved = await send(`/v1/admin/users/${id}/grants`, { expectedVersion: version, changes: [{ sourceId: 'demo', held: true, sensitive: false }] }, 'PUT');
    expect(saved.statusCode, saved.body).toBe(200);
  });
  await record('PUT /v1/admin/users/:id/role', ['user.role.changed', 'user.invite.revoke', 'user.recovery_link.revoke'], async () => {
    const colleague = '0192f000-0000-7000-8000-0000000000c1';
    await api.sql("INSERT INTO users (id, issuer, subject, display_name, email, role, status) VALUES ($1, 'local', 'colleague', $2, $3, 'administrator', 'active')", [colleague, marked('colleague'), EMAIL]);
    // an invite the colleague issued, which losing the role takes back
    await api.sql("INSERT INTO user_invites (id, purpose, login_name, display_name, role, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'invite', 'left.colleague', $2, 'viewer', sha256(gen_random_uuid()::text::bytea), $1, now(), now() + interval '1 day')", [colleague, marked('left')]);
    await leftLink(api, colleague, id);
    const send = await signedIn(PASSWORDS.reset);
    const [held] = await api.sql('SELECT account_version FROM users WHERE id = $1', [colleague]);
    const saved = await send(`/v1/admin/users/${colleague}/role`, { role: 'investigator', expectedVersion: Number(held?.['account_version']) }, 'PUT');
    expect(saved.statusCode, saved.body).toBe(200);
  });
  for (const [verb, actions] of [['disable', ['user.disable', 'user.invite.revoke', 'user.recovery_link.revoke']], ['enable', ['user.enable']]] as const) {
    await record(`POST /v1/admin/users/:id/${verb}`, actions, async () => {
      const colleague = '0192f000-0000-7000-8000-0000000000c1';
      if (verb === 'disable') await leftLink(api, colleague, id);
      // an invite the colleague issued, which the disable takes back
      if (verb === 'disable') await api.sql("INSERT INTO user_invites (id, purpose, login_name, display_name, role, token_hash, created_by, created_at, expires_at) VALUES (gen_random_uuid(), 'invite', 'issued.colleague', $2, 'viewer', sha256(gen_random_uuid()::text::bytea), $1, now(), now() + interval '1 day')", [colleague, marked('issued')]);
      const send = await signedIn(PASSWORDS.reset);
      const [held] = await api.sql('SELECT account_version FROM users WHERE id = $1', [colleague]);
      const saved = await send(`/v1/admin/users/${colleague}/${verb}`, { expectedVersion: Number(held?.['account_version']) });
      expect(saved.statusCode, saved.body).toBe(200);
    });
  }
  let second = '';
  await record('POST /v1/admin/users/:id/reset-password', ['user.password_reset'], async () => {
    // a second account with credentials of its own: nobody issues a link for themself
    const invited = linkToken(await admin(api, 'invite', '--role', 'viewer', '--name', marked('second name'), '--email', EMAIL, marked('second')));
    const opened = openedSchema.parse((await redeem({ token: invited })).json());
    expect((await redeem({ token: invited, password: PASSWORDS.first, code: codeOf(opened.authenticator.key), ticket: opened.ticket })).statusCode).toBe(204);
    second = String((await api.sql('SELECT id FROM users WHERE login_name = $1', [marked('second')]))[0]?.['id']);
    const send = await signedIn(PASSWORDS.reset);
    const issued = await send(`/v1/admin/users/${second}/reset-password`, {});
    expect(issued.statusCode, issued.body).toBe(200);
  });
  await record('POST /v1/admin/users/:id/reset-mfa', ['user.authenticator_reset'], async () => {
    const send = await signedIn(PASSWORDS.reset);
    const issued = await send(`/v1/admin/users/${second}/reset-mfa`, {});
    expect(issued.statusCode, issued.body).toBe(200);
  });
  await record('POST /v1/admin/users/:id/transfer-investigations', ['user.investigations.transfer', 'investigation.transfer'], async () => {
    const colleague = '0192f000-0000-7000-8000-0000000000c1';
    await api.sql("INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title, title_source, case_ref, starting_entity_type, starting_stable_id) VALUES (gen_random_uuid(), 'demo', repeat('0', 64), $1, $2, 'generated', $3, 'account', $4)", [colleague, marked('title'), marked('case'), marked('entity')]);
    const send = await signedIn(PASSWORDS.reset);
    const versionOf = async () => Number((await api.sql('SELECT account_version FROM users WHERE id = $1', [colleague]))[0]?.['account_version']);
    const disabled = await send(`/v1/admin/users/${colleague}/disable`, { expectedVersion: await versionOf() });
    expect(disabled.statusCode, disabled.body).toBe(200);
    const moved = await send(`/v1/admin/users/${colleague}/transfer-investigations`, { toUserId: id, expectedVersion: await versionOf() });
    expect(moved.statusCode, moved.body).toBe(200);
  });
  await record('POST /v1/admin/users', ['user.invite'], async () => {
    const send = await signedIn(PASSWORDS.reset);
    const invited = await send('/v1/admin/users', { name: marked('console name'), email: EMAIL, signInName: marked('console'), role: 'investigator' });
    expect(invited.statusCode, invited.body).toBe(200);
  });
  await record('GET /v1/admin/invites', ['user.invite.list'], async () => {
    const send = await signedIn(PASSWORDS.reset);
    const listed = await send('/v1/admin/invites', undefined, 'GET');
    expect(listed.statusCode, listed.body).toBe(200);
  });
  await record('DELETE /v1/admin/invites/:id', ['user.invite.revoke'], async () => {
    const send = await signedIn(PASSWORDS.reset);
    const [open] = await api.sql("SELECT id FROM user_invites WHERE purpose = 'invite' AND used_at IS NULL AND revoked_at IS NULL");
    const revoked = await send(`/v1/admin/invites/${String(open?.['id'])}`, undefined, 'DELETE');
    expect(revoked.statusCode, revoked.body).toBe(204);
  });
  let madeTeam = '';
  await record('POST /v1/admin/teams', ['team.create'], async () => {
    const send = await signedIn(PASSWORDS.reset);
    const made = await send('/v1/admin/teams', { name: marked('team name') });
    expect(made.statusCode, made.body).toBe(200);
    madeTeam = z.object({ id: z.uuid() }).parse(made.json()).id;
  });
  await record('PUT /v1/admin/teams/:id', ['team.rename'], async () => {
    const send = await signedIn(PASSWORDS.reset);
    const renamed = await send(`/v1/admin/teams/${madeTeam}`, { name: marked('other team name'), expectedVersion: 1 }, 'PUT');
    expect(renamed.statusCode, renamed.body).toBe(200);
  });
  await record('POST /v1/admin/teams/:id/members', ['team.member.add'], async () => {
    const send = await signedIn(PASSWORDS.reset);
    const added = await send(`/v1/admin/teams/${madeTeam}/members`, { userId: id, expectedVersion: 2 });
    expect(added.statusCode, added.body).toBe(200);
  });
  await record('DELETE /v1/admin/teams/:id/members/:userId', ['team.member.remove'], async () => {
    const send = await signedIn(PASSWORDS.reset);
    const taken = await send(`/v1/admin/teams/${madeTeam}/members/${String(id)}`, undefined, 'DELETE', { 'if-match': '"3"' });
    expect(taken.statusCode, taken.body).toBe(204);
  });
  await record('DELETE /v1/admin/teams/:id', ['team.delete'], async () => {
    const send = await signedIn(PASSWORDS.reset);
    const removed = await send(`/v1/admin/teams/${madeTeam}`, undefined, 'DELETE', { 'if-match': '"4"' });
    expect(removed.statusCode, removed.body).toBe(204);
  });

  await api.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [id]);

  await record('POST /v1/auth/local/mfa', ['auth.lockout'], async () => {
    const attacker = await api.browser();
    for (let attempt = 0; attempt < LIMITS.lockout.attempts + 1; attempt += 1) await attacker.post(LOGIN, { name: NAME, password: PASSWORDS.wrong }, AGENT);
  });

  await record('admin disable', ['user.disable', 'user.recovery_link.revoke'], () => admin(api, 'disable', NAME));
  await record('admin enable', ['user.enable'], () => admin(api, 'enable', NAME));
  await admin(api, 'invite', '--role', 'viewer', '--name', marked('invited name'), INVITED_ONLY);
  await record('admin disable', ['user.invite.revoke'], () => admin(api, 'disable', INVITED_ONLY));
}

async function breakGlass(api: Api, written: Map<Rule, Set<string>>): Promise<void> {
  const record = recorder(api, written);
  let key = '';
  const create = async (password: string, ...args: readonly string[]): Promise<void> => {
    const shown = (printed: string) => /secret=([A-Z2-7]+)/.exec(printed)?.[1] ?? '';
    const terminal = (printed: () => string): ExtensionCommandTerminal => ({
      ask: (question) => Promise.resolve(question.startsWith('Sign-in name') ? EMERGENCY : codeOf(shown(printed()))),
      askSecret: () => Promise.resolve(password),
    });
    const run = await api.commandAsking(terminal, 'break-glass', ...args);
    expect([run.code, run.stderr]).toEqual([0, '']);
    key = shown(run.stdout);
  };

  await record('admin break-glass', ['user.break_glass.create'], () => create(PASSWORDS.emergency, 'create'));
  const attacker = await api.browser();
  await attacker.post(LOGIN, { name: EMERGENCY, password: PASSWORDS.wrong }, AGENT);
  // clears the wait the wrong password started
  await record('admin break-glass', ['user.break_glass.unlock'], () => admin(api, 'break-glass', 'unlock'));
  await record('POST /v1/auth/local/mfa', ['auth.break_glass.signin'], async () => {
    const browser = await api.browser();
    const challenge = await browser.login(EMERGENCY, PASSWORDS.emergency);
    // the code of the next step, since the one of this step confirmed the account
    const done = await browser.mfa(challenge, codeAt(key, totpStepAt(new Date()) + 1));
    expect(done.statusCode, done.body).toBe(204);
  });
  await record('admin break-glass', ['user.break_glass.replace'], () => create(PASSWORDS.replaced, 'create', '--replace'));
}

/** Signs one person in at a provider twice, with other groups the second time, then refuses a callback; after that the operator disables and enables the account by its address. */
async function singleSignOn(written: Map<Rule, Set<string>>): Promise<Api> {
  const claims = { subject: marked('subject'), name: marked('claimed name'), email: `${marked('claimed')}@${MARKER}.example.test`, groups: [marked('investigators'), marked('team one')] };
  const callback = `${ORIGIN}/v1/auth/oidc/callback`;
  const idp = await startTestIdp({ redirectUris: [callback], extraUsers: [claims] });
  rig.opened.push(() => idp.stop());
  const roles = { investigator: [marked('investigators')], viewer: [marked('viewers')] };
  const sso = { issuer: idp.issuer, client_id: CLIENT_ID, client_secret_env: 'OIDC_CLIENT_SECRET', roles };
  const api = await rig.running(rig.mappingFile('claims', { auth: { mode: 'sso', ...LIMITS, sso }, server: { public_url: ORIGIN } }), { env: { OIDC_CLIENT_SECRET: CLIENT_SECRET } });
  const record = recorder(api, written);

  const signIn = async () => {
    const browser = await api.browser();
    const started = await browser.post('/v1/auth/oidc/login', { returnPath: `/${marked('return')}` }, AGENT);
    const binding = String([started.headers['set-cookie']].flat()[0]).split(';')[0] ?? '';
    const back = new URL(await testBrowser(idp.issuer).signIn(z.object({ authorizationUrl: z.string() }).parse(started.json()).authorizationUrl, claims.subject));
    const answer = await api.app().inject({ url: `${back.pathname}${back.search}`, headers: { host: HOST, cookie: binding, 'sec-fetch-site': 'cross-site', ...AGENT } });
    expect(String([answer.headers['set-cookie']].flat()), String(answer.headers['location'])).toContain('nbx_session=');
  };

  const events = ['auth.signin', 'user.role.changed', 'team.membership.changed'];
  await record('GET /v1/auth/oidc/callback', events, signIn);
  claims.groups.splice(0, claims.groups.length, marked('viewers'), marked('team two'));
  await record('GET /v1/auth/oidc/callback', events, signIn);
  await api.app().inject({ url: `/v1/auth/oidc/callback?error=${marked('error')}&error_description=${marked('description')}&state=${marked('state')}`, headers: { host: HOST, ...AGENT } });

  await record('admin disable', ['user.disable'], () => admin(api, 'disable', '--email', claims.email));
  await record('admin enable', ['user.enable'], () => admin(api, 'enable', '--email', claims.email));
  return api;
}

describe('what the account commands and the sign-in routes record', () => {
  it('holds every event each of them names, and no name, address, password or other text a person gave', async () => {
    const written = new Map<Rule, Set<string>>();
    const users = await rig.running(USERS, { env: { ...SSO_SECRET_ENV, ...SOURCE_ENV } });
    await userBased(users, written);
    const sso = await rig.running(SSO);
    await breakGlass(sso, written);
    const provider = await singleSignOn(written);

    const missing = RULES_PROVED.flatMap((rule) => namedBy(rule).filter((name) => written.get(rule)?.has(name) !== true).map((name) => `${rule}: ${name}`));
    expect(missing).toEqual([]);
    expect(RULES_PROVED.filter((rule) => namedBy(rule).length === 0)).toEqual([]);

    const stored = [...(await eventsOf(users)), ...(await eventsOf(sso)), ...(await eventsOf(provider))];
    const leaks = stored.flatMap((row) => markerPaths(JSON.parse(row.line), [MARKER]).map((path) => `${row.action} ${path}`));
    expect([...new Set(leaks)]).toEqual([]);
    // the marker did reach the database: it is what the accounts themselves hold
    expect(JSON.stringify(await users.sql('SELECT login_name, display_name, email FROM users'))).toContain(MARKER);
    expect(JSON.stringify(await sso.sql('SELECT login_name FROM users'))).toContain(MARKER);
    for (const table of ['users', 'teams']) expect(JSON.stringify(await provider.sql(`SELECT * FROM ${table}`))).toContain(MARKER);
  });
});
