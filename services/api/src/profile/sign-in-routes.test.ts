import { rmSync } from 'node:fs';
import { errorResponseSchema, ExtensionRefusal, type AuditEvent, type ExtensionRoute, type PrincipalResolver, type ProfileExtension, type SignInAnswer, type SignInRequest, type SignInRoute } from '@neburyx/contracts';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';
import { composeProfileExtensions } from './compose.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const PERSON: Principal = { id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person One', role: 'investigator' };
const URL_OF_ROUTE = '/v1/auth/probe';

const PUBLIC_POST: SignInRoute = {
  method: 'POST',
  url: URL_OF_ROUTE,
  permission: 'public',
  requestSchema: z.strictObject({ name: z.string() }),
  responseSchema: z.strictObject({ greeting: z.string() }),
  handler: async () => ({ body: { greeting: 'hello' } }),
};

const answering = (answer: SignInAnswer, route: Partial<SignInRoute> = {}): SignInRoute => ({ ...PUBLIC_POST, ...route, handler: async () => answer });

const extensionOf = (...signInRoutes: readonly SignInRoute[]): ProfileExtension => ({ name: 'probe', routeGroups: [], signInRoutes });

function resolving(person: Principal | undefined): { readonly resolver: PrincipalResolver; readonly calls: () => number } {
  let calls = 0;
  return { resolver: { resolve: async () => ((calls += 1), person) }, calls: () => calls };
}

/** `null` is a request that names nobody. */
async function started(extension: ProfileExtension, person: Principal | null = PERSON) {
  const lines: string[] = [];
  const events: AuditEvent[] = [];
  const spy = resolving(person ?? undefined);
  const app = await buildApp({
    webRoot,
    logger: createLogger({ write: (line) => void lines.push(line) }),
    store: memoryAppStore(),
    seams: { ...communitySeams(), principals: spy.resolver, audit: { record: async (event) => void events.push(event) } },
    extension,
    previewOn: true,
  });
  return { app, lines, events, resolved: spy.calls };
}

const post = { method: 'POST', url: URL_OF_ROUTE, payload: { name: 'a' } } as const;

describe('a sign-in answer that is not safe to send', () => {
  const cookie = { name: 'sid', value: 'abc', path: '/', httpOnly: true, secure: true, sameSite: 'lax' } as const;
  const unsafe: readonly (readonly [string, unknown])[] = [
    ['a body that fails its schema', { body: { greeting: 1 }, cookies: [cookie] }],
    ['a body with a member its schema does not have', { body: { greeting: 'hi', password: 'x' }, cookies: [cookie] }],
    ['a cookie value with an attribute', { cookies: [cookie, { ...cookie, value: 'a; Domain=example.test' }] }],
    ['a cookie value with a new line', { cookies: [{ ...cookie, value: 'a\r\nSet-Cookie: b=c' }] }],
    ['a cookie name with a separator', { cookies: [cookie, { ...cookie, name: 'a=b' }] }],
    ['a cookie path with an attribute', { cookies: [{ ...cookie, path: '/; Secure' }] }],
    ['a cookie path that is not a path', { cookies: [{ ...cookie, path: 'x' }] }],
    ['a negative lifetime', { cookies: [{ ...cookie, maxAgeSeconds: -1 }] }],
    ['a cookie sent everywhere and not secure', { cookies: [{ ...cookie, sameSite: 'none', secure: false }] }],
    ['a cookie with a member it does not have', { cookies: [{ ...cookie, domain: 'example.test' }] }],
    ['a redirect to another host with no scheme', { redirect: '//example.test/a', cookies: [cookie] }],
    ['a redirect a browser reads as another host', { redirect: '/\\example.test', cookies: [cookie] }],
    ['a redirect with a new line', { redirect: '/a\r\nSet-Cookie: b=c', cookies: [cookie] }],
    ['a redirect with a tab', { redirect: '/\t/example.test' }],
    ['a redirect of another scheme', { redirect: 'javascript:alert(1)' }],
    ['a redirect that is a relative path', { redirect: 'a/b' }],
    ['a redirect URL with no host', { redirect: 'https:///a' }],
    ['a redirect with a body', { redirect: '/', body: { greeting: 'hi' } }],
    ['a redirect with a status that is none', { redirect: '/', status: 200 }],
    ['a redirect status with no redirect', { status: 303, cookies: [cookie] }],
    ['an error status', { status: 401 }],
    ['a body with a 204', { status: 204, body: { greeting: 'hi' } }],
    ['a member it does not have', { headers: { 'x-a': 'b' } }],
    ['no object', 'hello'],
  ];

  it.each(unsafe)('is refused whole, with no cookie and no redirect: %s', async (_name, answer) => {
    const { app } = await started(extensionOf(answering(answer as SignInAnswer)));
    const response = await app.inject(post);
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['location']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('no-store');
    await app.close();
  });

  it('is refused when it has a body and the route declares no schema for one', async () => {
    const { responseSchema: _, ...undeclared } = PUBLIC_POST;
    const { app } = await started(extensionOf(undeclared));
    expect((await app.inject(post)).statusCode).toBe(500);
    await app.close();
  });
});

