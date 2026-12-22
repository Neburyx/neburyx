import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ANONYMOUS_ACTOR_ID, errorResponseSchema, ExtensionRefusal, sourceLinkSegmentOf, type ExtensionRouteStream, type ProfileExtension, type SignInRoute } from '@neburyx/contracts';
import { createEvidenceExtension } from '@neburyx/ee-evidence';
import { createPreSessionValues, createRequestChecks, createRequestGuard, createSessionResolver, proofOf } from '@neburyx/ee-auth/testing';
import type { FastifyInstance, InjectOptions } from 'fastify';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { buildApp, registeredRoutesOf } from '../app.js';
import { createExportFileStore } from '../exports/store.js';
import { createLogger } from '../logger.js';
import { deriveReferenceKeys } from '../reference/keys.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, AuditSink, Principal } from '../seams/seams.js';
import { memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { makeWebRoot } from '../testing/web-root.js';
import { createStreamWriter } from '../profile/stream.js';
import { parseServerSettings } from './server-settings.js';

const webRoot = makeWebRoot();
const exportDirectory = mkdtempSync(join(tmpdir(), 'nbx-checks-'));
afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
  rmSync(exportDirectory, { recursive: true, force: true });
});

const ORIGIN = 'https://nbx.example';
const TOKEN = 'A'.repeat(43);
const ROLELESS_TOKEN = `${'B'.repeat(42)}A`;
const DEAD_TOKEN = `${'C'.repeat(42)}A`;
const ALICE: Principal = { id: '0192f000-0000-7000-8000-000000000001', displayName: 'Alice', role: 'investigator' };
const ROLELESS: Principal = { id: '0192f000-0000-7000-8000-000000000002', displayName: 'Bea', role: null };
const PEOPLE: Readonly<Record<string, Principal>> = { [TOKEN]: ALICE, [ROLELESS_TOKEN]: ROLELESS };

const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId', link: 'https://records.example.test/w/{widgetId}' }], relationships: [] })), 'neburyx.yaml');

const [source] = mapping.sources;
if (source === undefined) throw new Error('the mapping has no source');
const keys = deriveReferenceKeys(Buffer.alloc(32, 7));

async function started(options: { readonly publicUrl?: string; readonly audit?: AuditSink; readonly extension?: ProfileExtension; readonly refuseFirst?: SignInRoute['refuseFirst'] } = {}) {
  const publicUrl = options.publicUrl ?? ORIGIN;
  const parsed = parseServerSettings({ public_url: publicUrl, trusted_proxies: ['127.0.0.1'] });
  if (!parsed.ok) throw new Error('the test settings are invalid');
  const https = publicUrl.startsWith('https:');
  const preSession = createPreSessionValues();
  const checks = createRequestChecks({ origin: publicUrl, preSession });
  const renew = vi.fn(async () => undefined);
  const lookup = vi.fn(async (token: string) => PEOPLE[token]);
  const guard = createRequestGuard({ checks, preSession, https, store: { renew }, onRenewalFailure: () => undefined });
  const handled = vi.fn();
  const addresses: (string | undefined)[] = [];
  const identity: ProfileExtension = {
    name: 'identity',
    routeGroups: [],
    requestGuard: () => guard,
    signInRoutes: [
      { method: 'POST', url: '/v1/auth/test/start', permission: 'public', requestSchema: z.strictObject({}), handler: async (request) => (handled(request.clientAddress), {}), ...(options.refuseFirst === undefined ? {} : { refuseFirst: options.refuseFirst }) },
      { method: 'GET', url: '/v1/auth/test/callback', permission: 'public', handler: async (request) => (handled(request.clientAddress), {}) },
      // the one path of a sign-in route that is a person's, so the sweeps of their routes reach it
      { method: 'POST', url: '/v1/me/password', permission: 'principal', requestSchema: z.strictObject({}), handler: async () => ({}) },
    ],
  };
  const sessions = createSessionResolver({ checks, store: { lookup, personNow: () => Promise.resolve(undefined) } });
  const principals = { resolve: (request: Parameters<typeof sessions.resolve>[0]) => (addresses.push(request.clientAddress), sessions.resolve(request)) };
  const events: AuditEvent[] = [];
  const audit = options.audit ?? { record: async (event: AuditEvent) => void events.push(event) };
  const used: string[] = [];
  const store = new Proxy(memoryAppStore(), {
    get: (target, name, receiver) => {
      const value: unknown = Reflect.get(target, name, receiver);
      return typeof value !== 'function' ? value : (...given: unknown[]) => (used.push(String(name)), Reflect.apply(value, target, given) as unknown);
    },
  }) as MemoryAppStore;
  const answer = () => Promise.resolve(entityRows(plainNode(['Widget'], { widgetId: 'W-1' })));
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), answer));
  const seams = { ...communitySeams(), principals, audit, readAudit: audit };
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping, { executor, referenceKeys: keys, seams }).gate, referenceKeys: keys, exportFiles: createExportFileStore(exportDirectory), seams, identity, server: parsed.settings, ...(options.extension === undefined ? {} : { extension: options.extension, previewOn: true }) });
  return { app, renew, lookup, handled, addresses, events, used, gateCalls: () => executor.calls.length, preSession };
}

