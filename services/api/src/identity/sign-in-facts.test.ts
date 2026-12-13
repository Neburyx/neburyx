import type { PrincipalResolver } from '@neburyx/contracts';
import { rmSync } from 'node:fs';
import pino from 'pino';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import type { AppStore } from '../app-store.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

/** A store that fails the request if the route asks it for anything. */
function untouchable(): { readonly store: AppStore; readonly asked: string[] } {
  const asked: string[] = [];
  const store = new Proxy(memoryAppStore(), {
    get: (target, name: keyof AppStore) =>
      name === 'close'
        ? target.close
        : () => {
            asked.push(name);
            throw new Error('the store was asked');
          },
  });
  return { store, asked };
}

describe('GET /v1/auth/sign-in', () => {
  it.each([
    ['no auth block', undefined, { identityMode: 'none', organization: null }],
    ['a name with no mode', { organization: 'Example Organization' }, { identityMode: 'none', organization: null }],
    ['sso with a name', { mode: 'sso', organization: 'Example Organization' }, { identityMode: 'sso', organization: 'Example Organization' }],
    ['user_based without a name', { mode: 'user_based' }, { identityMode: 'user_based', organization: null }],
  ])('answers %s with exactly the two facts, from the mapping alone', async (_what, auth, facts) => {
    const mapping = parseMapping(`${auth === undefined ? '' : `auth: ${JSON.stringify(auth)}\n`}sources: []\n`, 'neburyx.yaml');
    const { store, asked } = untouchable();
    const run = vi.fn();
    const app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store, mapping, gate: { run } as never });
    const response = await app.inject({ method: 'GET', url: '/v1/auth/sign-in' });
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(facts);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(asked).toEqual([]);
    expect(run).not.toHaveBeenCalled();
    await app.close();
  });
});

describe('a server with a sign-in mode', () => {
  const person = { id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person One' };
  const appIn = async (identityMode: 'sso' | 'user_based', resolve: PrincipalResolver['resolve']) =>
    buildApp({ webRoot, logger: pino({ level: 'silent' }), store: { ...memoryAppStore(), deployment: async () => ({ edition: 'community', identityMode }) }, mapping: parseMapping(`auth: {"mode": "${identityMode}"}\nsources: []\n`, 'neburyx.yaml'), seams: { ...communitySeams(), principals: { resolve } } });

  it.each([
    ['sso', 'investigator'],
    ['sso', null],
    ['user_based', 'investigator'],
    ['user_based', null],
  ] as const)('answers a person of %s with role %s the stored mode, and the edition of the build', async (identityMode, role) => {
    const app = await appIn(identityMode, async () => ({ ...person, role }));
    const response = await app.inject({ url: '/v1/me' });
    expect(response.json()).toMatchObject({ identityMode, edition: 'community', principal: { ...person, role } });
    await app.close();
  });

  it.each(['sso', 'user_based'] as const)('answers the sign-in facts of %s without asking who the request is', async (identityMode) => {
    const resolve = vi.fn<PrincipalResolver['resolve']>(() => Promise.reject(new Error('the resolver was asked')));
    const app = await appIn(identityMode, resolve);
    const response = await app.inject({ url: '/v1/auth/sign-in' });
    expect([response.statusCode, response.json()]).toEqual([200, { identityMode, organization: null }]);
    expect(resolve).not.toHaveBeenCalled();
    await app.close();
  });
});
