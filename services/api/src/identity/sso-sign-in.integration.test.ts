import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createIdentityExtension } from '@neburyx/ee-auth';
import { CLIENT_ID, CLIENT_SECRET, startTestIdp, type TestIdp } from '@neburyx/test-idp';
import type { FastifyInstance } from 'fastify';
import pino from 'pino';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { clearRegisteredExtension } from '../profile/extension.js';
import { rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { startApi, stopApi, webRoot } from '../testing/start-api.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const HOST = 'localhost:8080';
const ORIGIN = `http://${HOST}`;
const CALLBACK = `${ORIGIN}/v1/auth/oidc/callback`;
const SECRET_ENV = { OIDC_CLIENT_SECRET: CLIENT_SECRET };
const SIGN_IN_BUILD = { extensionLoader: { load: async () => ({ name: 'none', routeGroups: [] }), loadIdentity: async () => createIdentityExtension() } };

const folder = mkdtempSync(join(tmpdir(), 'nbx-sso-'));
let postgres: TestPostgres;
let idp: TestIdp;

beforeAll(async () => {
  postgres = await startPostgres();
  idp = await startTestIdp({ redirectUris: [CALLBACK] });
});

afterAll(async () => {
  await idp.stop();
  await postgres.stop();
  rmSync(folder, { recursive: true, force: true });
  rmSync(webRoot, { recursive: true, force: true });
  clearRegisteredExtension();
});

let files = 0;
function mappingFile(auth: Record<string, unknown>): string {
  const path = join(folder, `${(files += 1)}.yaml`);
  writeFileSync(path, stringify({ sources: [], auth, server: { public_url: ORIGIN } }));
  return path;
}

const ssoOf = (issuer: string) => ({ mode: 'sso', sso: { issuer, client_id: CLIENT_ID, client_secret_env: 'OIDC_CLIENT_SECRET' } });

async function running(auth: Record<string, unknown> = ssoOf(idp.issuer)) {
  const file = mappingFile(auth);
  const database = await postgres.newDatabase();
  const migration = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: file }, SHIPPED, SIGN_IN_BUILD);
  expect([migration.code, migration.stderr]).toEqual([0, '']);
  let logged = '';
  const logger = pino({ level: 'trace' }, { write: (line: string) => (logged += line) });
  const { result, stderr } = await startApi({ DATABASE_URL: database.appUrl, NEBURYX_CONFIG: file, ...SECRET_ENV }, undefined, { ...SIGN_IN_BUILD, logger });
  if (result.exitCode !== 0) throw new Error(stderr);
  const events = () => rows(database.ownerUrl, `SELECT actor_id, actor_role, action, result, source_id, trace_id FROM audit_events WHERE action = 'auth.signin'`);
  return { app: result.app, database, events, logged: () => logged, close: () => stopApi(result) };
}

/** The pre-session cookie and proof the app's own page is given before it starts a sign-in. */
async function before(app: FastifyInstance) {
  const facts = await app.inject({ url: '/v1/auth/sign-in', headers: { host: HOST, 'x-neburyx-proof-request': '1' } });
  return { host: HOST, origin: ORIGIN, cookie: String(facts.headers['set-cookie']).split(';', 1)[0] ?? '', 'x-neburyx-proof': String(facts.headers['x-neburyx-proof']) };
}

const login = (app: FastifyInstance, headers: Record<string, string>) => app.inject({ method: 'POST', url: '/v1/auth/oidc/login', headers, payload: {} });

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
    await vi.waitFor(async () => expect(await api.events()).toEqual([{ actor_id: '00000000-0000-4000-8000-000000000001', actor_role: 'system', action: 'auth.signin', result: 'failed', source_id: null, trace_id: answer.headers['x-trace-id'] }]));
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

    expect((await login(api.app, headers)).json()).toMatchObject({ outcome: 'redirect' });
    expect(api.logged()).not.toContain(CLIENT_SECRET);
    await api.close();
    await back.stop();
  });

  it('is unknown with accounts kept in the application', async () => {
    const api = await running({ mode: 'user_based' });

    const answer = await login(api.app, await before(api.app));

    expect(answer.statusCode).toBe(404);
    await api.close();
  });
});
