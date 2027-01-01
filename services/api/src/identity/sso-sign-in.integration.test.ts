import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIdentityExtension } from '../testing/identity-build.js';
import { CLIENT_ID, CLIENT_SECRET, TEST_GROUPS, startTestIdp, testBrowser, type TestIdp } from '@neburyx/test-idp';
import type { FastifyInstance } from 'fastify';
import type { StartIo } from '../start.js';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { createSourceGate } from '../gate/source-gate.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { baseSource } from '../testing/mapping.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { proxyTo, through } from '../testing/socket-proxy.js';
import { startApi, stopApi, webRoot } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const HOST = 'localhost:8080';
const ORIGIN = `http://${HOST}`;
const CALLBACK = `${ORIGIN}/v1/auth/oidc/callback`;
const PROXIED = 'https://nbx.example';
const SECRET_ENV = { OIDC_CLIENT_SECRET: CLIENT_SECRET };
const person = (subject: string, claims: Readonly<Record<string, unknown>>) => ({ subject, name: subject, email: `${subject}@example.test`, groups: [], claims });
/** A person for each shape of claim the reading tells apart. */
const ODD_CLAIMS = [
  person('one.name', { groups: TEST_GROUPS.viewer }),
  person('no.claim', { groups: undefined }),
  person('other.claim', { groups: undefined, memberOf: [TEST_GROUPS.investigator] }),
  person('email.holds', { groups: undefined, given_name: TEST_GROUPS.administrator }),
  person('mixed.list', { groups: [TEST_GROUPS.administrator, 7] }),
  person('an.object', { groups: { [TEST_GROUPS.administrator]: true } }),
  person('cut.list', { groups: [TEST_GROUPS.administrator], hasgroups: true }),
  // 1,001 entries that name 1,000 groups
  person('too.many', { groups: [TEST_GROUPS.administrator, TEST_GROUPS.administrator, ...Array.from({ length: 999 }, (_, index) => `g${index}`)] }),
  person('held.elsewhere', { groups: [TEST_GROUPS.administrator], _claim_names: { groups: 'source-1' } }),
  person('long.name', { groups: [TEST_GROUPS.administrator, 'g'.repeat(256)] }),
  person('empty.name', { groups: [TEST_GROUPS.administrator, ''] }),
  person('unmapped.groups', { groups: ['another-team'] }),
  person('other.case', { groups: [TEST_GROUPS.administrator.toUpperCase()] }),
  person('near.names', { groups: ['Case Team', 'case team', 'case team ', ' case team'] }),
  // two claims, so that two servers on one database can read two different lists for one person
  person('moves.teams', { groups: undefined, memberOf: ['team-a', 'team-b'], departments: ['team-b', 'team-c', 'team-c'] }),
  person('solo.name', { groups: undefined, memberOf: 'team-solo' }),
  person('first.new', { groups: ['new-team'] }),
  person('second.new', { groups: ['new-team'] }),
  person('many.groups', { groups: Array.from({ length: 1000 }, (_, index) => `many-${index}`) }),
  person('name.255', { groups: ['n'.repeat(255)] }),
  person('name.1', { groups: ['n'] }),
];
const SIGN_IN_BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };

const folder = mkdtempSync(join(tmpdir(), 'nbx-sso-'));
let postgres: TestPostgres;
let idp: TestIdp;

beforeAll(async () => {
  postgres = await startPostgres();
  idp = await startTestIdp({ redirectUris: [CALLBACK, `${PROXIED}/v1/auth/oidc/callback`], postLogoutRedirectUris: [`${ORIGIN}/signin`], extraUsers: ODD_CLAIMS });
});

afterAll(async () => {
  await idp.stop();
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  rmSync(webRoot, { recursive: true, force: true });
  clearRegisteredExtension();
});

let files = 0;
function mappingFile(auth: Record<string, unknown>, server: Record<string, unknown> = { public_url: ORIGIN }, sources: readonly unknown[] = []): string {
  const path = join(folder, `${(files += 1)}.yaml`);
  writeFileSync(path, stringify({ sources, auth, server }, { aliasDuplicateObjects: false }));
  return path;
}

/** Room for the many starts one test address makes; the limits have tests of their own. */
const ssoOf = (issuer: string) => ({ mode: 'sso', sign_in_limits: { per_address: 1000 }, sso: { issuer, client_id: CLIENT_ID, client_secret_env: 'OIDC_CLIENT_SECRET' } });

interface Other {
  /** The database of a server already running, to stand for a second one beside it. */
  readonly database?: TestDatabase;
  readonly io?: Partial<StartIo>;
  readonly sources?: readonly unknown[];
}

async function running(auth: Record<string, unknown> = ssoOf(idp.issuer), server?: Record<string, unknown>, env: Readonly<Record<string, string>> = {}, other: Other = {}) {
  const file = mappingFile(auth, server, other.sources);
  const database = other.database ?? (await postgres.newDatabase());
  const migration = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: file }, SHIPPED, SIGN_IN_BUILD);
  expect([migration.code, migration.stderr]).toEqual([0, '']);
  let logged = '';
  const logger = pino({ level: 'trace' }, { write: (line: string) => (logged += line) });
  const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...SECRET_ENV, ...env }, undefined, { ...SIGN_IN_BUILD, logger, ...other.io });
  if (result.exitCode !== 0) throw new Error(stderr);
  const events = () => rows(database.ownerUrl, `SELECT actor_id, actor_role, action, result, source_id, trace_id FROM audit_events WHERE action = 'auth.signin'`);
  return { app: result.app, database, events, logged: () => logged, close: () => stopApi(result) };
}

/** The pre-session cookie and proof the app's own page is given before it starts a sign-in. */
async function before(app: FastifyInstance) {
  const facts = await app.inject({ url: '/v1/auth/sign-in', headers: { host: HOST, 'x-neburyx-proof-request': '1' } });
  return { host: HOST, origin: ORIGIN, cookie: String(facts.headers['set-cookie']).split(';', 1)[0] ?? '', 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) };
}

const login = (app: FastifyInstance, headers: Record<string, string>, payload: { readonly returnPath?: string } = {}) => app.inject({ method: 'POST', url: '/v1/auth/oidc/login', headers, payload });

/** A provider that takes a connection and never answers, and counts what reached it. */
async function silentProvider(): Promise<{ readonly issuer: string; readonly reached: () => number; readonly close: () => Promise<void> }> {
  let reached = 0;
  const server: Server = createServer(() => (reached += 1));
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address() as AddressInfo;
  return {
    issuer: `http://127.0.0.1:${port}`,
    reached: () => reached,
    close: () =>
      new Promise<void>((resolve) => {
        server.closeAllConnections();
        server.close(() => resolve());
      }),
  };
}

describe('starting a sign-in at the provider', () => {
  it('answers the provider’s address for the code flow and binds the sign-in to the browser', async () => {
    const api = await running({ ...ssoOf(idp.issuer), sso: { ...ssoOf(idp.issuer).sso, scopes: ['groups'] } });

    const answer = await login(api.app, await before(api.app));

    expect(answer.statusCode).toBe(200);
    const { outcome, authorizationUrl } = answer.json<{ outcome: string; authorizationUrl: string }>();
    expect(outcome).toBe('redirect');
    const address = new URL(authorizationUrl);
    expect(address.origin).toBe(idp.issuer);
    expect(Object.fromEntries(address.searchParams)).toMatchObject({ response_type: 'code', client_id: CLIENT_ID, redirect_uri: CALLBACK, scope: 'openid profile email groups', code_challenge_method: 'S256' });
    expect(answer.headers['set-cookie']).toEqual([expect.stringMatching(/^nbx_oidc=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax$/)]);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(await api.events()).toEqual([]);
    await api.close();
  });

  it('is refused without the proof of this browser, before anything reaches the provider', async () => {
    const provider = await silentProvider();
    const api = await running(ssoOf(provider.issuer));
    const proved = await before(api.app);

    const refused = [
      await login(api.app, { host: HOST, origin: ORIGIN }),
      await login(api.app, { ...proved, 'x-neburyx-proof': 'wrong' }),
      await login(api.app, { ...proved, origin: 'http://elsewhere.example' }),
      await login(api.app, { host: HOST, cookie: proved.cookie, 'x-neburyx-proof': proved['x-neburyx-proof'] }),
    ];

    expect(refused.map((answer) => [answer.statusCode, answer.json<{ error: { code: string } }>().error.code, answer.headers['set-cookie']])).toEqual(refused.map(() => [403, 'ACCESS_DENIED', undefined]));
    expect(provider.reached()).toBe(0);
    await api.close();
    await provider.close();
  });

  it('answers timeout after five seconds of silence, sets no cookie and records it once', async () => {
    const provider = await silentProvider();
    const api = await running(ssoOf(provider.issuer));
    const headers = await before(api.app);
    const started = Date.now();

    const answer = await login(api.app, headers);

    expect(Date.now() - started).toBeGreaterThanOrEqual(5000);
    expect(answer.json()).toEqual({ outcome: 'timeout', traceId: answer.headers['x-trace-id'] });
    expect(answer.headers['set-cookie']).toBeUndefined();
    await vi.waitFor(async () => expect(await api.events()).toEqual([{ actor_id: '00000000-0000-4000-8000-000000000001', actor_role: null, action: 'auth.signin', result: 'failed', source_id: null, trace_id: answer.headers['x-trace-id'] }]));
    await api.close();
    await provider.close();
  });

  it('starts with the provider down, answers failed, and works once the provider is back', async () => {
    const probe = await silentProvider();
    const port = Number(new URL(probe.issuer).port);
    await probe.close();
    const api = await running(ssoOf(probe.issuer));
    const headers = await before(api.app);

    expect((await login(api.app, headers)).json()).toMatchObject({ outcome: 'failed' });
    const back = await startTestIdp({ redirectUris: [CALLBACK], port });

    const started = await login(api.app, headers);
    const address = new URL(await testBrowser(back.issuer).signIn(started.json<{ authorizationUrl: string }>().authorizationUrl, 'vik.viewer'));
    const binding = pairOf(cookiesOf(started.headers['set-cookie']), 'nbx_oidc');
    expect((await comeBack(api, { path: `${address.pathname}${address.search}`, binding })).headers['location']).toBe('/');
    expect(api.logged()).not.toContain(CLIENT_SECRET);
    await api.close();
    await back.stop();
  });

  it('never changes the break-glass account, whatever the provider says of a person with its name', async () => {
    const api = await running();
    const [held] = await rows(api.database.ownerUrl, "INSERT INTO users (id, issuer, subject, login_name, email, display_name, role, break_glass) VALUES (gen_random_uuid(), 'local', 'one.name', 'one.name', 'one.name@example.test', 'Emergency administrator', 'administrator', true) RETURNING id");
    const local = () => rows(api.database.ownerUrl, 'SELECT issuer, subject, login_name, display_name, email, role, status, grants_version FROM users WHERE id = $1', [held?.['id']]);
    const before = await local();

    const { answer } = await signIn(api, 'one.name');

    expect(answer.statusCode).toBe(303);
    expect(await local()).toEqual(before);
    expect(await people(api)).toHaveLength(1);
    await api.close();
  });

  it('is unknown with accounts kept in the application', async () => {
    const api = await running(USER_BASED, undefined, TOTP_ENVIRONMENT);

    const answer = await login(api.app, await before(api.app));

    expect(answer.statusCode).toBe(404);
    await api.close();
  });
});

