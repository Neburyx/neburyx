import { rmSync } from 'node:fs';
import { CAPABILITIES, meResponseSchema, type ResolvedPrincipal } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryStoreWith } from '../testing/app-store.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const ID = '0192f000-0000-7000-8000-000000000001';
const person = (role: ResolvedPrincipal['role']): ResolvedPrincipal => ({ id: ID, displayName: 'A person', role, grantsVersion: 0, grants: [{ sourceId: 'alpha', viewSensitive: false }] });

async function meOf(principal: ResolvedPrincipal | undefined, sources: Parameters<typeof memoryStoreWith>[0]['sources'] = []) {
  const community = communitySeams();
  const seams = principal === undefined ? community : { ...community, policy: createRolePolicy(), principals: { resolve: async () => principal } };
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

  it.each(['administrator', 'investigator', 'viewer'] as const)('says for a %s that the policy masks each source', async (role) => {
    const body = meResponseSchema.parse((await meOf(person(role), [ALPHA])).json());
    expect(body.sources).toEqual([{ sourceId: 'alpha', viewSensitive: true, maskedByPolicy: true, synthetic: true }]);
  });

  it('says no policy masks a source where people do not sign in', async () => {
    const body = meResponseSchema.parse((await meOf(undefined, [ALPHA])).json());
    expect(body.sources).toEqual([{ sourceId: 'alpha', viewSensitive: true, maskedByPolicy: false, synthetic: true }]);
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