const HOST = 'nbx.example';
const secure = { host: HOST, 'x-forwarded-proto': 'https' };
const session = (token = TOKEN) => ({ ...secure, cookie: `__Host-nbx_session=${token}` });
const proved = (token = TOKEN) => ({ ...session(token), origin: ORIGIN, 'x-neburyx-proof': proofOf('session', token) });
const codeOf = (response: { readonly json: () => unknown }) => errorResponseSchema.parse(response.json()).error.code;
const send = (app: FastifyInstance, options: InjectOptions) => app.inject(options);
const PREFERENCES = { method: 'PUT', url: '/v1/me/preferences', payload: { preferences: { tour: 'skipped' } } } as const;

describe('a request over a connection that may not sign in', () => {
  it.each([
    ['no forwarded protocol', { host: HOST }, undefined],
    ['a forwarded list', { host: HOST, 'x-forwarded-proto': 'https, http' }, undefined],
    ['an untrusted peer that claims https', secure, '203.0.113.9'],
  ])('is refused on a route of a person and on a sign-in route, with %s, and looks nothing up', async (_, headers, remoteAddress) => {
    const { app, lookup, handled, events, used } = await started();
    const from = remoteAddress === undefined ? {} : { remoteAddress };

    for (const options of [{ url: '/v1/me' }, { url: '/v1/auth/sign-in' }, { url: '/v1/auth/test/callback' }, PREFERENCES]) {
      const response = await send(app, { ...options, ...from, headers: { ...headers, cookie: `__Host-nbx_session=${TOKEN}`, 'x-neburyx-proof-request': '1' } });
      expect([response.statusCode, codeOf(response)], options.url).toEqual([403, 'ACCESS_DENIED']);
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.headers['strict-transport-security']).toBeUndefined();
    }
    expect([lookup.mock.calls.length, handled.mock.calls.length, used.length, events.length]).toEqual([0, 0, 0, 4]);
    expect(events[0]).toEqual({ actorId: expect.any(String), actorRole: null, action: 'access.denied', result: 'denied', traceId: expect.any(String) });
    for (const url of ['/', '/healthz']) expect((await app.inject({ url, headers })).statusCode, url).toBe(200);
    await app.close();
  });

  it('is judged by the Host alone over loopback http', async () => {
    const { app } = await started({ publicUrl: 'http://localhost:8080' });

    expect((await app.inject({ url: '/v1/me', headers: { host: 'localhost:8080', cookie: `nbx_session=${TOKEN}` } })).statusCode).toBe(200);
    expect((await app.inject({ url: '/v1/me', headers: { host: 'other.example', cookie: `nbx_session=${TOKEN}` } })).statusCode).toBe(403);
    await app.close();
  });
});

