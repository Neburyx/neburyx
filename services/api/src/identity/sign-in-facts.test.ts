import type { PrincipalResolver } from '@neburyx/contracts';
import { rmSync } from 'node:fs';
import pino from 'pino';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { stringify } from 'yaml';
import { buildApp } from '../app.js';
import type { AppStore } from '../app-store.js';
import { parseMapping } from '../mapping/load.js';
import { signInFactsOf } from './mode.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { baseSource } from '../testing/mapping.js';
import { makeWebRoot } from '../testing/web-root.js';
import { authBlockOf } from '../testing/sign-in-mapping.js';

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
    ['no auth block', undefined, { identityMode: 'none', organization: null, syntheticData: false }],
    ['a name with no mode', { organization: 'Example Organization' }, { identityMode: 'none', organization: null, syntheticData: false }],
    ['sso with a name', authBlockOf('sso', { organization: 'Example Organization' }), { identityMode: 'sso', organization: 'Example Organization', syntheticData: false }],
    ['user_based without a name', { mode: 'user_based' }, { identityMode: 'user_based', organization: null, syntheticData: false }],
  ])('answers %s with exactly the facts, from the mapping alone', async (_what, auth, facts) => {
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

describe('the synthetic-data fact', () => {
  const mappingOf = (mode: 'user_based' | 'sso' | undefined, ...synthetic: boolean[]) =>
    parseMapping(stringify({ ...(mode === undefined ? {} : { auth: authBlockOf(mode) }), sources: synthetic.map((value, index) => baseSource({ id: `source_${index}`, synthetic: value })) }), 'neburyx.yaml');

  it.each([
    ['every source is marked synthetic', 'user_based', [true, true], true],
    ['one source is not', 'user_based', [true, false], false],
    ['no source is', 'sso', [false], false],
    ['there is no source', 'user_based', [], false],
    ['nobody signs in', undefined, [true], false],
  ] as const)('is right where %s', (_name, mode, synthetic, expected) => {
    expect(signInFactsOf(mappingOf(mode, ...synthetic)).syntheticData).toBe(expected);
  });

  it('is told to a visitor who has not signed in', async () => {
    const app = await buildApp({ webRoot, logger: pino({ level: 'silent' }), store: memoryAppStore(), mapping: mappingOf('user_based', true, true), gate: { run: vi.fn() } as never });
    expect((await app.inject({ url: '/v1/auth/sign-in' })).json()).toEqual({ identityMode: 'user_based', organization: null, syntheticData: true });
    await app.close();
  });
});

describe('a server with a sign-in mode', () => {
  const person = { id: '0192f000-0000-7000-8000-0000000000a1', displayName: 'Person One' };
  const appIn = async (identityMode: 'sso' | 'user_based', resolve: PrincipalResolver['resolve']) =>
    buildApp({ webRoot, logger: pino({ level: 'silent' }), store: { ...memoryAppStore(), deployment: async () => ({ edition: 'community', identityMode }) }, mapping: parseMapping(`auth: ${JSON.stringify(authBlockOf(identityMode))}\nsources: []\n`, 'neburyx.yaml'), seams: { ...communitySeams(), principals: { resolve } } });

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
    expect([response.statusCode, response.json()]).toEqual([200, { identityMode, organization: null, syntheticData: false }]);
    expect(resolve).not.toHaveBeenCalled();
    await app.close();
  });
});