type Running = Awaited<ReturnType<typeof running>>;

const cookiesOf = (header: unknown): string[] => [header].flat().filter((line): line is string => typeof line === 'string');
const pairOf = (lines: readonly string[], name: string): string => lines.find((line) => line.startsWith(`${name}=`))?.split(';', 1)[0] ?? '';

/** Starts a sign-in, chooses the person at the provider and gives what the provider sends the browser back with. */
async function returnedFromProvider(api: Running, subject: string | null, returnPath?: string) {
  const headers = await before(api.app);
  const started = await login(api.app, headers, returnPath === undefined ? {} : { returnPath });
  const binding = pairOf(cookiesOf(started.headers['set-cookie']), 'nbx_oidc');
  const address = new URL(await testBrowser(idp.issuer).signIn(started.json<{ authorizationUrl: string }>().authorizationUrl, subject));
  return { path: `${address.pathname}${address.search}`, code: address.searchParams.get('code') ?? '', binding, headers };
}

/** The callback as a browser makes it: from another site, with no `Strict` cookie and no `Origin`. */
const comeBack = (api: Running, { path, binding }: { readonly path: string; readonly binding: string }) => api.app.inject({ url: path, headers: { host: HOST, cookie: binding, 'sec-fetch-site': 'cross-site' } });

async function signIn(api: Running, subject: string) {
  const returned = await returnedFromProvider(api, subject);
  const answer = await comeBack(api, returned);
  return { answer, returned, session: pairOf(cookiesOf(answer.headers['set-cookie']), 'nbx_session') };
}

const people = (api: Running) => rows(api.database.ownerUrl, 'SELECT issuer, subject, display_name, email, role, status FROM users WHERE issuer <> $1 ORDER BY subject', ['local']);
const sessions = (api: Running) => rows(api.database.ownerUrl, 'SELECT id, user_id FROM sessions');
const me = (api: Running, session: string) => api.app.inject({ url: '/v1/me', headers: { host: HOST, cookie: session } });

/** A redirect to the sign-in page with the outcome and the reference of this request, and no session cookie. */
function expectRefused(answer: Awaited<ReturnType<typeof comeBack>>, outcome = 'failed') {
  expect([answer.statusCode, answer.headers['location']]).toEqual([303, `/signin?outcome=${outcome}&traceId=${String(answer.headers['x-trace-id'])}`]);
  expect([answer.headers['cache-control'], answer.headers['referrer-policy']]).toEqual(['no-store', 'no-referrer']);
  expect(pairOf(cookiesOf(answer.headers['set-cookie']), 'nbx_session')).toBe('');
}

async function breaks(api: Running, table: string, when: string): Promise<void> {
  await rows(api.database.ownerUrl, `CREATE FUNCTION refuse_${table}() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$`);
  await rows(api.database.ownerUrl, `CREATE TRIGGER refuse_${table} BEFORE INSERT ON ${table} FOR EACH ROW ${when} EXECUTE FUNCTION refuse_${table}()`);
}

describe('too many starts', () => {
  it('are answered 429 with the wait for the address that floods, and another address can still start', async () => {
    const api = await running({ ...ssoOf(idp.issuer), sign_in_limits: { per_address: 2 } });
    const headers = await before(api.app);
    const from = (remoteAddress: string) => api.app.inject({ method: 'POST', url: '/v1/auth/oidc/login', headers, payload: {}, remoteAddress });

    const first = [await from('192.0.2.1'), await from('192.0.2.1'), await from('192.0.2.1')];
    const other = await from('192.0.2.2');

    expect(first.map((answer) => answer.statusCode)).toEqual([200, 200, 429]);
    expect(first[2]?.json()).toMatchObject({ error: { code: 'RATE_LIMITED', retryable: true } });
    expect(Number(first[2]?.headers['retry-after'])).toBeGreaterThan(0);
    expect(first[2]?.headers['set-cookie']).toBeUndefined();
    expect(other.statusCode).toBe(200);
    expect(await api.events()).toEqual([]);
    await api.close();
  });

  it('are answered 429 as busy when everybody together is over the limit, whatever address they come from', async () => {
    const api = await running({ ...ssoOf(idp.issuer), sign_in_limits: { per_address: 3, total: 10 } });
    const headers = await before(api.app);
    const from = (remoteAddress: string) => api.app.inject({ method: 'POST', url: '/v1/auth/oidc/login', headers, payload: {}, remoteAddress });
    const admitted: number[] = [];
    for (let made = 0; made < 10; made += 1) admitted.push((await from(`192.0.2.${1 + (made % 5)}`)).statusCode);

    const refused = await from('192.0.2.200');

    expect(admitted).toEqual(Array.from({ length: 10 }, () => 200));
    expect(refused.statusCode).toBe(429);
    expect(refused.json()).toMatchObject({ error: { code: 'RATE_LIMITED', details: { reason: 'busy' } } });
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    await api.close();
  });
});

