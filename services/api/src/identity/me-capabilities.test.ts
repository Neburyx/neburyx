import { rmSync } from 'node:fs';
import { CAPABILITIES, meResponseSchema, type ResolvedPrincipal } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { PolicyProvider } from '../seams/seams.js';
import { memoryStoreWith } from '../testing/app-store.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const ID = '0192f000-0000-7000-8000-000000000001';
const person = (role: ResolvedPrincipal['role']): ResolvedPrincipal => ({ id: ID, displayName: 'A person', role, grantsVersion: 0, grants: [{ sourceId: 'alpha', viewSensitive: false }] });

async function meOf(principal: ResolvedPrincipal | undefined, sources: Parameters<typeof memoryStoreWith>[0]['sources'] = [], policy: PolicyProvider = createRolePolicy()) {
  const community = communitySeams();
  const seams = principal === undefined ? community : { ...community, policy, principals: { resolve: async () => principal } };
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryStoreWith({ sources }), mapping: parseMapping(fileOf(baseSource({ id: 'alpha' })), 'neburyx.yaml'), seams });
  const response = await app.inject({ url: '/v1/me' });
  await app.close();
  return response;
}

describe('GET /v1/me capabilities', () => {
  it.each([
    ['administrator', [...CAPABILITIES]],
    ['investigator', ['explore', 'save', 'export', 'ai']],
    ['viewer', ['explore']],
    [null, []],
  ] as const)('lists what a role of %s may do', async (role, capabilities) => {
    const response = await meOf(person(role));
    expect(response.statusCode).toBe(200);
    const body = meResponseSchema.parse(response.json());
    expect(body.capabilities).toEqual(capabilities);
    expect(body.edition).toBe('community');
  });

  const ALPHA = { id: 'alpha', alias: 'alpha', state: 'unknown', stateReason: null, synthetic: true, lastTestAt: null } as const;

  const holding = (role: ResolvedPrincipal['role'], viewSensitive: boolean): ResolvedPrincipal => ({ ...person(role), grants: [{ sourceId: 'alpha', viewSensitive }] });
  const sourcesOf = async (principal: ResolvedPrincipal, policy?: PolicyProvider) => meResponseSchema.parse((await meOf(principal, [ALPHA], policy)).json()).sources;
  const answer = (viewSensitive: boolean, canReveal: boolean) => [{ sourceId: 'alpha', viewSensitive, maskedByPolicy: true, canReveal, synthetic: true, access: expect.any(String), allowanceTag: expect.any(String), sourceTag: expect.any(String), reusable: true }];

  it.each([
    ['an Administrator with a grant on it', 'administrator', false],
    ['an Investigator with the sensitive-properties grant', 'investigator', true],
  ] as const)('says for %s that the source is masked, and whether masking may be turned off only where the policy offers that', async (_name, role, flag) => {
    expect(await sourcesOf(holding(role, flag))).toEqual(answer(true, false));
    expect(await sourcesOf(holding(role, flag), createRolePolicy({ reveal: true }))).toEqual(answer(true, true));
  });

  it.each([
    ['an Investigator without the grant', holding('investigator', false)],
    ['a Viewer whose grant carries the flag', holding('viewer', true)],
  ])('says for %s that it is masked and cannot be unmasked', async (_name, principal) => {
    expect(await sourcesOf(principal, createRolePolicy({ reveal: true }))).toEqual(answer(false, false));
  });

  const undecidable = (): PolicyProvider => ({ ...createRolePolicy(), decideSource: () => Promise.resolve({ allowed: false, reason: 'policy-unavailable' }) });

  it('lists a source the person holds a grant for where its decision cannot be made, with no text, nothing offered on it and not to be kept', async () => {
    expect(await sourcesOf(holding('investigator', true), undecidable())).toEqual([{ sourceId: 'alpha', viewSensitive: false, maskedByPolicy: true, canReveal: false, synthetic: true, reusable: false }]);
  });

  it('lists a source whose decision throws as one that cannot be decided, and the other sources as usual', async () => {
    const policy = createRolePolicy();
    const throwing: PolicyProvider = { ...policy, decideSource: (request) => (request.sourceId === 'alpha' ? Promise.reject(new Error('down')) : policy.decideSource?.(request) ?? Promise.reject(new Error('no decision'))) };
    expect(await sourcesOf(holding('investigator', true), throwing)).toEqual([{ sourceId: 'alpha', viewSensitive: false, maskedByPolicy: true, canReveal: false, synthetic: true, reusable: false }]);
  });

  it('is an error where no decision can be made on a source the person holds no grant for, and names no source', async () => {
    const response = await meOf({ ...person('administrator'), grants: [] }, [ALPHA], undecidable());
    expect(response.statusCode).toBe(500);
    expect(response.body).not.toContain('alpha');
  });

  it('asks the policy about no source for a person with no role', async () => {
    const asked: string[] = [];
    const community = communitySeams().policy;
    await meOf({ id: ID, displayName: 'A person', role: null }, [ALPHA], { authorizeSource: (request) => (asked.push(request.sourceId), community.authorizeSource(request)) });
    expect(asked).toEqual([]);
  });

  it('does not name a source to a person with no grant on it', async () => {
    expect(await sourcesOf({ ...person('administrator'), grants: [] }, createRolePolicy({ reveal: true }))).toEqual([]);
  });

  it('says no policy masks a source where people do not sign in', async () => {
    const body = meResponseSchema.parse((await meOf(undefined, [ALPHA])).json());
    expect(body.sources).toEqual([{ sourceId: 'alpha', viewSensitive: true, maskedByPolicy: false, canReveal: false, synthetic: true }]);
  });

  it('shows no policy version in the principal', async () => {
    const body = (await meOf(person('viewer'))).json<{ principal: Record<string, unknown> }>();
    expect(Object.keys(body.principal).sort()).toEqual(['displayName', 'id', 'role']);
  });

  it('lists every capability with no identity mode, and changes nothing else of the answer', async () => {
    const body = meResponseSchema.parse((await meOf(undefined)).json());
    expect(body).toMatchObject({ capabilities: [...CAPABILITIES], identityMode: 'none', edition: 'community' });
  });
});