describe('the order of the refusals', () => {
  it('lets a sign-in route turn a caller away before the proof is asked for and the body is read', async () => {
    const asked: (string | undefined)[] = [];
    const { app, events, handled } = await started({ refuseFirst: async (request) => (asked.push(request.clientAddress), Promise.reject(new ExtensionRefusal({ code: 'ACCESS_DENIED' }))) });

    const response = await send(app, { method: 'POST', url: '/v1/auth/test/start', headers: { ...secure, 'content-type': 'application/json' }, payload: '{' });

    expect([response.statusCode, codeOf(response), asked, events, handled.mock.calls]).toEqual([403, 'ACCESS_DENIED', ['127.0.0.1'], [], []]);
    await app.close();
  });

  it.each([
    ['a session and no proof', session(), 403],
    ['a proof and another origin', { ...proved(), origin: 'https://sibling.nbx.example' }, 403],
    ['a proof and a cross-site fetch', { ...proved(), 'sec-fetch-site': 'cross-site' }, 403],
    ['the proof of another session', { ...proved(), 'x-neburyx-proof': proofOf('session', ROLELESS_TOKEN) }, 403],
    ['a dead cookie with a bad proof', { ...session(DEAD_TOKEN), origin: ORIGIN, 'x-neburyx-proof': 'wrong' }, 403],
    ['no session at all', secure, 401],
    ['a dead session with its proof', proved(DEAD_TOKEN), 401],
    ['a person with no role', proved(ROLELESS_TOKEN), 403],
  ])('answers %s before the body is read, and changes nothing', async (_, headers, status) => {
    const { app, used, renew } = await started();

    const response = await send(app, { method: 'PUT', url: '/v1/me/preferences', headers: { ...headers, 'content-type': 'application/json' }, payload: '{' });

    expect(response.statusCode).toBe(status);
    expect([used, renew.mock.calls.length]).toEqual([[], 0]);
    await app.close();
  });

  it('is refused all the same when the event cannot be written', async () => {
    const { app } = await started({ audit: { record: () => Promise.reject(new Error('down')) } });

    expect((await send(app, { ...PREFERENCES, headers: session() })).statusCode).toBe(403);
    await app.close();
  });

  it('lets through a change with the origin and the proof, and renews', async () => {
    const { app, renew } = await started();

    expect((await send(app, { ...PREFERENCES, headers: proved() })).statusCode).toBe(200);
    expect(renew.mock.calls).toEqual([[TOKEN]]);
    await app.close();
  });
});

describe('every route of a person', () => {
  it.each([['with no extension', undefined], ['with the evidence extension', createEvidenceExtension]])('refuses %s a changing request with a session and no proof before its handler, and a safe one another origin started', async (_, extension) => {
    const { app, used, gateCalls, renew, events } = await started(extension === undefined ? {} : { extension: extension() });
    const routes = registeredRoutesOf(app).filter((route) => route.permission === 'principal');
    expect(routes.length).toBeGreaterThan(20);
    expect(routes.map((route) => route.url)).toContain('/v1/me/password');

    for (const { method, url } of routes) {
      if (method !== 'GET' && method !== 'HEAD' && method !== 'POST' && method !== 'PUT' && method !== 'DELETE') throw new Error(`the sweep cannot call ${method} ${url}`);
      if (url === '/v1/source-links/:ref') continue;
      const safe = method === 'GET' || method === 'HEAD';
      const response = await app.inject({ method, url: url.replace(/:[A-Za-z]+/g, 'x'), headers: { ...session(), ...(safe ? { origin: 'https://evil.example' } : { 'content-type': 'application/json' }) }, ...(safe ? {} : { payload: '{' }) });
      expect(response.statusCode, `${method} ${url}`).toBe(403);
    }
    const swept = routes.filter((route) => route.url !== '/v1/source-links/:ref');
    expect([used, gateCalls(), renew.mock.calls.length, events.length]).toEqual([[], 0, 0, swept.length]);
    expect(events.every((event) => event.action === 'access.denied' && event.actorId === ANONYMOUS_ACTOR_ID)).toBe(true);
    await app.close();
  });

  it('asks a GET that can change stored data for the proof, and only then runs it', async () => {
    const { app, used } = await started();
    const url = '/v1/exports/0192f000-0000-7000-8000-000000000009/download';

    expect((await app.inject({ url, headers: session() })).statusCode).toBe(403);
    expect(used).toEqual([]);
    expect((await app.inject({ url, headers: { ...session(), 'x-neburyx-proof': proofOf('session', TOKEN) } })).statusCode).toBe(404);
    expect(used).not.toEqual([]);
    expect(registeredRoutesOf(app).map((route) => route.url)).toContain('/v1/exports/:id/download');
    await app.close();
  });
});

describe('the person of a session', () => {
  it('is who the gate reads for and the audit names, and nothing before the checks resolves anyone', async () => {
    const { app, events, gateCalls, addresses } = await started();

    expect((await app.inject({ url: '/v1/entities/demo/widget/W-1', headers: { ...session(), 'x-forwarded-proto': 'http' } })).statusCode).toBe(403);
    expect((await app.inject({ url: '/v1/auth/sign-in', headers: session() })).statusCode).toBe(200);
    expect(addresses).toEqual([]);

    expect((await app.inject({ url: '/v1/entities/demo/widget/W-1', headers: session() })).statusCode).toBe(200);
    expect(addresses).toHaveLength(1);
    expect(gateCalls()).toBeGreaterThan(0);
    await vi.waitFor(() => expect(events.filter((event) => event.action !== 'access.denied').map((event) => event.actorId)).toContain(ALICE.id));
    await app.close();
  });
});