describe('coming back from the provider', () => {
  it('signs in a new person with no role, who may see themselves and sign out and nothing else', async () => {
    const api = await running();

    const { answer, returned, session } = await signIn(api, 'vik.viewer');

    expect([answer.statusCode, answer.headers['location']]).toEqual([303, '/']);
    expect(cookiesOf(answer.headers['set-cookie'])).toEqual([expect.stringMatching(/^nbx_session=[^;]+; Path=\/; HttpOnly; SameSite=Strict$/)]);
    expect([answer.headers['cache-control'], answer.headers['referrer-policy']]).toEqual(['no-store', 'no-referrer']);
    expect(await people(api)).toEqual([{ issuer: idp.issuer, subject: 'vik.viewer', display_name: 'Vik Viewer', email: 'vik.viewer@example.test', role: null, status: 'active' }]);
    const seen = await me(api, session);
    expect(seen.json()).toMatchObject({ principal: { displayName: 'Vik Viewer', role: null }, identityMode: 'sso', sources: [] });
    const [{ id } = {}] = await rows(api.database.ownerUrl, "SELECT id FROM users WHERE subject = 'vik.viewer'");
    expect(await api.events()).toEqual([{ actor_id: id, actor_role: null, action: 'auth.signin', result: 'success', source_id: null, trace_id: answer.headers['x-trace-id'] }]);
    const refused = await api.app.inject({ url: '/v1/investigations', headers: { host: HOST, cookie: session } });
    expect([refused.statusCode, refused.json<{ error: { code: string } }>().error.code]).toEqual([403, 'ACCESS_DENIED']);

    const stored = JSON.stringify([await people(api), await sessions(api), await rows(api.database.ownerUrl, 'SELECT * FROM audit_events')]);
    for (const secret of [returned.code, session.slice(session.indexOf('=') + 1), returned.binding.slice(returned.binding.indexOf('=') + 1), CLIENT_SECRET]) {
      expect(secret.length).toBeGreaterThan(10);
      expect(api.logged()).not.toContain(secret);
      expect(stored).not.toContain(secret);
    }

    const out = await api.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { host: HOST, origin: ORIGIN, cookie: session, 'x-neburyx-proof': String(seen.headers['x-neburyx-proof']) } });
    expect(out.statusCode).toBe(204);
    expect((await me(api, session)).statusCode).toBe(401);
    await api.close();
  });

  it('changes nothing for a person signed in through the provider until the request shows the proof of the session', async () => {
    const api = await running({ ...ssoOf(idp.issuer), sso: { ...ssoOf(idp.issuer).sso, roles: { investigator: [TEST_GROUPS.investigator] } } });
    const { session } = await signIn(api, 'ines.investigator');
    const proof = String((await me(api, session)).headers['x-neburyx-proof']);
    const write = (headers: Record<string, string>) => api.app.inject({ method: 'PUT', url: '/v1/me/preferences', headers, payload: { preferences: { tour: 'skipped' } } });
    const held = { host: HOST, cookie: session };

    expect((await write(held)).statusCode).toBe(403);
    expect((await write({ ...held, origin: ORIGIN, 'x-neburyx-proof': 'wrong' })).statusCode).toBe(403);
    expect((await write({ ...held, origin: 'http://evil.example', 'x-neburyx-proof': proof })).statusCode).toBe(403);
    expect(await rows(api.database.ownerUrl, 'SELECT * FROM user_preferences')).toEqual([]);
    expect((await write({ ...held, origin: ORIGIN, 'x-neburyx-proof': proof })).statusCode).toBe(200);
    expect(await rows(api.database.ownerUrl, "SELECT 1 FROM user_preferences p JOIN users u ON u.id = p.user_id WHERE u.subject = 'ines.investigator'")).toHaveLength(1);
    await api.close();
  });

  it('keeps one row for one subject, refreshed, and another for another subject with the same email', async () => {
    const api = await running();
    await rows(api.database.ownerUrl, "INSERT INTO users (id, issuer, subject, display_name, email, role) VALUES ('0192f000-0000-7000-8000-000000000001', $1, 'another', 'Another', 'vik.viewer@example.test', 'viewer')", [idp.issuer]);

    await Promise.all([signIn(api, 'vik.viewer'), signIn(api, 'vik.viewer')]);
    await rows(api.database.ownerUrl, "UPDATE users SET display_name = 'Old name', email = NULL, role = 'investigator' WHERE subject = 'vik.viewer'");
    const { session } = await signIn(api, 'vik.viewer');

    expect((await people(api)).map((row) => [row['subject'], row['display_name'], row['email'], row['role']])).toEqual([
      ['another', 'Another', 'vik.viewer@example.test', 'viewer'],
      // no group gives a role here, so the one written by hand is gone
      ['vik.viewer', 'Vik Viewer', 'vik.viewer@example.test', null],
    ]);
    expect(await sessions(api)).toHaveLength(3);
    expect((await me(api, session)).json()).toMatchObject({ principal: { role: null } });
    await api.close();
  });

  it.each([
    ['the event of the sign-in cannot be stored', 'audit_events', "WHEN (NEW.action = 'auth.signin' AND NEW.result = 'success')"],
    ['the session cannot be written', 'sessions', ''],
  ])('keeps nothing when %s', async (_, table, when) => {
    const api = await running();
    await breaks(api, table, when);

    const { answer } = await signIn(api, 'vik.viewer');

    expectRefused(answer);
    expect(await people(api)).toEqual([]);
    expect(await sessions(api)).toEqual([]);
    await vi.waitFor(async () => expect((await api.events()).map((event) => event['result'])).toEqual(['failed']));
    await api.close();
  });

  it('sends no success line to standard output for a sign-in that was not made', async () => {
    let written = '';
    const stdout = vi.spyOn(process.stdout, 'write').mockImplementation((text) => {
      written += String(text);
      return true;
    });
    const api = await running(ssoOf(idp.issuer), undefined, { NEBURYX_AUDIT_SINKS: 'postgres,stdout' });
    await breaks(api, 'sessions', '');

    expectRefused((await signIn(api, 'vik.viewer')).answer);

    await vi.waitFor(() => expect(written).toMatch(/"auth\.signin".*"failed"/));
    expect(written).not.toMatch(/"auth\.signin".*"success"/);
    await api.close();
    stdout.mockRestore();
  });

  it('refuses a person who is not active, and refreshes nothing', async () => {
    const api = await running();
    await rows(api.database.ownerUrl, "INSERT INTO users (id, issuer, subject, display_name, status) VALUES ('0192f000-0000-7000-8000-000000000002', $1, 'vik.viewer', 'Old name', 'disabled')", [idp.issuer]);

    const { answer } = await signIn(api, 'vik.viewer');

    expectRefused(answer);
    expect((await people(api)).map((row) => [row['display_name'], row['status']])).toEqual([['Old name', 'disabled']]);
    expect(await sessions(api)).toEqual([]);
    await api.close();
  });

  it('refuses a person disabled while the sign-in is under way', async () => {
    const api = await running();
    await signIn(api, 'vik.viewer');
    await rows(api.database.ownerUrl, "UPDATE users SET display_name = 'Old name'");
    const returned = await returnedFromProvider(api, 'vik.viewer');
    const owner = testPool(api.database.ownerUrl);
    const disabling = await owner.connect();
    await disabling.query('BEGIN');
    await disabling.query("UPDATE users SET status = 'disabled'");
    const [{ xid } = { xid: '' }] = (await disabling.query<{ xid: string }>('SELECT txid_current()::text AS xid')).rows;

    const answering = comeBack(api, returned);
    await vi.waitFor(async () => expect((await owner.query('SELECT 1 FROM pg_locks WHERE NOT granted AND transactionid::text = $1', [xid])).rowCount).toBe(1));
    await disabling.query('COMMIT');
    disabling.release();
    await owner.end();

    expectRefused(await answering);
    expect((await people(api)).map((row) => [row['display_name'], row['status']])).toEqual([['Old name', 'disabled']]);
    expect(await sessions(api)).toHaveLength(1);
    await api.close();
  });

  it('works through a trusted proxy that ends TLS', async () => {
    const api = await running(ssoOf(idp.issuer), { public_url: PROXIED, trusted_proxies: ['127.0.0.1'] });
    const proxy = await proxyTo((api.app.server.address() as AddressInfo).port, () => 'https', () => '192.0.2.7');
    try {
      const facts = await through(proxy.port, '/v1/auth/sign-in', { 'x-neburyx-proof-request': '1' });
      const started = await through(proxy.port, '/v1/auth/oidc/login', { origin: PROXIED, cookie: pairOf(cookiesOf(facts.headers['set-cookie']), '__Host-nbx_pre'), 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) }, {});
      expect(cookiesOf(started.headers['set-cookie'])).toEqual([expect.stringMatching(/^__Host-nbx_oidc=[^;]+; Path=\/; Max-Age=600; HttpOnly; Secure; SameSite=Lax$/)]);
      const { authorizationUrl } = JSON.parse(started.body) as { authorizationUrl: string };
      const address = new URL(await testBrowser(idp.issuer).signIn(authorizationUrl, 'vik.viewer'));
      expect(address.origin).toBe(PROXIED);

      const answer = await through(proxy.port, `${address.pathname}${address.search}`, { cookie: pairOf(cookiesOf(started.headers['set-cookie']), '__Host-nbx_oidc') });

      expect([answer.status, answer.headers['location']]).toEqual([303, '/']);
      const session = pairOf(cookiesOf(answer.headers['set-cookie']), '__Host-nbx_session');
      expect((await through(proxy.port, '/v1/me', { cookie: session })).status).toBe(200);
    } finally {
      proxy.server.closeAllConnections();
      proxy.server.close();
      await api.close();
    }
  });

  it('is unknown with accounts kept in the application', async () => {
    const api = await running(USER_BASED, undefined, TOTP_ENVIRONMENT);

    expect((await api.app.inject({ url: '/v1/auth/oidc/callback?state=x', headers: { host: HOST } })).statusCode).toBe(404);
    await api.close();
  });
});

type Returned = Awaited<ReturnType<typeof returnedFromProvider>>;

/** The same return with its query changed. */
function changed(returned: Returned, change: (query: URLSearchParams) => void): Returned {
  const address = new URL(returned.path, ORIGIN);
  change(address.searchParams);
  return { ...returned, path: `${address.pathname}${address.search}` };
}

const valueOf = (pair: string): string => pair.slice(pair.indexOf('=') + 1);

