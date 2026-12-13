import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest, type IncomingHttpHeaders, type OutgoingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIdentityExtension } from '@neburyx/ee-auth';
import { createSessionStore, parseSessionSettings, proofOf, setCookie } from '@neburyx/ee-auth/testing';
import type { FastifyInstance } from 'fastify';
import pg from 'pg';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { z } from 'zod';
import { registeredRoutesOf } from '../app.js';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { authBlockOf, SSO_SECRET_ENV } from '../testing/sign-in-mapping.js';
import { startApi, stopApi, webRoot } from '../testing/start-api.js';
import { TOTP_ENVIRONMENT, USER_BASED } from '../testing/totp-key.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const ALICE = '0192f000-0000-7000-8000-000000000001';
const BEA = '0192f000-0000-7000-8000-000000000002';
const HOST = 'localhost:8080';
const ORIGIN = `http://${HOST}`;
const SIGN_IN_BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };

const folder = mkdtempSync(join(tmpdir(), 'nbx-sessions-'));
let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  rmSync(webRoot, { recursive: true, force: true });
  clearRegisteredExtension();
});

function mappingFile(name: string, content: Record<string, unknown>): string {
  const path = join(folder, `${name}.yaml`);
  writeFileSync(path, stringify({ sources: [], ...content }));
  return path;
}

const LOOPBACK = mappingFile('loopback', { auth: USER_BASED, server: { public_url: ORIGIN } });

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  // with a mode, migrate loads the sign-in code and applies its migrations too
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: LOOPBACK }, SHIPPED, SIGN_IN_BUILD);
  expect([result.code, result.stderr]).toEqual([0, '']);
  return database;
}