describe('a sign-in route that is declared wrongly', () => {
  const get = { method: 'GET', url: URL_OF_ROUTE, permission: 'public', handler: async () => ({}) } as const satisfies SignInRoute;
  const { requestSchema: _, ...postWithoutSchema } = PUBLIC_POST;
  const wrong: readonly (readonly [string, unknown, RegExp])[] = [
    ['no permission', { ...get, permission: undefined }, /no known permission/],
    ['an unknown permission', { ...get, permission: 'admin' }, /no known permission/],
    ['another method', { ...get, method: 'PUT' }, /other than GET or POST/],
    ['a path outside sign-in', { ...get, url: '/v1/probe' }, /not a fixed path/],
    ['the prefix alone', { ...get, url: '/v1/auth/' }, /not a fixed path/],
    ['a parameter', { ...get, url: '/v1/auth/:x' }, /not a fixed path/],
    ['a wildcard', { ...get, url: '/v1/auth/*' }, /not a fixed path/],
    ['a path that climbs out', { ...get, url: '/v1/auth/../me' }, /not a fixed path/],
    ['the password change for anyone', { ...PUBLIC_POST, url: '/v1/me/password' }, /not a fixed path/],
    ['the password change by GET', { ...get, url: '/v1/me/password', permission: 'principal' }, /not a fixed path/],
    ['another path under the person', { ...PUBLIC_POST, permission: 'principal', url: '/v1/me/password/reset' }, /not a fixed path/],
    ['a POST with no request schema', postWithoutSchema, /no request schema/],
    ['a GET with a request schema', { ...get, requestSchema: z.strictObject({}) }, /not a POST/],
    ['a body limit that is no positive whole number', { ...get, bodyLimit: 0 }, /body limit/],
  ];

  it.each(wrong)('keeps the application from starting: %s', async (_name, route, message) => {
    await expect(started(extensionOf(route as SignInRoute))).rejects.toThrow(message);
  });

  it.each([
    ['the application', extensionOf({ ...get, url: '/v1/auth/sign-in' })],
    ['itself', extensionOf(get, get)],
    ['another extension', composeProfileExtensions([extensionOf(get), { ...extensionOf(get), name: 'other' }])],
  ])('keeps the application from starting when %s has the method and path', async (_name, extension) => {
    await expect(started(extension)).rejects.toThrow(/already declared/);
  });

  it('takes the password change, the one path outside sign-in, for a person\'s POST', async () => {
    await expect(started(extensionOf({ ...PUBLIC_POST, permission: 'principal', url: '/v1/me/password' }))).resolves.toBeDefined();
  });

  it('takes the routes of every composed extension', async () => {
    const { app } = await started(composeProfileExtensions([extensionOf(get), { name: 'other', routeGroups: [], signInRoutes: [{ ...get, url: '/v1/auth/other' }] }, { name: 'none', routeGroups: [] }]));
    expect((await app.inject({ url: URL_OF_ROUTE })).statusCode).toBe(204);
    expect((await app.inject({ url: '/v1/auth/other' })).statusCode).toBe(204);
    await app.close();
  });
});

describe('the person of a sign-in route', () => {
  const seen: SignInRequest[] = [];
  const route = (more: Partial<SignInRoute>): SignInRoute => ({ ...PUBLIC_POST, ...more, handler: async (request) => (seen.push(request), {}) });
  const ROLELESS: Principal = { ...PERSON, role: null };

  it('is not looked for on a public route', async () => {
    seen.length = 0;
    const { app, resolved } = await started(extensionOf(route({})), null);
    expect((await app.inject(post)).statusCode).toBe(204);
    expect(resolved()).toBe(0);
    expect(seen[0]).not.toHaveProperty('principal');
    await app.close();
  });

  it('is resolved once and given to the handler of a principal route', async () => {
    seen.length = 0;
    const { app, resolved } = await started(extensionOf(route({ permission: 'principal' })));
    expect((await app.inject(post)).statusCode).toBe(204);
    expect(resolved()).toBe(1);
    expect(seen[0]?.principal).toEqual(PERSON);
    await app.close();
  });

  it('refuses a request with no person before the body is read, and one with no role', async () => {
    seen.length = 0;
    const nobody = await started(extensionOf(route({ permission: 'principal' })), null);
    const unread = await nobody.app.inject({ method: 'POST', url: URL_OF_ROUTE, payload: '{', headers: { 'content-type': 'application/json' } });
    expect([unread.statusCode, unread.json().error.code, unread.headers['cache-control']]).toEqual([401, 'UNAUTHENTICATED', 'no-store']);
    const roleless = await started(extensionOf(route({ permission: 'principal' })), ROLELESS);
    const refused = await roleless.app.inject(post);
    expect([refused.statusCode, refused.json().error.code, refused.headers['cache-control']]).toEqual([403, 'ACCESS_DENIED', 'no-store']);
    expect(seen).toHaveLength(0);
    await nobody.app.close();
    await roleless.app.close();
  });

  it('lets a person with no role call a route that says no role is needed', async () => {
    seen.length = 0;
    const { app } = await started(extensionOf(route({ permission: 'principal', withoutRole: true })), ROLELESS);
    expect((await app.inject(post)).statusCode).toBe(204);
    expect(seen[0]?.principal).toEqual(ROLELESS);
    await app.close();
  });
});