describe('a doubtful return from the provider', () => {
  let api: Running;
  const secrets: string[] = [];

  beforeAll(async () => {
    api = await running();
  });

  afterAll(async () => {
    await api.close();
  });

  const fresh = async (subject: string | null = 'vik.viewer'): Promise<Returned> => {
    const returned = await returnedFromProvider(api, subject);
    secrets.push(returned.code, valueOf(returned.binding), new URL(returned.path, ORIGIN).searchParams.get('state') ?? '');
    return returned;
  };

  /** Refused: redirected with a reference, one event with that reference, and nobody and no session stored. */
  async function refusedOnce(returned: Returned, outcome = 'failed') {
    const stored = async () => [await people(api), await sessions(api)];
    const before = await stored();
    const answer = await comeBack(api, returned);
    expectRefused(answer, outcome);
    expect(await stored()).toEqual(before);
    await vi.waitFor(async () => expect((await api.events()).filter((event) => event['trace_id'] === answer.headers['x-trace-id'])).toEqual([expect.objectContaining({ actor_id: '00000000-0000-4000-8000-000000000001', result: 'failed' })]));
    return answer;
  }

  it.each(['wrong-issuer', 'wrong-audience', 'wrong-nonce', 'unpublished-key', 'expired'] as const)('refuses an ID token with the fault %s', async (fault) => {
    const returned = await fresh();
    idp.failNext(fault);

    await refusedOnce(returned);
  });

  it('answers timeout when the code is not exchanged within five seconds', async () => {
    const returned = await fresh();
    idp.failNext('silent-token');
    const started = Date.now();

    await refusedOnce(returned, 'timeout');

    expect(Date.now() - started).toBeGreaterThanOrEqual(5000);
  });

  it.each<readonly [string, (query: URLSearchParams) => void]>([
    ['no code', (query) => query.delete('code')],
    ['a code the provider does not know', (query) => query.set('code', 'another-code')],
    ['a repeated code', (query) => query.append('code', 'another-code')],
    ['no state', (query) => query.delete('state')],
    ['a repeated state', (query) => query.append('state', 'another-state')],
    ['an unknown state', (query) => query.set('state', 'another-state')],
    ['another issuer named', (query) => query.set('iss', 'https://other.example.test')],
    ['a repeated parameter of the provider', (query) => query.append('iss', 'https://other.example.test')],
    ['an error from the provider beside the code', (query) => query.set('error', 'server_error')],
  ])('refuses a callback with %s', async (_, change) => {
    await refusedOnce(changed(await fresh(), change));
  });

  it('refuses a sign-in the person cancelled at the provider', async () => {
    await refusedOnce(await fresh(null));
  });

  it('refuses a callback without the cookie of its browser, or with another’s, and leaves the sign-in usable', async () => {
    const first = await fresh();
    const other = await fresh();

    for (const binding of ['', 'nbx_oidc=not-of-the-form', other.binding]) {
      expect((await refusedOnce({ ...first, binding })).headers['set-cookie']).toBeUndefined();
    }

    expect((await comeBack(api, first)).headers['location']).toBe('/');
  });

  it('uses a state once, also when two callbacks come at once', async () => {
    const returned = await fresh();

    const answers = await Promise.all([comeBack(api, returned), comeBack(api, returned)]);

    expect(answers.map((answer) => String(answer.headers['location']).split('?')[0]).sort()).toEqual(['/', '/signin']);
    await refusedOnce(returned);
  });

  it('knows nothing of a sign-in after ten minutes', async () => {
    const returned = await fresh();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(Date.now() + 10 * 60_000);

    const answer = await comeBack(api, returned);
    vi.useRealTimers();

    expectRefused(answer);
  });

  it('fails the first of two sign-ins of one browser when it comes late, and completes the second', async () => {
    const first = await fresh();
    const started = await login(api.app, first.headers);
    const address = new URL(await testBrowser(idp.issuer).signIn(started.json<{ authorizationUrl: string }>().authorizationUrl, 'vik.viewer'));
    const second = { ...first, path: `${address.pathname}${address.search}`, code: address.searchParams.get('code') ?? '', binding: pairOf(cookiesOf(started.headers['set-cookie']), 'nbx_oidc') };

    const late = await refusedOnce({ ...first, binding: second.binding });

    expect(late.headers['set-cookie']).toBeUndefined();
    expect((await comeBack(api, second)).headers['location']).toBe('/');
  });

  it('signs in the person chosen at the second start of a browser, and not the one its delayed first return brings', async () => {
    const first = await returnedFromProvider(api, 'vik.viewer');
    const started = await login(api.app, first.headers);
    const binding = pairOf(cookiesOf(started.headers['set-cookie']), 'nbx_oidc');
    const address = new URL(await testBrowser(idp.issuer).signIn(started.json<{ authorizationUrl: string }>().authorizationUrl, 'alex.admin'));

    const late = await comeBack(api, first);
    const chosen = await comeBack(api, { path: `${address.pathname}${address.search}`, binding });

    expect([late.statusCode, late.headers['set-cookie']]).toEqual([303, undefined]);
    expect(late.headers['location']).toMatch(/^\/signin\?outcome=failed/);
    const session = pairOf(cookiesOf(chosen.headers['set-cookie']), 'nbx_session');
    expect((await api.app.inject({ url: '/v1/me', headers: { host: HOST, cookie: session } })).json()).toMatchObject({ principal: { displayName: 'Alex Admin' } });
  });

  it('accepts what providers add to a callback', async () => {
    const answer = await comeBack(api, changed(await fresh(), (query) => query.set('session_state', 'synthetic-session-state')));

    expect(answer.headers['location']).toBe('/');
  });

  it.each([
    ['/explore/0192f000-0000-7000-8000-000000000001', '/explore/0192f000-0000-7000-8000-000000000001'],
    ['/investigations?status=closed&q=synthetic', '/investigations?status=closed'],
    ['/investigations/0192f000-0000-7000-8000-000000000001', '/'],
    ['//elsewhere.example', '/'],
    ['/v1/me', '/'],
    ['/signin', '/'],
  ])('sends a person who came from %s to %s', async (asked, sent) => {
    const returned = await returnedFromProvider(api, 'vik.viewer', asked);

    expect((await comeBack(api, returned)).headers['location']).toBe(sent);
  });

  it('puts no code, state or cookie value in a log, an audit event or a later address', async () => {
    const stored = JSON.stringify(await rows(api.database.ownerUrl, 'SELECT * FROM audit_events'));

    expect(secrets.length).toBeGreaterThan(30);
    for (const secret of [...secrets.filter((value) => value.length > 10), CLIENT_SECRET]) {
      expect(api.logged()).not.toContain(secret);
      expect(stored).not.toContain(secret);
    }
    expect(api.logged()).not.toMatch(/eyJ[A-Za-z0-9_-]{10,}/);
  });
});