describe('the link that opens in a tab', () => {
  const url = `/v1/source-links/${encodeURIComponent(sourceLinkSegmentOf({ form: 'entity', ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } }))}`;

  it('asks for no proof, and refuses a navigation another origin started with its one 404, reading nothing', async () => {
    const { app, gateCalls, renew } = await started();

    for (const headers of [{ ...session(), origin: 'https://evil.example' }, { ...session(), 'sec-fetch-site': 'same-site' }]) {
      const refused = await app.inject({ url, headers });
      expect(refused.statusCode).toBe(404);
      expect(refused.headers).toMatchObject({ 'x-frame-options': 'DENY', 'cache-control': 'no-store' });
      expect(refused.headers['content-security-policy']).toMatch(/^default-src 'none'; .*frame-ancestors 'none'$/);
    }
    expect((await app.inject({ url, headers: { ...session(DEAD_TOKEN), origin: 'https://evil.example' } })).statusCode).toBe(401);
    expect([gateCalls(), renew.mock.calls.length]).toEqual([0, 0]);
    const sent = await app.inject({ url, headers: session() });
    expect([sent.statusCode, sent.headers['x-frame-options'], sent.headers['cache-control']]).toEqual([302, 'DENY', 'no-store']);
    expect((await app.inject({ url, headers: secure })).statusCode).toBe(401);
    expect((await app.inject({ url, headers: { ...session(), 'x-forwarded-proto': 'http' } })).statusCode).toBe(403);
    await app.close();
  });
});

describe('renewing a session', () => {
  it.each([
    ['the public origin', { origin: ORIGIN }, 1],
    ['a same-origin fetch', { 'sec-fetch-site': 'same-origin' }, 1],
    ['the proof', { 'x-neburyx-proof': proofOf('session', TOKEN) }, 1],
    ['none of them', {}, 0],
    ['a navigation typed by hand', { 'sec-fetch-site': 'none' }, 0],
  ])('happens for a read that shows %s only when the application is at work', async (_, headers, times) => {
    const { app, renew } = await started();

    expect((await app.inject({ url: '/v1/me', headers: { ...session(), ...headers } })).statusCode).toBe(200);
    expect(renew).toHaveBeenCalledTimes(times);
    await app.close();
  });
});

describe('the proofs a browser is given', () => {
  it('includes the session proof on the facts about oneself, and no leave for another origin to read it', async () => {
    const { app } = await started();

    const response = await app.inject({ url: '/v1/me', headers: session() });

    expect(response.headers['x-neburyx-proof']).toBe(proofOf('session', TOKEN));
    expect(Object.keys(response.headers).filter((name) => name.startsWith('access-control'))).toEqual([]);
    await app.close();
  });

  it('includes a pre-session cookie and proof only when the application asks for one, and keeps a valid cookie', async () => {
    const { app } = await started();
    const asked = { ...secure, 'x-neburyx-proof-request': '1' };

    const first = await app.inject({ url: '/v1/auth/sign-in', headers: asked });
    const cookie = String(first.headers['set-cookie']);
    expect(cookie).toMatch(/^__Host-nbx_pre=[^;]+; Path=\/; HttpOnly; Secure; SameSite=Strict$/);
    const held = cookie.split(';')[0] ?? '';
    const again = await app.inject({ url: '/v1/auth/sign-in', headers: { ...asked, cookie: held } });
    expect([again.headers['set-cookie'], again.headers['x-neburyx-proof']]).toEqual([undefined, first.headers['x-neburyx-proof']]);

    for (const headers of [secure, { ...asked, origin: 'https://evil.example' }, { ...asked, 'sec-fetch-site': 'cross-site' }, { ...asked, 'sec-fetch-site': 'none' }]) {
      const plain = await app.inject({ url: '/v1/auth/sign-in', headers });
      expect([plain.statusCode, plain.headers['set-cookie'], plain.headers['x-neburyx-proof']]).toEqual([200, undefined, undefined]);
    }
    await app.close();
  });

  it('are what a request before a session needs, and a callback needs none', async () => {
    const { app, handled, preSession } = await started();
    const value = preSession.issue();
    const good = { ...secure, origin: ORIGIN, cookie: `__Host-nbx_pre=${value}`, 'x-neburyx-proof': proofOf('preSession', value) };
    const post = (headers: Record<string, string>) => app.inject({ method: 'POST', url: '/v1/auth/test/start', headers, payload: {} });
    const other = createPreSessionValues().issue();

    for (const headers of [secure, { ...good, origin: 'https://evil.example' }, { ...good, 'x-neburyx-proof': proofOf('preSession', preSession.issue()) }, { ...good, cookie: `__Host-nbx_pre=${other}`, 'x-neburyx-proof': proofOf('preSession', other) }]) {
      expect((await post(headers)).statusCode).toBe(403);
    }
    expect(handled).not.toHaveBeenCalled();
    expect((await post(good)).statusCode).toBe(204);
    expect((await app.inject({ url: '/v1/auth/test/callback', headers: { ...secure, 'sec-fetch-site': 'cross-site' } })).statusCode).toBe(204);
    await app.close();
  });
});