describe('the errors of a sign-in route', () => {
  it.each([
    ['a body with a member the schema does not have', { ...post, payload: { name: 'a', extra: 1 } }],
    ['no body', { method: 'POST', url: URL_OF_ROUTE } as const],
    ['a query that fails its schema', { ...post, url: `${URL_OF_ROUTE}?next=1&next=2` }],
    ['a body that is not JSON', { method: 'POST', url: URL_OF_ROUTE, payload: '{', headers: { 'content-type': 'application/json' } } as const],
  ])('refuses %s as an invalid request, and the handler does not run', async (_name, request) => {
    let ran = 0;
    const { app } = await started(extensionOf({ ...PUBLIC_POST, query: z.strictObject({ next: z.string().optional() }), handler: async () => ((ran += 1), {}) }));
    const response = await app.inject(request);
    expect([response.statusCode, response.json().error.code, response.headers['cache-control'], ran]).toEqual([400, 'INVALID_REQUEST', 'no-store', 0]);
    await app.close();
  });

  it('says a full queue is busy, apart from the limit on requests', async () => {
    const busy = await started(extensionOf({ ...PUBLIC_POST, handler: async () => Promise.reject(new ExtensionRefusal({ code: 'RATE_LIMITED', reason: 'busy', retryAfterMs: 1000 })) }));
    const response = await busy.app.inject(post);
    expect([response.statusCode, response.json().error.code, response.json().error.details]).toEqual([429, 'RATE_LIMITED', { reason: 'busy', retryAfterMs: 1000 }]);
    expect(errorResponseSchema.safeParse(response.json()).success).toBe(true);
    await busy.app.close();
  });

  it('gives a refusal of the handler its code, and anything else as an internal error that says nothing of it', async () => {
    const refusing = await started(extensionOf({ ...PUBLIC_POST, handler: async () => Promise.reject(new ExtensionRefusal({ code: 'ACCESS_DENIED', reason: 'ai-off', audited: true })) }));
    const refused = await refusing.app.inject(post);
    expect([refused.statusCode, refused.json().error.code, refused.headers['cache-control']]).toEqual([403, 'ACCESS_DENIED', 'no-store']);
    const failing = await started(extensionOf({ ...PUBLIC_POST, handler: async () => Promise.reject(new Error('synthetic-secret-in-an-error')) }));
    const failed = await failing.app.inject(post);
    expect([failed.statusCode, failed.json().error.code, failed.headers['cache-control']]).toEqual([500, 'INTERNAL_ERROR', 'no-store']);
    expect(failed.body).not.toContain('synthetic');
    await refusing.app.close();
    await failing.app.close();
  });
});

describe('credentials a sign-in route handles', () => {
  it('appear in no log line', async () => {
    const answer: SignInAnswer = { redirect: '/next?code=synthetic-redirect-code', cookies: [{ name: 'sid', value: 'synthetic-response-cookie', path: '/', httpOnly: true, secure: true, sameSite: 'strict' }] };
    const credentials = { headers: { authorization: 'Bearer synthetic-header', cookie: 'sid=synthetic-request-cookie' }, payload: { name: 'synthetic-password' } };
    const url = `${URL_OF_ROUTE}?code=synthetic-query`;
    const open = { query: z.strictObject({ code: z.string() }) };
    const routes: readonly SignInRoute[] = [
      answering(answer, open),
      { ...PUBLIC_POST, ...open, url: '/v1/auth/fails', handler: async () => Promise.reject(new Error('synthetic-thrown')) },
      answering({ redirect: '//synthetic-unsafe-redirect' }, { ...open, url: '/v1/auth/unsafe' }),
    ];
    const { app, lines, events } = await started(extensionOf(...routes));
    for (const route of routes) await app.inject({ method: 'POST', url: url.replace(URL_OF_ROUTE, route.url), ...credentials });
    await app.inject({ method: 'POST', url, ...credentials, payload: { name: 'synthetic-password', extra: 'synthetic-refused' } });
    expect(lines.length).toBeGreaterThanOrEqual(4);
    expect(lines.join('')).not.toContain('synthetic');
    expect(JSON.stringify(events)).not.toContain('synthetic');
    await app.close();
  });
});

