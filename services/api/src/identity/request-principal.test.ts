import { rmSync } from 'node:fs';
import type { PrincipalRequest, PrincipalResolver, ProfileExtension } from '@neburyx/contracts';
import pino from 'pino';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp, type AppOptions } from '../app.js';
import { AppError } from '../errors.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { APP_JS, makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const PERSON: Principal = { id: '0192f000-0000-7000-8000-0000000000aa', displayName: 'Synthetic Person', role: 'investigator' };

function app(options: Partial<AppOptions> = {}): ReturnType<typeof buildApp> {
  return buildApp({ webRoot, logger: pino({ level: 'silent' }), store: memoryAppStore(), ...options });
}

function counting(person: Principal = PERSON): { readonly resolver: PrincipalResolver; readonly seen: PrincipalRequest[] } {
  const seen: PrincipalRequest[] = [];
  return { seen, resolver: { resolve: async (request) => (seen.push(request), person) } };
}

const withResolver = (principals: PrincipalResolver): Partial<AppOptions> => ({ seams: { ...communitySeams(), principals } });

describe('the person of a request', () => {
  it('is the one local person when nothing else resolves one', async () => {
    const response = await (await app()).inject({ method: 'GET', url: '/v1/me' });
    expect(response.json()).toMatchObject({ principal: LOCAL_IDENTITY.principal, identityMode: 'none', edition: 'community' });
  });

  it('is the one the resolver names, asked once with the facts of the request', async () => {
    const { resolver, seen } = counting();
    const server = await app(withResolver(resolver));
    const response = await server.inject({ method: 'GET', url: '/v1/me', headers: { cookie: 'a=b', origin: 'https://workbench.example' }, remoteAddress: '192.0.2.7' });
    expect(response.json().principal).toEqual(PERSON);
    expect(seen).toEqual([{ method: 'GET', cookie: 'a=b', origin: 'https://workbench.example', clientAddress: '192.0.2.7' }]);
  });

  it('comes from the extension when it has a resolver', async () => {
    const { resolver } = counting();
    const extension: ProfileExtension = { name: 'test-identity', routeGroups: [], principalResolver: () => resolver };
    const response = await (await app({ extension })).inject({ method: 'GET', url: '/v1/me' });
    expect(response.json().principal).toEqual(PERSON);
  });

  it.each([
    ['an error', new Error('secret detail')],
    ['an application error', new AppError('ACCESS_DENIED')],
  ])('is not chosen by a resolver that throws %s', async (_kind, failure) => {
    const server = await app(withResolver({ resolve: () => Promise.reject(failure) }));
    const response = await server.inject({ method: 'PUT', url: '/v1/me/preferences', payload: '{', headers: { 'content-type': 'application/json' } });
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: { code: 'INTERNAL_ERROR', message: expect.any(String), retryable: false, traceId: response.headers['x-trace-id'] } });
    expect(response.body).not.toContain('secret detail');
  });

  it.each([
    ['GET', '/healthz'],
    ['GET', '/readyz'],
    ['GET', '/assets/app.js'],
    ['HEAD', '/assets/app.js'],
    ['GET', '/investigations/abc'],
    ['POST', '/investigations/abc'],
    ['GET', '/v1/nothing'],
    ['HEAD', '/v1/me'],
  ])('is not resolved for %s %s', async (method, url) => {
    const { resolver, seen } = counting();
    const server = await app(withResolver(resolver));
    const response = await server.inject({ method: method as 'GET', url });
    expect(response.statusCode).toBeLessThan(500);
    if (url === '/assets/app.js' && method === 'GET') expect(response.body).toBe(APP_JS);
    expect(seen).toEqual([]);
  });

  it.each([
    ['no permission', undefined],
    ['an unknown permission', { permission: 'anyone' }],
  ])('refuses a request of a route with %s before its handler', async (_kind, config) => {
    const server = await app();
    let ran = false;
    server.get('/v1/test/undeclared', config === undefined ? {} : { config: config as never }, async () => (ran = true));
    const response = await server.inject({ method: 'GET', url: '/v1/test/undeclared' });
    expect(response.statusCode).toBe(500);
    expect(ran).toBe(false);
  });
});