describe('the role a group gives', () => {
  const roles = { administrator: [TEST_GROUPS.administrator], investigator: [TEST_GROUPS.investigator], viewer: [TEST_GROUPS.viewer] };
  const mapped = (more: Readonly<Record<string, unknown>> = {}) => running({ ...ssoOf(idp.issuer), sso: { ...ssoOf(idp.issuer).sso, roles, ...more } });
  const warnings = (api: Running, event: string) => api.logged().split('\n').filter((line) => line.includes(`"${event}"`)).map((line) => JSON.parse(line) as Record<string, unknown>);
  const changes = (api: Running) => rows(api.database.ownerUrl, `SELECT actor_id, actor_role, result, source_id, trace_id, detail FROM audit_events WHERE action = 'user.role.changed' ORDER BY id`);
  const idOf = async (api: Running, subject: string) => (await rows(api.database.ownerUrl, 'SELECT id FROM users WHERE subject = $1', [subject]))[0]?.['id'];

  it.each([
    ['alex.admin', 'administrator'],
    ['ines.investigator', 'investigator'],
    ['vik.viewer', 'viewer'],
    ['sam.several', 'investigator'],
    ['nora.nogroup', null],
  ])('is, for %s, %s', async (subject, role) => {
    const api = await mapped();

    const { answer, session } = await signIn(api, subject);

    expect((await me(api, session)).json()).toMatchObject({ principal: { role } });
    const changed = { actor_id: await idOf(api, subject), actor_role: role, result: 'success', source_id: null, trace_id: answer.headers['x-trace-id'], detail: { roleChange: { from: null, to: role } } };
    expect(await changes(api)).toEqual(role === null ? [] : [changed]);
    await api.close();
  });

  it('is recorded when it changes, and not when it stays', async () => {
    const api = await mapped();
    await signIn(api, 'vik.viewer');
    await signIn(api, 'vik.viewer');
    expect(await changes(api)).toHaveLength(1);

    await rows(api.database.ownerUrl, "UPDATE users SET role = 'administrator' WHERE subject = 'vik.viewer'");
    const { session } = await signIn(api, 'vik.viewer');

    expect((await changes(api)).map((event) => event['detail'])).toEqual([{ roleChange: { from: null, to: 'viewer' } }, { roleChange: { from: 'administrator', to: 'viewer' } }]);
    expect((await me(api, session)).json()).toMatchObject({ principal: { role: 'viewer' } });
    await api.close();
  });

  it('shows the role of the refresh to the next request, with the capabilities of that role, and no policy field in the answer', async () => {
    const api = await mapped();
    const { session } = await signIn(api, 'vik.viewer');
    await rows(api.database.ownerUrl, "UPDATE users SET role = 'administrator' WHERE subject = 'vik.viewer'");
    expect(((await me(api, session)).json() as { capabilities: string[] }).capabilities).toContain('manageUsers');
    await signIn(api, 'vik.viewer');
    const answer = (await me(api, session)).json() as { principal: Record<string, unknown>; capabilities: string[] };
    expect(answer.principal).toMatchObject({ role: 'viewer' });
    expect(answer.capabilities).not.toContain('manageUsers');
    expect(answer.principal).not.toHaveProperty('policyVersion');
    await api.close();
  });

  it('is removed, with its event, when no group gives it any more', async () => {
    const api = await mapped();
    await signIn(api, 'nora.nogroup');
    await rows(api.database.ownerUrl, "UPDATE users SET role = 'administrator' WHERE subject = 'nora.nogroup'");

    const { session } = await signIn(api, 'nora.nogroup');

    expect((await changes(api)).map((event) => [event['actor_role'], event['detail']])).toEqual([[null, { roleChange: { from: 'administrator', to: null } }]]);
    expect((await me(api, session)).json()).toMatchObject({ principal: { role: null }, sources: [] });
    await api.close();
  });

  it.each([
    ['the role', 'BEFORE UPDATE ON users', 'WHEN (NEW.role IS DISTINCT FROM OLD.role)'],
    ['the event of the change', 'BEFORE INSERT ON audit_events', "WHEN (NEW.action = 'user.role.changed')"],
    ['the event of the sign-in, after the change', 'BEFORE INSERT ON audit_events', "WHEN (NEW.action = 'auth.signin' AND NEW.result = 'success')"],
  ])('leaves everything as it was when %s cannot be stored', async (_, on, when) => {
    const api = await mapped();
    await signIn(api, 'vik.viewer');
    await rows(api.database.ownerUrl, "UPDATE users SET role = 'administrator', display_name = 'Old name' WHERE subject = 'vik.viewer'");
    const stored = async () => [await people(api), await sessions(api), await changes(api), (await api.events()).filter((event) => event['result'] === 'success')];
    const before = await stored();
    await rows(api.database.ownerUrl, "CREATE FUNCTION refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$");
    await rows(api.database.ownerUrl, `CREATE TRIGGER refuse ${on} FOR EACH ROW ${when} EXECUTE FUNCTION refuse()`);

    const { answer } = await signIn(api, 'vik.viewer');

    expectRefused(answer);
    expect(await stored()).toEqual(before);
    await api.close();
  });

  it('is not given to a disabled person, and nothing is recorded', async () => {
    const api = await mapped();
    await rows(api.database.ownerUrl, "INSERT INTO users (id, issuer, subject, display_name, status) VALUES ('0192f000-0000-7000-8000-000000000003', $1, 'vik.viewer', 'Vik', 'disabled')", [idp.issuer]);

    expectRefused((await signIn(api, 'vik.viewer')).answer);

    expect((await people(api)).map((row) => row['role'])).toEqual([null]);
    expect(await changes(api)).toEqual([]);
    expect(await sessions(api)).toEqual([]);
    await api.close();
  });

  it.each([
    ['one.name', 'viewer'],
    ['no.claim', null],
    ['other.claim', null],
    ['email.holds', null],
    ['unmapped.groups', null],
    ['other.case', null],
  ])('is, for the claim of %s, %s, with nothing to warn of', async (subject, role) => {
    const api = await mapped();

    const { session } = await signIn(api, subject);

    expect((await me(api, session)).json()).toMatchObject({ principal: { role }, sources: [] });
    expect(warnings(api, 'identity.groups_unreadable')).toEqual([]);
    await api.close();
  });

  it('is read from the configured claim', async () => {
    const api = await mapped({ groups_claim: 'memberOf' });

    expect((await me(api, (await signIn(api, 'other.claim')).session)).json()).toMatchObject({ principal: { role: 'investigator' } });
    expect((await me(api, (await signIn(api, 'vik.viewer')).session)).json()).toMatchObject({ principal: { role: null } });
    await api.close();
  });

  it.each([
    ['mixed.list', 'invalid'],
    ['an.object', 'invalid'],
    ['cut.list', 'left-out'],
    ['too.many', 'invalid'],
    ['held.elsewhere', 'left-out'],
    ['long.name', 'invalid'],
    ['empty.name', 'invalid'],
  ])('is taken away when the claim of %s cannot be read, with one warning that names the cause (%s) and holds none of it', async (subject, cause) => {
    const api = await mapped();
    await signIn(api, subject);
    await rows(api.database.ownerUrl, "UPDATE users SET role = 'administrator' WHERE subject = $1", [subject]);
    const seen = warnings(api, 'identity.groups_unreadable').length;

    const { answer, session } = await signIn(api, subject);

    expect((await me(api, session)).json()).toMatchObject({ principal: { role: null } });
    expect((await changes(api)).map((event) => event['detail'])).toEqual([{ roleChange: { from: 'administrator', to: null } }]);
    const added = warnings(api, 'identity.groups_unreadable').slice(seen);
    expect(added).toEqual([expect.objectContaining({ claim: 'groups', cause, traceId: answer.headers['x-trace-id'] })]);
    expect(JSON.stringify(added)).not.toContain('neburyx-');
    await api.close();
  });

  it('is kept when the role lost to an unreadable claim cannot be recorded', async () => {
    const api = await mapped();
    await signIn(api, 'cut.list');
    await rows(api.database.ownerUrl, "UPDATE users SET role = 'administrator' WHERE subject = 'cut.list'");
    const stored = async () => [await people(api), await sessions(api), await changes(api)];
    const before = await stored();
    await breaks(api, 'audit_events', "WHEN (NEW.action = 'user.role.changed')");

    expectRefused((await signIn(api, 'cut.list')).answer);

    expect(await stored()).toEqual(before);
    await api.close();
  });

  it('puts no group name in a log, an audit event or an answer', async () => {
    const api = await mapped();
    const answers = [await signIn(api, 'alex.admin'), await signIn(api, 'mixed.list'), await signIn(api, 'one.name')];
    const seen = await Promise.all(answers.map(({ session }) => me(api, session)));

    const said = JSON.stringify([answers.map(({ answer }) => [answer.headers, answer.body]), seen.map((answer) => answer.body), await rows(api.database.ownerUrl, 'SELECT * FROM audit_events')]) + api.logged();

    for (const group of Object.values(TEST_GROUPS)) expect(said).not.toContain(group);
    await api.close();
  });

  it.each<readonly [string, Readonly<Record<string, unknown>>, number]>([
    ['no group mapped', { roles: {} }, 1],
    ['a group mapped', {}, 0],
  ])('is warned of at start with %s, and only then', async (_, more, count) => {
    const api = await mapped(more);

    expect(warnings(api, 'identity.no_group_mapped')).toHaveLength(count);
    await api.close();
  });

  it('is not warned of at start without single sign-on', async () => {
    const api = await running(USER_BASED, undefined, TOTP_ENVIRONMENT);

    expect(warnings(api, 'identity.no_group_mapped')).toEqual([]);
    await api.close();
  });
});

describe('a role that changes while sessions live', () => {
  /** A source nothing answers at: a read of it is still a call to the gate. */
  const source = baseSource({ id: 'anything', uri: 'neo4j://127.0.0.1:1' });
  const asked = (role: 'administrator' | 'investigator' | 'viewer' | undefined, database?: TestDatabase, more: Readonly<Record<string, unknown>> = {}, io?: Partial<StartIo>) =>
    running({ ...ssoOf(idp.issuer), ...more, sso: { ...ssoOf(idp.issuer).sso, roles: role === undefined ? {} : { [role]: [TEST_GROUPS.viewer] } } }, undefined, { DEMO_USER: 'synthetic', DEMO_PASSWORD: 'synthetic' }, { sources: [source], ...(database === undefined ? {} : { database }), ...(io === undefined ? {} : { io }) });
  const ofSource = (api: Running, session: string) => api.app.inject({ url: '/v1/entities/anything/node_a/x', headers: { host: HOST, cookie: session } });
  const answered = (answer: { readonly statusCode: number; json<T>(): T }) => [answer.statusCode, answer.json<{ error?: { code: string } }>().error?.code];

  it('leaves grants and what is read alone when only groups no role is mapped to change, and moves the role alone when a mapped one does', async () => {
    const reading = (claim: string, roles: Record<string, readonly string[]>, database?: TestDatabase) =>
      running({ ...ssoOf(idp.issuer), sso: { ...ssoOf(idp.issuer).sso, groups_claim: claim, roles } }, undefined, { DEMO_USER: 'synthetic', DEMO_PASSWORD: 'synthetic' }, { sources: [source], ...(database === undefined ? {} : { database }) });
    // the two claims share team-b; team-a is left and team-c joined
    const first = await reading('memberOf', { viewer: ['team-b'] });
    const then = await reading('departments', { viewer: ['team-b'] }, first.database);
    const moved = await reading('departments', { viewer: ['team-b'], investigator: ['team-c'] }, first.database);
    await signIn(first, 'moves.teams');
    await rows(first.database.ownerUrl, "INSERT INTO source_grants (user_id, source_id, granted_by) SELECT u.id, 'anything', u.id FROM users u WHERE u.subject = 'moves.teams'");
    const held = () => rows(first.database.ownerUrl, "SELECT g.user_id, g.source_id, g.view_sensitive, g.granted_at, u.role, u.grants_version FROM source_grants g JOIN users u ON u.id = g.user_id ORDER BY 1, 2");
    const sourcesOf = async (api: Running, session: string) => (await api.app.inject({ url: '/v1/sources', headers: { host: HOST, cookie: session } })).json<unknown>();
    const before = await held();

    const again = await signIn(then, 'moves.teams');

    expect((await members(first)).map((member) => member['external_group_id'])).toEqual(['team-b', 'team-c']);
    expect(await held()).toEqual(before);
    const readBefore = await sourcesOf(then, again.session);
    expect(JSON.stringify(readBefore)).toContain('anything');

    const higher = await signIn(moved, 'moves.teams');

    expect((await me(moved, higher.session)).json()).toMatchObject({ principal: { role: 'investigator' } });
    expect((await held()).map(({ role: _, ...grant }) => grant)).toEqual(before.map(({ role: _, ...grant }) => grant));
    expect(await sourcesOf(moved, higher.session)).toEqual(readBefore);
    await moved.close();
    await then.close();
    await first.close();
  });

  it('ends what an older session may do when another sign-in finds the group gone, before any source is read', async () => {
    let reads = 0;
    const counting = <Read extends object>(read: Read): Read =>
      new Proxy(read, {
        get: (target, key) => {
          const value: unknown = Reflect.get(target, key);
          return typeof value === 'function' ? (...args: unknown[]): unknown => ((reads += 1), Reflect.apply(value, target, args)) : value;
        },
      });
    const spied: StartIo['openSourceGate'] = (options) => {
      const opened = createSourceGate(options);
      return { ...opened, gate: counting(opened.gate) };
    };
    const api = await asked('viewer', undefined, {}, { openSourceGate: spied });
    const without = await asked(undefined, api.database);
    const { session } = await signIn(api, 'vik.viewer');
    await rows(api.database.ownerUrl, "INSERT INTO source_grants (user_id, source_id, granted_by) SELECT u.id, 'anything', u.id FROM users u WHERE u.subject = 'vik.viewer'");
    expect((await ofSource(api, session)).statusCode).not.toBe(403);
    const readWithRole = reads;
    expect(readWithRole).toBeGreaterThan(0);

    const later = await signIn(without, 'vik.viewer');

    expect(answered(await ofSource(api, session))).toEqual([403, 'ACCESS_DENIED']);
    expect((await me(api, session)).json()).toMatchObject({ principal: { role: null }, sources: [] });
    expect((await me(without, later.session)).json()).toMatchObject({ principal: { role: null } });
    expect(reads).toBe(readWithRole);
    await without.close();
    await api.close();
  });

  it('leaves a session its role, kept active, until its absolute lifetime, and gives the new one at the next sign-in', async () => {
    const limits = { session: { idle_minutes: 60, absolute_hours: 2 } };
    const api = await asked('viewer', undefined, limits);
    const { session } = await signIn(api, 'vik.viewer');
    // the group now gives another role, and no one has signed in since
    const changed = await asked('investigator', api.database, limits);
    const start = Date.now();
    const at = (minutes: number) => vi.setSystemTime(start + minutes * 60_000);
    // as the app's own page asks, which is what keeps a session alive
    const atWork = () => changed.app.inject({ url: '/v1/me', headers: { host: HOST, cookie: session, 'sec-fetch-site': 'same-origin' } });
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      for (const minutes of [50, 100, 115]) {
        at(minutes);
        expect((await atWork()).json(), `after ${minutes} minutes`).toMatchObject({ principal: { role: 'viewer' } });
      }
      at(121);
      expect(answered(await atWork())).toEqual([401, 'UNAUTHENTICATED']);

      expect((await me(changed, (await signIn(changed, 'vik.viewer')).session)).json()).toMatchObject({ principal: { role: 'investigator' } });
    } finally {
      vi.useRealTimers();
    }
    await changed.close();
    await api.close();
  });

  it('records each of two changes made at once, the second from what the first left', async () => {
    const first = await asked('viewer');
    await signIn(first, 'vik.viewer');
    const one = await asked('investigator', first.database);
    const two = await asked('administrator', first.database);
    const returned = [await returnedFromProvider(one, 'vik.viewer'), await returnedFromProvider(two, 'vik.viewer')] as const;
    const owner = testPool(first.database.ownerUrl);
    const holding = await owner.connect();
    await holding.query('BEGIN');
    await holding.query("SELECT 1 FROM users WHERE subject = 'vik.viewer' FOR UPDATE");

    const answering = Promise.all([comeBack(one, returned[0]), comeBack(two, returned[1])]);
    await vi.waitFor(async () => expect((await owner.query('SELECT 1 FROM pg_locks WHERE NOT granted')).rowCount).toBe(2));
    await holding.query('COMMIT');
    holding.release();
    await owner.end();

    expect((await answering).map((answer) => answer.headers['location'])).toEqual(['/', '/']);
    const events = await rows(first.database.ownerUrl, "SELECT detail FROM audit_events WHERE action = 'user.role.changed' ORDER BY id");
    const changes = events.map((event) => (event['detail'] as { roleChange: { from: string | null; to: string | null } }).roleChange);
    expect(changes).toHaveLength(3);
    const [, earlier, later] = changes;
    expect(earlier?.from).toBe('viewer');
    expect(later?.from).toBe(earlier?.to);
    expect([earlier?.to, later?.to].sort()).toEqual(['administrator', 'investigator']);
    expect((await people(first))[0]?.['role']).toBe(later?.to);
    await two.close();
    await one.close();
    await first.close();
  });
});