describe('a sign-in route', () => {
  it('gets the method, headers, checked query and body, the address and the trace ID, and answers with a cookie and a redirect', async () => {
    const seen: SignInRequest[] = [];
    const { app } = await started(
      extensionOf({
        ...PUBLIC_POST,
        query: z.strictObject({ page: z.coerce.number() }),
        handler: async (request) => (
          seen.push(request),
          {
            redirect: 'https://identity.example.test/authorize?client_id=a&state=b',
            cookies: [
              { name: '__Host-sid', value: 'abc', path: '/', maxAgeSeconds: 60, httpOnly: true, secure: true, sameSite: 'lax' },
              { name: 'seen', value: '', path: '/v1/auth', maxAgeSeconds: 0, httpOnly: false, secure: false, sameSite: 'strict' },
            ],
          }
        ),
      }),
    );
    const response = await app.inject({ ...post, url: `${URL_OF_ROUTE}?page=2`, headers: { 'x-probe': 'yes', 'x-forwarded-for': '203.0.113.9' }, remoteAddress: '198.51.100.7' });
    expect(response.statusCode).toBe(303);
    expect(response.headers['location']).toBe('https://identity.example.test/authorize?client_id=a&state=b');
    expect(response.headers['set-cookie']).toEqual(['__Host-sid=abc; Path=/; Max-Age=60; HttpOnly; Secure; SameSite=Lax', 'seen=; Path=/v1/auth; Max-Age=0; SameSite=Strict']);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(seen[0]).toMatchObject({ method: 'POST', query: { page: 2 }, body: { name: 'a' }, clientAddress: '198.51.100.7', traceId: response.headers['x-trace-id'] });
    expect(seen[0]?.headers['x-probe']).toBe('yes');
    expect(Object.keys(seen[0] ?? {}).sort()).toEqual(['body', 'clientAddress', 'headers', 'method', 'query', 'signal', 'traceId']);
    expect(seen[0]?.signal).toBeInstanceOf(AbortSignal);
    await app.close();
  });

  it('hands a route that accepts any parameters the extra and repeated ones, so it answers a malformed link itself', async () => {
    const seen: unknown[] = [];
    const open: SignInRoute = { method: 'GET', url: URL_OF_ROUTE, permission: 'public', query: z.looseObject({}), handler: async ({ query }) => (seen.push(query), { redirect: '/sign-in' }) };
    const { app } = await started(extensionOf(open));
    const response = await app.inject({ url: `${URL_OF_ROUTE}?code=a&code=b&state=&unexpected=1&%zz` });
    expect([response.statusCode, response.headers['location']]).toEqual([303, '/sign-in']);
    expect(seen).toEqual([{ code: ['a', 'b'], state: '', unexpected: '1', '%zz': '' }]);
    await app.close();
  });

  it('answers a body through its schema, with the status it names', async () => {
    const { app } = await started(extensionOf(answering({ status: 201, body: { greeting: 'hi' } })));
    const response = await app.inject(post);
    expect([response.statusCode, response.json(), response.headers['cache-control']]).toEqual([201, { greeting: 'hi' }, 'no-store']);
    await app.close();
  });

  it('leaves an ordinary extension route without headers and with no way to set a cookie or a redirect', async () => {
    const seen: string[][] = [];
    const probe = (url: string, header: string): ExtensionRoute => ({
      method: 'GET',
      url,
      permission: 'principal',
      responseSchema: z.unknown(),
      handler: async (request) => (seen.push(Object.keys(request)), request.setResponseHeader?.(header, '/a'), 'ok'),
    });
    const { app } = await started({ name: 'probe', routeGroups: [{ routes: [probe('/v1/cookie', 'Set-Cookie'), probe('/v1/location', 'location')] }] });
    for (const url of ['/v1/cookie', '/v1/location']) {
      const response = await app.inject({ url, headers: { cookie: 'sid=a' } });
      expect(response.statusCode).toBe(500);
      expect(response.headers['set-cookie']).toBeUndefined();
      expect(response.headers['location']).toBeUndefined();
    }
    expect(seen[0]).not.toContain('headers');
    await app.close();
  });
});