async function running(file = LOOPBACK, build: typeof SIGN_IN_BUILD = SIGN_IN_BUILD) {
  const database = await migrated();
  let logged = '';
  const logger = pino({ level: 'trace' }, { write: (line: string) => (logged += line) });
  const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...TOTP_ENVIRONMENT, ...SSO_SECRET_ENV }, undefined, { ...build, logger });
  if (result.exitCode !== 0) throw new Error(stderr);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ('${ALICE}', 'local', 'alice', 'Alice', 'investigator'), ('${BEA}', 'local', 'bea', 'Bea', NULL)`);
  const parsed = parseSessionSettings({});
  if (!parsed.ok) throw new Error('the default limits are invalid');
  const pool: pg.Pool = testPool(database.appUrl);
  const store = createSessionStore({ pool, limits: parsed.limits });
  const issued = async (userId = ALICE): Promise<string> => {
    const token = await store.issue(userId);
    if (token === undefined) throw new Error('no session was issued');
    return token;
  };
  const events = (action: string) => rows(database.ownerUrl, `SELECT actor_id, actor_role, action, result FROM audit_events WHERE action = '${action}'`);
  const close = async (): Promise<void> => {
    await stopApi(result);
    await pool.end();
  };
  return { app: result.app, database, issued, events, close, logged: () => logged };
}

type Running = Awaited<ReturnType<typeof running>>;

const session = (token: string) => ({ host: HOST, cookie: `nbx_session=${token}` });
const proved = (token: string) => ({ ...session(token), origin: ORIGIN, 'x-neburyx-proof': proofOf('session', token) });
const signOut = (app: FastifyInstance, headers: Record<string, string>) => app.inject({ method: 'POST', url: '/v1/auth/logout', headers });
const activity = async (api: Running) => ({
  sessions: await rows(api.database.ownerUrl, 'SELECT last_seen_at, idle_expires_at, revoked_at FROM sessions ORDER BY created_at'),
  users: await rows(api.database.ownerUrl, 'SELECT last_active_at FROM users ORDER BY id'),
});
const aged = (api: Running) => rows(api.database.ownerUrl, `UPDATE sessions SET last_seen_at = now() - interval '5 minutes', idle_expires_at = now() + interval '5 minutes'`);

describe('the person of a request', () => {
  it('is the one of its live session, and nobody for every other cookie', async () => {
    const api = await running();
    const live = await api.issued();
    const me = await api.app.inject({ url: '/v1/me', headers: session(live) });
    expect(me.json()).toMatchObject({ principal: { id: ALICE, role: 'investigator' }, identityMode: 'user_based' });
    expect(me.headers['x-neburyx-proof']).toBe(proofOf('session', live));

    const expired = await api.issued();
    const revoked = await api.issued();
    const ofDisabled = await api.issued(BEA);
    // named by token, and ended well in the past: neither the order two sessions were made in nor the gap between the database's clock and the application's decides which session is which
    const end = (column: string, value: string, token: string) => rows(api.database.ownerUrl, `UPDATE sessions SET ${column} = ${value} WHERE id = sha256(convert_to('${token}', 'UTF8')) RETURNING id`);
    expect(await end('idle_expires_at', `now() - interval '1 hour'`, expired)).toHaveLength(1);
    expect(await end('revoked_at', 'now()', revoked)).toHaveLength(1);
    await rows(api.database.ownerUrl, `UPDATE users SET status = 'disabled' WHERE id = '${BEA}'`);
    const unknown = `${'z'.repeat(42)}A`;
    const cookies = [undefined, '', `nbx_session=${unknown}`, `nbx_session=${expired}`, `nbx_session=${revoked}`, `nbx_session=${ofDisabled}`, 'nbx_session=short', `__Host-nbx_session=${live}`, `nbx_session=${live}; nbx_session=${live}`];
    for (const cookie of cookies) expect((await api.app.inject({ url: '/v1/me', headers: { host: HOST, ...(cookie === undefined ? {} : { cookie }) } })).statusCode, String(cookie)).toBe(401);
    await api.close();
  });

  it('changes nothing until the request shows the proof, and then the change is theirs', async () => {
    const api = await running();
    const token = await api.issued();
    const write = (headers: Record<string, string>) => api.app.inject({ method: 'PUT', url: '/v1/me/preferences', headers, payload: { preferences: { tour: 'skipped' } } });

    expect((await write(session(token))).statusCode).toBe(403);
    expect((await write({ ...proved(token), origin: 'http://evil.example' })).statusCode).toBe(403);
    expect((await write({ ...proved(token), host: 'evil.example' })).statusCode).toBe(403);
    expect(await rows(api.database.ownerUrl, 'SELECT * FROM user_preferences')).toEqual([]);
    expect((await write(proved(token))).statusCode).toBe(200);
    expect(await rows(api.database.ownerUrl, 'SELECT user_id FROM user_preferences')).toEqual([{ user_id: ALICE }]);
    await vi.waitFor(async () => expect(await api.events('access.denied')).toHaveLength(3));
    await api.close();
  });
});

describe('making a session', () => {
  it('gives no token when the commit answers that the transaction was rolled back', async () => {
    const api = await running();
    const pool: pg.Pool = testPool(api.database.appUrl);
    const parsed = parseSessionSettings({});
    if (!parsed.ok) throw new Error('the default limits are invalid');
    // a statement that failed and was swallowed leaves the transaction aborted, and its COMMIT is answered ROLLBACK without an error
    const issuing = createSessionStore({ pool, limits: parsed.limits }).issue(ALICE, async (client) => (await client.query('SELECT 1 FROM no_such_table').catch(() => undefined), true));
    await expect(issuing).rejects.toThrow();
    expect(await rows(api.database.ownerUrl, 'SELECT 1 FROM sessions')).toEqual([]);
    await pool.end();
    await api.close();
  });
});

describe('the activity of a session', () => {
  it('moves only for an accepted request made by the application itself', async () => {
    const api = await running();
    const alice = await api.issued();
    const bea = await api.issued(BEA);
    await aged(api);
    const before = await activity(api);

    expect((await api.app.inject({ url: '/v1/me', headers: session(alice) })).statusCode).toBe(200);
    expect((await api.app.inject({ url: '/v1/me', headers: { ...session(alice), origin: 'http://evil.example' } })).statusCode).toBe(403);
    expect((await api.app.inject({ url: '/v1/me/preferences', headers: proved(bea) })).statusCode).toBe(403);
    expect(await activity(api)).toEqual(before);

    expect((await api.app.inject({ url: '/v1/me', headers: { ...session(alice), 'sec-fetch-site': 'same-origin' } })).statusCode).toBe(200);
    const after = await activity(api);
    expect(after.sessions[0]).not.toEqual(before.sessions[0]);
    expect(after.sessions[1]).toEqual(before.sessions[1]);
    expect(after.users[0]?.['last_active_at']).not.toBeNull();
    await api.close();
  });

  it('that cannot be written does not fail the request', async () => {
    const api = await running();
    const token = await api.issued();
    await aged(api);
    await rows(api.database.ownerUrl, `REVOKE UPDATE ON sessions FROM ${api.database.appRole}`);

    expect((await api.app.inject({ url: '/v1/me', headers: proved(token) })).statusCode).toBe(200);
    expect(api.logged()).toContain('identity.renewal_failed');
    await api.close();
  });
});

describe('signing out', () => {
  it('ends that session alone, clears both cookies and records it once, for a person with no role too', async () => {
    const api = await running();
    const alice = await api.issued();
    const other = await api.issued();
    const bea = await api.issued(BEA);

    expect((await signOut(api.app, session(alice))).statusCode).toBe(403);
    expect((await signOut(api.app, { ...proved(alice), origin: 'http://evil.example' })).statusCode).toBe(403);

    const response = await signOut(api.app, proved(alice));
    expect(response.statusCode).toBe(204);
    expect(response.headers['set-cookie']).toEqual(['nbx_session=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict', 'nbx_pre=; Path=/; Max-Age=0; HttpOnly; SameSite=Strict']);
    expect((await api.app.inject({ url: '/v1/me', headers: session(alice) })).statusCode).toBe(401);
    expect((await api.app.inject({ url: '/v1/me', headers: session(other) })).statusCode).toBe(200);
    expect((await signOut(api.app, proved(alice))).statusCode).toBe(401);
    expect((await signOut(api.app, proved(bea))).statusCode).toBe(204);
    await vi.waitFor(async () => expect((await api.events('auth.signout')).map((event) => event['actor_id']).sort()).toEqual([ALICE, BEA]));

    for (const secret of [alice, other, bea, proofOf('session', alice), proofOf('session', bea)]) expect(api.logged()).not.toContain(secret);
    await api.close();
  });

  it('answers both of two at once, and records one', async () => {
    const api = await running();
    const token = await api.issued();
    const holder = new pg.Client({ connectionString: api.database.ownerUrl });
    await holder.connect();
    await holder.query('BEGIN');
    await holder.query('SELECT 1 FROM sessions FOR UPDATE');

    // both find the session, then both wait to end it
    const both = Promise.all([signOut(api.app, proved(token)), signOut(api.app, proved(token))]);
    await vi.waitFor(async () => expect(await rows(api.database.ownerUrl, `SELECT 1 FROM pg_locks WHERE NOT granted`)).toHaveLength(2));
    await holder.query('COMMIT');
    await holder.end();

    expect((await both).map((response) => response.statusCode)).toEqual([204, 204]);
    await vi.waitFor(async () => expect(await api.events('auth.signout')).toHaveLength(1));
    await api.close();
  });

  it('that cannot be recorded still ends the session', async () => {
    const api = await running();
    const token = await api.issued();
    await rows(api.database.ownerUrl, `REVOKE INSERT ON audit_events FROM ${api.database.appRole}`);

    expect((await signOut(api.app, proved(token))).statusCode).toBe(204);
    expect((await api.app.inject({ url: '/v1/me', headers: session(token) })).statusCode).toBe(401);
    expect((await api.app.inject({ url: '/v1/auth/sign-in', headers: { host: HOST } })).statusCode).toBe(200);
    for (const secret of [token, proofOf('session', token)]) expect(api.logged()).not.toContain(secret);
    await api.close();
  });

  it('that cannot end the session says so, keeps the cookie and records nothing', async () => {
    const api = await running();
    const token = await api.issued();
    await rows(api.database.ownerUrl, `REVOKE UPDATE ON sessions FROM ${api.database.appRole}`);

    const response = await signOut(api.app, proved(token));

    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
    expect(response.headers['set-cookie']).toBeUndefined();
    expect((await api.app.inject({ url: '/v1/me', headers: session(token) })).statusCode).toBe(200);
    expect(await api.events('auth.signout')).toEqual([]);
    for (const secret of [token, proofOf('session', token)]) expect(api.logged()).not.toContain(secret);
    await api.close();
  });
});

describe('behind a proxy that ends TLS', () => {
  it('gives the proofs before a session and takes the session cookie of https', async () => {
    const api = await running(mappingFile('proxy', { auth: authBlockOf('sso'), server: { public_url: 'https://nbx.example', trusted_proxies: ['127.0.0.1'] } }));
    const forwarded = { host: 'nbx.example', 'x-forwarded-proto': 'https' };

    const facts = await api.app.inject({ url: '/v1/auth/sign-in', headers: { ...forwarded, 'x-neburyx-proof-request': '1' } });
    expect(String(facts.headers['set-cookie'])).toMatch(/^__Host-nbx_pre=.+; Secure; SameSite=Strict$/);
    expect(facts.headers['strict-transport-security']).toBe('max-age=31536000');

    const token = await api.issued();
    const me = await api.app.inject({ url: '/v1/me', headers: { ...forwarded, cookie: `__Host-nbx_session=${token}` } });
    expect(me.statusCode).toBe(200);
    expect((await api.app.inject({ url: '/v1/me', headers: { host: 'nbx.example', cookie: `__Host-nbx_session=${token}` } })).statusCode).toBe(403);
    const out = await api.app.inject({ method: 'POST', url: '/v1/auth/logout', headers: { ...forwarded, cookie: `__Host-nbx_session=${token}`, origin: 'https://nbx.example', 'x-neburyx-proof': String(me.headers['x-neburyx-proof']) } });
    expect(out.statusCode).toBe(204);
    expect(out.headers['set-cookie']).toContain('__Host-nbx_session=; Path=/; Max-Age=0; HttpOnly; Secure; SameSite=Strict');
    await api.close();
  });
});

/** A build whose sign-in code also has a route that makes a session, as a sign-in will; no such route ships. */
function buildThatSignsIn(issue: (refuse: boolean) => Promise<string | undefined>, addresses: (string | undefined)[]): typeof SIGN_IN_BUILD {
  const loadIdentity = async (): Promise<ReturnType<typeof createIdentityExtension>> => {
    const extension = createIdentityExtension();
    const start: NonNullable<typeof extension.signInRoutes>[number] = {
      method: 'POST',
      url: '/v1/auth/test/start',
      permission: 'public',
      requestSchema: z.strictObject({ refuse: z.boolean().optional() }),
      handler: async (request) => {
        addresses.push(request.clientAddress);
        const token = await issue(z.object({ refuse: z.boolean().optional() }).parse(request.body).refuse === true);
        return token === undefined ? {} : { cookies: [setCookie('session', token, true)] };
      },
    };
    return { ...extension, signInRoutes: [...(extension.signInRoutes ?? []), start] };
  };
  return { extensionLoader: { ...SIGN_IN_BUILD.extensionLoader, loadIdentity } };
}

/** A reverse proxy on a socket that ends the browser's connection, as `proto` says, and passes it on over http. */
async function proxyTo(port: number, proto: () => string, hop: () => string): Promise<{ readonly server: Server; readonly port: number }> {
  const server = createServer((incoming, outgoing) => {
    const sent = incoming.headers['x-forwarded-for'];
    const headers = { ...incoming.headers, 'x-forwarded-proto': proto(), 'x-forwarded-for': sent === undefined ? hop() : `${String(sent)}, ${hop()}` };
    incoming.pipe(httpRequest({ host: '127.0.0.1', port, method: incoming.method, path: incoming.url, headers }, (answer) => {
      outgoing.writeHead(answer.statusCode ?? 502, answer.headers);
      answer.pipe(outgoing);
    }));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  return { server, port: (server.address() as AddressInfo).port };
}

interface Answered {
  readonly status: number;
  readonly headers: IncomingHttpHeaders;
}

const through = (port: number, path: string, headers: OutgoingHttpHeaders, body?: unknown): Promise<Answered> =>
  new Promise((resolve, reject) => {
    const sent = httpRequest({ host: '127.0.0.1', port, path, method: body === undefined ? 'GET' : 'POST', headers: { host: 'nbx.example', ...headers, ...(body === undefined ? {} : { 'content-type': 'application/json' }) } }, (answer) => {
      answer.resume();
      answer.on('end', () => resolve({ status: answer.statusCode ?? 0, headers: answer.headers }));
    });
    sent.on('error', reject);
    sent.end(body === undefined ? undefined : JSON.stringify(body));
  });

describe('a sign-in through a reverse proxy on a socket', () => {
  it('makes a session whose cookie the next requests carry, and reports the hop the proxy saw', async () => {
    let issue = async (_refuse: boolean): Promise<string | undefined> => undefined;
    const addresses: (string | undefined)[] = [];
    const api = await running(mappingFile('socket-proxy', { auth: USER_BASED, server: { public_url: 'https://nbx.example', trusted_proxies: ['127.0.0.1'] } }), buildThatSignsIn((refuse) => issue(refuse), addresses));
    const parsed = parseSessionSettings({});
    if (!parsed.ok) throw new Error('the default limits are invalid');
    const pool = testPool(api.database.appUrl);
    const store = createSessionStore({ pool, limits: parsed.limits });
    issue = (refuse) => store.issue(ALICE, async () => !refuse);
    let proto = 'https';
    let hop = '203.0.113.4';
    const proxy = await proxyTo((api.app.server.address() as AddressInfo).port, () => proto, () => hop);

    const facts = await through(proxy.port, '/v1/auth/sign-in', { 'x-neburyx-proof-request': '1' });
    const before = String(facts.headers['set-cookie']).split(';')[0] ?? '';
    const proofs = { origin: 'https://nbx.example', cookie: before, 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) };

    const refused = await through(proxy.port, '/v1/auth/test/start', proofs, { refuse: true });
    expect([refused.status, refused.headers['set-cookie']]).toEqual([204, undefined]);
    const signedIn = await through(proxy.port, '/v1/auth/test/start', { ...proofs, 'x-forwarded-for': '198.51.100.7' }, {});
    expect(signedIn.status).toBe(204);
    const cookie = String(signedIn.headers['set-cookie']);
    expect(cookie).toMatch(/^__Host-nbx_session=[^;]{43}; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
    hop = 'unknown';
    await through(proxy.port, '/v1/auth/test/start', proofs, { refuse: true });
    expect(addresses).toEqual(['203.0.113.4', '203.0.113.4', undefined]);

    const held = { cookie: cookie.split(';')[0] ?? '' };
    await aged(api);
    const used = await activity(api);
    const me = await through(proxy.port, '/v1/me', { ...held, 'sec-fetch-site': 'same-origin', 'x-forwarded-host': 'evil.example' });
    expect(me.status).toBe(200);
    expect((await activity(api)).sessions).not.toEqual(used.sessions);
    proto = 'http';
    expect((await through(proxy.port, '/v1/me', held)).status).toBe(403);
    proto = 'https';
    const out = await through(proxy.port, '/v1/auth/logout', { ...held, origin: 'https://nbx.example', 'x-neburyx-proof': String(me.headers['x-neburyx-proof']) }, {});
    expect(out.status).toBe(204);
    expect((await through(proxy.port, '/v1/me', held)).status).toBe(401);
    expect((await through(proxy.port, '/v1/auth/sign-in', {})).status).toBe(200);
    for (const secret of [before, held.cookie, proofs['x-neburyx-proof'], String(me.headers['x-neburyx-proof'])].map((text) => text.slice(text.indexOf('=') + 1))) expect(api.logged()).not.toContain(secret);

    proxy.server.close();
    await pool.end();
    await api.close();
  });

  it('is refused through a proxy the settings do not name', async () => {
    const api = await running(mappingFile('untrusted-proxy', { auth: USER_BASED, server: { public_url: 'https://nbx.example' } }));
    const proxy = await proxyTo((api.app.server.address() as AddressInfo).port, () => 'https', () => '203.0.113.4');

    const facts = await through(proxy.port, '/v1/auth/sign-in', { 'x-neburyx-proof-request': '1' });

    expect([facts.status, facts.headers['set-cookie'], facts.headers['x-neburyx-proof']]).toEqual([403, undefined, undefined]);
    proxy.server.close();
    await api.close();
  });
});

describe('every route of a person', () => {
  it('answers 401 to an ended session that shows its proof', async () => {
    const api = await running();
    const token = await api.issued();
    await rows(api.database.ownerUrl, 'UPDATE sessions SET revoked_at = now()');
    const routes = registeredRoutesOf(api.app).filter((route) => route.permission === 'principal');
    expect(routes.length).toBeGreaterThan(20);

    for (const { method, url } of routes) {
      if (method !== 'GET' && method !== 'HEAD' && method !== 'POST' && method !== 'PUT' && method !== 'DELETE') throw new Error(`the sweep cannot call ${method} ${url}`);
      const sent = method === 'GET' || method === 'HEAD' ? {} : { payload: '{' };
      const response = await api.app.inject({ method, url: url.replace(/:[A-Za-z]+/g, 'x'), headers: { ...proved(token), 'content-type': 'application/json' }, ...sent });
      expect(response.statusCode, `${method} ${url}`).toBe(401);
    }
    await api.close();
  });
});

describe('the start', () => {
  it('registers the daily task that deletes dead sessions', async () => {
    const api = await running();

    await vi.waitFor(async () => expect((await rows(api.database.ownerUrl, 'SELECT identifier FROM graphile_worker._private_known_crontabs')).map((row) => row['identifier'])).toContain('delete-dead-sessions'), { timeout: 10_000 });
    await api.close();
  });

  it.each([
    ['no public URL', { auth: authBlockOf('sso') }, {}, 'server.public_url'],
    ['an idle limit that is not a number', { auth: authBlockOf('sso', { session: { idle_minutes: 'long' } }), server: { public_url: ORIGIN } }, {}, 'auth.session.idle_minutes'],
    ['a cleartext listener open to other machines', { auth: authBlockOf('sso'), server: { public_url: ORIGIN } }, { NEBURYX_HOST: '0.0.0.0' }, 'loopback'],
  ])('stops with %s, naming it', async (name, content, env, named) => {
    const database = await migrated();

    const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl, ...SSO_SECRET_ENV, NEBURYX_CONFIG: mappingFile(name.replaceAll(' ', '-'), content), ...env }, undefined, SIGN_IN_BUILD);

    expect(result.exitCode).toBe(1);
    expect(stderr).toContain(named);
  });

  it('with no mode mounts no sign-out, adds no header and no task', async () => {
    const database = await migrated();
    const { result } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: mappingFile('none', { server: { public_url: 'https://nbx.example' } }) }, undefined, SIGN_IN_BUILD);
    if (result.exitCode !== 0) throw new Error('the start failed');

    expect((await result.app.inject({ method: 'POST', url: '/v1/auth/logout' })).statusCode).toBe(404);
    const me = await result.app.inject({ url: '/v1/me' });
    expect([me.statusCode, me.headers['x-frame-options'], me.headers['strict-transport-security'], me.headers['x-neburyx-proof']]).toEqual([200, undefined, undefined, undefined]);
    await stopApi(result);
  });
});