const teams = (api: Running) => rows(api.database.ownerUrl, 'SELECT id, origin, external_group_id, name, synced_at, version FROM teams ORDER BY external_group_id');
const members = (api: Running) => rows(api.database.ownerUrl, 'SELECT u.subject, t.external_group_id, m.synced_at FROM team_members m JOIN users u ON u.id = m.user_id JOIN teams t ON t.id = m.team_id ORDER BY 1, 2');

describe('the teams a group makes', () => {
  it('makes one team and one membership of the group a person is in', async () => {
    const api = await running();

    await signIn(api, 'vik.viewer');

    expect(await teams(api)).toEqual([{ id: expect.any(String), origin: 'sso', external_group_id: TEST_GROUPS.viewer, name: TEST_GROUPS.viewer, synced_at: expect.any(Date), version: 1 }]);
    expect(await members(api)).toEqual([{ subject: 'vik.viewer', external_group_id: TEST_GROUPS.viewer, synced_at: expect.any(Date) }]);
    await api.close();
  });

  it('keeps the team and the membership at the next sign-in, and notes when they were last named', async () => {
    const api = await running();
    await signIn(api, 'vik.viewer');
    await rows(api.database.ownerUrl, "UPDATE teams SET synced_at = now() - interval '1 day'");
    await rows(api.database.ownerUrl, "UPDATE team_members SET synced_at = now() - interval '1 day'");
    const [team] = await teams(api);
    const [member] = await members(api);

    await signIn(api, 'vik.viewer');

    const [again, ...others] = await teams(api);
    expect(others).toEqual([]);
    expect(again).toMatchObject({ id: team?.['id'], version: 1 });
    expect((again?.['synced_at'] as Date).getTime()).toBeGreaterThan((team?.['synced_at'] as Date).getTime());
    const [same, ...more] = await members(api);
    expect(more).toEqual([]);
    expect((same?.['synced_at'] as Date).getTime()).toBeGreaterThan((member?.['synced_at'] as Date).getTime());
    await api.close();
  });

  it('keeps names that differ in case or spaces as separate teams, each as the token holds it', async () => {
    const api = await running();

    await signIn(api, 'near.names');

    const names = [' case team', 'Case Team', 'case team', 'case team '];
    expect((await teams(api)).map((team) => [team['external_group_id'], team['name']]).sort()).toEqual(names.map((name) => [name, name]).sort());
    expect((await members(api)).map((member) => member['external_group_id']).sort()).toEqual([...names].sort());
    await api.close();
  });

  it('never moves the time a team was last named backwards', async () => {
    const api = await running();
    await signIn(api, 'vik.viewer');
    await rows(api.database.ownerUrl, "UPDATE teams SET synced_at = now() + interval '1 day'");
    await rows(api.database.ownerUrl, "UPDATE team_members SET synced_at = now() + interval '1 day'");
    const before = [await teams(api), await members(api)];

    const { answer } = await signIn(api, 'vik.viewer');

    expect(answer.headers['location']).toBe('/');
    expect([await teams(api), await members(api)]).toEqual(before);
    await api.close();
  });

  it.each([
    ['the session', 'sessions', ''],
    ['the event of the sign-in', 'audit_events', "WHEN (NEW.action = 'auth.signin' AND NEW.result = 'success')"],
  ])('leaves a repeat sign-in’s team, membership, person and sessions as they were when %s cannot be written', async (_, table, when) => {
    const api = await running();
    await signIn(api, 'vik.viewer');
    await rows(api.database.ownerUrl, "UPDATE teams SET synced_at = now() - interval '1 day'");
    await rows(api.database.ownerUrl, "UPDATE team_members SET synced_at = now() - interval '1 day'");
    const stored = async () => [await teams(api), await members(api), await rows(api.database.ownerUrl, 'SELECT * FROM users ORDER BY id'), await rows(api.database.ownerUrl, 'SELECT * FROM sessions ORDER BY id')];
    const before = await stored();
    await breaks(api, table, when);

    expectRefused((await signIn(api, 'vik.viewer')).answer);

    expect(await stored()).toEqual(before);
    await api.close();
  });

  it.each([
    ['the team', 'teams', ''],
    ['the membership', 'team_members', ''],
    ['the session, after them', 'sessions', ''],
    ['the event of the sign-in, after them', 'audit_events', "WHEN (NEW.action = 'auth.signin' AND NEW.result = 'success')"],
  ])('leaves no team, membership, person or session when %s cannot be written', async (_, table, when) => {
    const api = await running();
    await breaks(api, table, when);

    expectRefused((await signIn(api, 'vik.viewer')).answer);

    expect([await teams(api), await members(api), await people(api), await sessions(api)]).toEqual([[], [], [], []]);
    await api.close();
  });
});