describe('the address of the person', () => {
  it.each([
    ['the connection, with no header', {}, '127.0.0.1'],
    ['what the trusted proxy says', { 'x-forwarded-for': '198.51.100.7, 203.0.113.4' }, '203.0.113.4'],
    ['unknown when the proxy sends no address', { 'x-forwarded-for': 'unknown' }, undefined],
  ])('reaches the resolver and the sign-in routes as %s', async (_, headers, address) => {
    const { app, addresses, handled } = await started();

    await app.inject({ url: '/v1/me', headers: { ...session(), ...headers } });
    await app.inject({ url: '/v1/auth/test/callback', headers: { ...secure, ...headers } });

    expect([addresses, handled.mock.calls]).toEqual([[address], [[address]]]);
    await app.close();
  });
});

describe('the headers of an installation with sign-in', () => {
  it('are on every answer, errors, web files and unknown paths included', async () => {
    const { app } = await started();

    for (const [url, headers] of [['/', secure], ['/healthz', secure], ['/invite', secure], ['/recover', secure], ['/v1/me', session()], ['/v1/me', secure], ['/v1/nothing', secure], ['/v1/%', secure], ['/%761/me', session()]] as const) {
      const response = await app.inject({ url, headers });
      expect(response.headers, url).toMatchObject({ 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'x-frame-options': 'DENY', 'strict-transport-security': 'max-age=31536000' });
      expect(String(response.headers['content-security-policy']), url).toContain("frame-ancestors 'none'");
      if (url.startsWith('/v1') || url.startsWith('/%761')) expect(response.headers['cache-control'], url).toBe('no-store');
    }
    await app.close();
  });

  it('take the place of a weaker value a route set, and add to its content policy', async () => {
    const { app } = await started();
    app.get('/v1/test/weak', { config: { permission: 'public' } }, async (_request, reply) => {
      reply.header('x-frame-options', 'SAMEORIGIN').header('cache-control', 'max-age=60').header('content-security-policy', "default-src 'self'");
      return { ok: true };
    });

    const { headers } = await app.inject({ url: '/v1/test/weak', headers: secure });

    expect([headers['x-frame-options'], headers['cache-control']]).toEqual(['DENY', 'no-store']);
    expect(String(headers['content-security-policy'])).toContain("default-src 'self'");
    expect(String(headers['content-security-policy'])).toContain("frame-ancestors 'none'");
    await app.close();
  });

  it('are on a streamed answer, which is written past the framework', async () => {
    const { app } = await started();
    app.get('/v1/test/stream', { config: { permission: 'public' } }, async (request, reply) => {
      createStreamWriter(request, reply, { events: {} } as unknown as ExtensionRouteStream, () => undefined).finish({});
      return reply;
    });

    const { headers } = await app.inject({ url: '/v1/test/stream', headers: secure });

    expect(headers).toMatchObject({ 'x-content-type-options': 'nosniff', 'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'", 'strict-transport-security': 'max-age=31536000', 'cache-control': 'no-store' });
    await app.close();
  });

  it('send no transport security over loopback http', async () => {
    const { app } = await started({ publicUrl: 'http://localhost:8080' });

    expect((await app.inject({ url: '/healthz', headers: { host: 'localhost:8080' } })).headers['strict-transport-security']).toBeUndefined();
    await app.close();
  });
});