describe('memberships and the claim', () => {
  const memberOf = async (api: Running, subject: string) => (await members(api)).filter((member) => member['subject'] === subject).map((member) => member['external_group_id']);
  const reading = (claim: string, database?: TestDatabase) => running({ ...ssoOf(idp.issuer), sso: { ...ssoOf(idp.issuer).sso, groups_claim: claim } }, undefined, {}, database === undefined ? {} : { database });

  /** A team made in the application and one of the provider, both holding the person. */
  async function held(api: Running, subject: string): Promise<void> {
    await rows(api.database.ownerUrl, "INSERT INTO teams (id, origin, external_group_id, name) VALUES ('0192f000-0000-7000-8000-0000000000b1', 'sso', 'kept-team', 'kept-team'), ('0192f000-0000-7000-8000-0000000000b2', 'local', NULL, 'made here')");
    await rows(api.database.ownerUrl, 'DELETE FROM team_members WHERE user_id = (SELECT id FROM users WHERE subject = $1)', [subject]);
    await rows(api.database.ownerUrl, "INSERT INTO team_members (team_id, user_id, synced_at) SELECT t.id, u.id, now() - interval '1 day' FROM teams t CROSS JOIN users u WHERE u.subject = $1 AND t.id::text LIKE $2", [subject, '0192f000-%-0000000000b_']);
  }
  const storedOf = (api: Running, subject: string) => rows(api.database.ownerUrl, 'SELECT m.team_id, m.synced_at FROM team_members m JOIN users u ON u.id = m.user_id WHERE u.subject = $1 ORDER BY m.team_id', [subject]);
  const rowsOf = async (api: Running, subject: string) => (await storedOf(api, subject)).map((row) => row['team_id']);

  it('are exactly the groups of the new claim, and other people’s and the teams stay', async () => {
    const first = await reading('memberOf');
    const then = await reading('departments', first.database);
    const usual = await running(ssoOf(idp.issuer), undefined, {}, { database: first.database });
    await signIn(first, 'moves.teams');
    await signIn(usual, 'vik.viewer');
    expect(await memberOf(first, 'moves.teams')).toEqual(['team-a', 'team-b']);
    // another person in the team that is about to be left, and a team nobody else is in
    await rows(first.database.ownerUrl, "INSERT INTO team_members (team_id, user_id) SELECT t.id, u.id FROM teams t CROSS JOIN users u WHERE t.external_group_id = 'team-a' AND u.subject = 'vik.viewer'");
    await rows(first.database.ownerUrl, "INSERT INTO teams (id, origin, external_group_id, name) VALUES ('0192f000-0000-7000-8000-0000000000b4', 'sso', 'team-alone', 'team-alone')");
    await rows(first.database.ownerUrl, "INSERT INTO team_members (team_id, user_id) SELECT '0192f000-0000-7000-8000-0000000000b4', id FROM users WHERE subject = 'moves.teams'");
    const ids = async () => new Map((await teams(first)).map((team) => [team['external_group_id'], team['id']]));
    const before = await ids();

    await signIn(then, 'moves.teams');

    expect(await memberOf(first, 'moves.teams')).toEqual(['team-b', 'team-c']);
    expect(await memberOf(first, 'vik.viewer')).toEqual([TEST_GROUPS.viewer, 'team-a']);
    const after = await ids();
    expect([...after.keys()].sort()).toEqual([TEST_GROUPS.viewer, 'team-a', 'team-alone', 'team-b', 'team-c']);
    for (const [group, id] of before) expect(after.get(group)).toBe(id);
    await usual.close();
    await then.close();
    await first.close();
  });

  it('are as they were when a sign-in that would change them cannot be completed', async () => {
    const first = await reading('memberOf');
    const then = await reading('departments', first.database);
    await signIn(first, 'moves.teams');
    const stored = async () => [await teams(first), await members(first)];
    const before = await stored();
    await breaks(then, 'sessions', '');

    expectRefused((await signIn(then, 'moves.teams')).answer);

    expect(await stored()).toEqual(before);
    await then.close();
    await first.close();
  });

  it.each([
    ['an empty list', 'nora.nogroup'],
    ['no claim', 'no.claim'],
  ])('of the provider’s teams end with %s, and those of a team made here stay', async (_, subject) => {
    const api = await running();
    await signIn(api, subject);
    await held(api, subject);

    await signIn(api, subject);

    expect(await rowsOf(api, subject)).toEqual(['0192f000-0000-7000-8000-0000000000b2']);
    await api.close();
  });

  it.each(['mixed.list', 'an.object', 'cut.list', 'held.elsewhere', 'too.many', 'long.name', 'empty.name'])('stay as they were when the claim of %s cannot be read, with one warning', async (subject) => {
    const api = await running();
    await signIn(api, subject);
    await held(api, subject);
    const before = await storedOf(api, subject);
    const written = api.logged().length;

    const { answer } = await signIn(api, subject);

    expect(answer.headers['location']).toBe('/');
    expect(await storedOf(api, subject)).toEqual(before);
    // every warning of the sign-in, whatever it is called
    const warnings = api.logged().slice(written).split('\n').filter((line) => line !== '').map((line) => JSON.parse(line) as { readonly level: number }).filter((line) => line.level >= 40);
    expect(warnings).toEqual([expect.objectContaining({ event: 'identity.groups_unreadable', claim: 'groups' })]);
    expect(JSON.stringify(warnings)).not.toMatch(/neburyx-|kept-team|made here|ggg|g999/);
    await api.close();
  });

  it.each([
    ['1,000 entries', 'many.groups', Array.from({ length: 1000 }, (_, index) => `many-${index}`)],
    ['a name of 255 characters', 'name.255', ['n'.repeat(255)]],
    ['a name of one character', 'name.1', ['n']],
  ])('follow a claim with %s', async (_, subject, names) => {
    const api = await running();

    await signIn(api, subject);

    expect((await memberOf(api, subject)).sort()).toEqual([...names].sort());
    await api.close();
  });

  it('follow one name given as text in the configured claim', async () => {
    const api = await reading('memberOf');

    await signIn(api, 'solo.name');

    expect(await memberOf(api, 'solo.name')).toEqual(['team-solo']);
    await api.close();
  });

  /** Holds a lock until both callbacks wait, so that the two are under way together. */
  async function together(database: TestDatabase, hold: string, end: 'COMMIT' | 'ROLLBACK', answering: () => Promise<readonly Awaited<ReturnType<typeof comeBack>>[]>): Promise<void> {
    const owner = testPool(database.ownerUrl);
    const holding = await owner.connect();
    let both: ReturnType<typeof answering> | undefined;
    try {
      await holding.query('BEGIN');
      await holding.query(hold);
      both = answering();
      await vi.waitFor(async () => expect((await owner.query('SELECT 1 FROM pg_locks WHERE NOT granted')).rowCount).toBe(2));
    } finally {
      await holding.query(end);
      holding.release();
      await owner.end();
    }
    expect((await both).map((answer) => answer.headers['location'])).toEqual(['/', '/']);
  }

  it('make one team of a group two people are first seen in at once', async () => {
    const api = await running();
    const returned = [await returnedFromProvider(api, 'first.new'), await returnedFromProvider(api, 'second.new')] as const;

    // a team of that group not yet committed, which both wait behind and which then never was
    await together(api.database, "INSERT INTO teams (id, origin, external_group_id, name) VALUES ('0192f000-0000-7000-8000-0000000000b3', 'sso', 'new-team', 'new-team')", 'ROLLBACK', () => Promise.all([comeBack(api, returned[0]), comeBack(api, returned[1])]));

    expect((await teams(api)).map((team) => team['external_group_id'])).toEqual(['new-team']);
    expect((await members(api)).map((member) => member['subject'])).toEqual(['first.new', 'second.new']);
    await api.close();
  });

  it('are those of one of two sign-ins of a person made at once, whole', async () => {
    const one = await reading('memberOf');
    const two = await reading('departments', one.database);
    await signIn(one, 'moves.teams');
    // a start that is neither of the two results, so that a sign-in that changed nothing would show
    await rows(one.database.ownerUrl, 'DELETE FROM team_members');
    await rows(one.database.ownerUrl, "INSERT INTO teams (id, origin, external_group_id, name) VALUES ('0192f000-0000-7000-8000-0000000000b5', 'sso', 'team-before', 'team-before')");
    await rows(one.database.ownerUrl, "INSERT INTO team_members (team_id, user_id) SELECT '0192f000-0000-7000-8000-0000000000b5', id FROM users WHERE subject = 'moves.teams'");
    const returned = [await returnedFromProvider(one, 'moves.teams'), await returnedFromProvider(two, 'moves.teams')] as const;

    await together(one.database, "SELECT 1 FROM users WHERE subject = 'moves.teams' FOR UPDATE", 'COMMIT', () => Promise.all([comeBack(one, returned[0]), comeBack(two, returned[1])]));

    expect([['team-a', 'team-b'], ['team-b', 'team-c']]).toContainEqual(await memberOf(one, 'moves.teams'));
    await two.close();
    await one.close();
  });
});

describe('the record of a change of memberships', () => {
  const SQL = "SELECT actor_id, actor_role, result, source_id, trace_id, at, detail FROM audit_events WHERE action = 'team.membership.changed' ORDER BY id";
  const changes = (api: Running) => rows(api.database.ownerUrl, SQL);
  const changesOf = async (api: Running, subject: string) => (await rows(api.database.ownerUrl, SQL.replace('ORDER BY id', 'AND actor_id = (SELECT id FROM users WHERE subject = $1) ORDER BY id'), [subject])).map((event) => event['detail']);
  /** The queue writes in order, so once this person's event is stored every earlier one is. */
  const drained = async (api: Running, subject = 'alex.admin') => {
    await signIn(api, subject);
    await vi.waitFor(async () => expect(await changesOf(api, subject)).toHaveLength(1));
  };

  it('is one event with the counts and the person, and names no group', async () => {
    const api = await running({ ...ssoOf(idp.issuer), sso: { ...ssoOf(idp.issuer).sso, roles: { viewer: [TEST_GROUPS.viewer] } } });

    await signIn(api, 'vik.viewer');
    await vi.waitFor(async () => expect(await changes(api)).toHaveLength(1));

    const [vik] = await rows(api.database.ownerUrl, "SELECT id FROM users WHERE subject = 'vik.viewer'");
    const [signedIn] = await rows(api.database.ownerUrl, "SELECT trace_id FROM audit_events WHERE action = 'auth.signin'");
    const [event] = await changes(api);
    expect(event).toEqual({ actor_id: vik?.['id'], actor_role: 'viewer', result: 'success', source_id: null, trace_id: signedIn?.['trace_id'], at: expect.any(Date), detail: { membershipChange: { added: 1, removed: 0 } } });
    expect(JSON.stringify(event)).not.toContain('neburyx-');
    await api.close();
  });

  it('counts what was added and what was removed', async () => {
    const first = await running({ ...ssoOf(idp.issuer), sso: { ...ssoOf(idp.issuer).sso, groups_claim: 'memberOf' } });
    const then = await running({ ...ssoOf(idp.issuer), sso: { ...ssoOf(idp.issuer).sso, groups_claim: 'departments' } }, undefined, {}, { database: first.database });

    await signIn(first, 'moves.teams');
    await vi.waitFor(async () => expect(await changesOf(first, 'moves.teams')).toHaveLength(1));
    await signIn(then, 'moves.teams');
    await vi.waitFor(async () => expect(await changesOf(first, 'moves.teams')).toHaveLength(2));

    expect(await changesOf(first, 'moves.teams')).toEqual([{ membershipChange: { added: 2, removed: 0 } }, { membershipChange: { added: 1, removed: 1 } }]);
    await then.close();
    await first.close();
  });

  it('is not written for a sign-in that changes no membership', async () => {
    const api = await running();
    await signIn(api, 'vik.viewer');

    await signIn(api, 'vik.viewer');
    await signIn(api, 'nora.nogroup');
    await drained(api);

    expect(await changes(api)).toHaveLength(2);
    expect(await changesOf(api, 'vik.viewer')).toEqual([{ membershipChange: { added: 1, removed: 0 } }]);
    await api.close();
  });

  it('is not written for a sign-in that is not completed', async () => {
    const api = await running();
    await breaks(api, 'sessions', '');
    expectRefused((await signIn(api, 'vik.viewer')).answer);
    await rows(api.database.ownerUrl, 'DROP TRIGGER refuse_sessions ON sessions');

    await drained(api);

    expect(await changes(api)).toHaveLength(1);
    await api.close();
  });

  it('is one event for a sign-in that only removes', async () => {
    const api = await running();
    await signIn(api, 'nora.nogroup');
    await rows(api.database.ownerUrl, "INSERT INTO teams (id, origin, external_group_id, name) VALUES ('0192f000-0000-7000-8000-0000000000b6', 'sso', 'left-team', 'left-team')");
    await rows(api.database.ownerUrl, "INSERT INTO team_members (team_id, user_id) SELECT '0192f000-0000-7000-8000-0000000000b6', id FROM users WHERE subject = 'nora.nogroup'");

    await signIn(api, 'nora.nogroup');
    await drained(api);

    expect(await changesOf(api, 'nora.nogroup')).toEqual([{ membershipChange: { added: 0, removed: 1 } }]);
    await api.close();
  });

  it('is not written for a sign-in whose commit fails', async () => {
    const api = await running();
    // refused at the commit itself, after every write of the sign-in
    await rows(api.database.ownerUrl, "CREATE FUNCTION refuse_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused by the test'; END $$");
    await rows(api.database.ownerUrl, 'CREATE CONSTRAINT TRIGGER refuse_commit AFTER INSERT ON sessions DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION refuse_commit()');
    expectRefused((await signIn(api, 'vik.viewer')).answer);
    await rows(api.database.ownerUrl, 'DROP TRIGGER refuse_commit ON sessions');

    await drained(api);

    expect(await changes(api)).toHaveLength(1);
    expect(await members(api)).toHaveLength(1);
    await api.close();
  });

  it('does not refuse the sign-in when it cannot be written', async () => {
    const api = await running(ssoOf(idp.issuer), undefined, { NEBURYX_AUDIT_RETRY_LIMIT: '0' });
    await breaks(api, 'audit_events', "WHEN (NEW.action = 'team.membership.changed')");

    const { answer, session } = await signIn(api, 'vik.viewer');

    expect(answer.headers['location']).toBe('/');
    expect((await me(api, session)).statusCode).toBe(200);
    expect(await members(api)).toHaveLength(1);
    await vi.waitFor(() => expect(api.logged()).toContain('"event":"audit.event_failed"'), { timeout: 4000 });
    expect(await changes(api)).toEqual([]);
    await api.close();
  });
});

describe('a membership and what a person may do', () => {
  const ASKED = ['/v1/me', '/v1/me/preferences', '/v1/sources', '/v1/investigations', '/v1/views'];
  /** Every answer to the session, without what differs between any two requests. */
  const answers = async (api: Running, session: string) =>
    Promise.all(
      ASKED.map(async (url) => {
        const response = await api.app.inject({ url, headers: { host: HOST, cookie: session } });
        const body = response.json() as { error?: { traceId?: string } };
        delete body.error?.traceId;
        return [url, response.statusCode, body];
      }),
    );

  it.each([
    ['a role', { viewer: [TEST_GROUPS.viewer] }, [200, 200, 200, 200, 200]],
    ['no role', {}, [200, 403, 403, 403, 403]],
  ])('answers the same with memberships and without, for a person with %s', async (_, roles, statuses) => {
    const api = await running({ ...ssoOf(idp.issuer), sso: { ...ssoOf(idp.issuer).sso, roles } });
    const { session } = await signIn(api, 'vik.viewer');
    expect(await members(api)).toHaveLength(1);
    const within = await answers(api, session);

    await rows(api.database.ownerUrl, 'DELETE FROM team_members');
    const without = await answers(api, session);
    await rows(api.database.ownerUrl, "INSERT INTO teams (id, origin, external_group_id, name) VALUES ('0192f000-0000-7000-8000-0000000000b7', 'local', NULL, 'administrator')");
    await rows(api.database.ownerUrl, "INSERT INTO team_members (team_id, user_id) SELECT t.id, u.id FROM teams t CROSS JOIN users u");
    const inMore = await answers(api, session);

    expect(within.map(([, status]) => status)).toEqual(statuses);
    expect(without).toEqual(within);
    expect(inMore).toEqual(within);
    await api.close();
  });
});

describe('signing out at the provider', () => {
  const PATH = '/v1/auth/oidc/logout';
  const go = (api: Running, cookie: string, site = 'same-origin') => api.app.inject({ url: PATH, headers: { host: HOST, cookie, 'sec-fetch-site': site } });
  const signOut = async (api: Running, session: string) => {
    const seen = await me(api, session);
    return api.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { host: HOST, origin: ORIGIN, cookie: session, 'x-neburyx-proof': String(seen.headers['x-neburyx-proof']) } });
  };

  it('ends the session here first, then sends the browser to the provider, which ends its own and sends it to the sign-in page', async () => {
    const api = await running();
    const browser = testBrowser(idp.issuer);
    const headers = await before(api.app);
    const started = await login(api.app, headers);
    const address = new URL(await browser.signIn(started.json<{ authorizationUrl: string }>().authorizationUrl, 'vik.viewer'));
    const answer = await comeBack(api, { path: `${address.pathname}${address.search}`, binding: pairOf(cookiesOf(started.headers['set-cookie']), 'nbx_oidc') });
    const session = pairOf(cookiesOf(answer.headers['set-cookie']), 'nbx_session');

    const out = await signOut(api, session);

    expect(out.statusCode).toBe(204);
    expect((await me(api, session)).statusCode).toBe(401);
    const value = pairOf(cookiesOf(out.headers['set-cookie']), 'nbx_oidc_out');
    expect(out.headers['set-cookie']).toContainEqual(expect.stringMatching(/^nbx_oidc_out=[A-Za-z0-9_-]{43}; Path=\/; Max-Age=60; HttpOnly; SameSite=Strict$/));

    const away = await go(api, value);

    expect(away.statusCode).toBe(303);
    expect(away.headers['set-cookie']).toEqual([expect.stringMatching(/^nbx_oidc_out=; Path=\/; Max-Age=0; HttpOnly; SameSite=Strict$/)]);
    const atProvider = new URL(String(away.headers['location']));
    expect(atProvider.origin).toBe(idp.issuer);
    expect(Object.fromEntries(atProvider.searchParams)).toEqual({ client_id: CLIENT_ID, post_logout_redirect_uri: `${ORIGIN}/signin` });
    expect(await browser.signOut(atProvider.href)).toBe(`${ORIGIN}/signin`);
    expect((await go(api, value)).headers['location']).toBe('/signin');
    await api.close();
  });

  it('sends nobody to the provider without a value of this sign-out or from another site', async () => {
    const api = await running();
    const { session } = await signIn(api, 'vik.viewer');
    const value = pairOf(cookiesOf((await signOut(api, session)).headers['set-cookie']), 'nbx_oidc_out');

    const answers = [await go(api, ''), await go(api, `nbx_oidc_out=${'a'.repeat(43)}`), await go(api, value, 'cross-site')];

    expect(answers.map((answer) => [answer.statusCode, answer.headers['location']])).toEqual(answers.map(() => [303, '/signin']));
    await api.close();
  });

  it('is unknown with accounts kept in the application', async () => {
    const api = await running(USER_BASED, undefined, TOTP_ENVIRONMENT);

    expect((await go(api, '')).statusCode).toBe(404);
    await api.close();
  });
});
