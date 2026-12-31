import { rmSync } from 'node:fs';
import { adminUserGrantsResponseSchema, type PersonGrantsRead, type PersonGrantsSave, type PersonGrantsSaveOutcome } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterEach, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { hiddenMapping } from '../testing/hidden-types-fixtures.js';
import { PROVED, sessionGuard } from '../testing/session-guard.js';
import { makeWebRoot } from '../testing/web-root.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const ADMIN: Principal = { ...LOCAL_IDENTITY.principal, id: '0192f000-0000-7000-8000-000000000900', role: 'administrator', grantsVersion: 1, grants: [] };
const URL = `/v1/admin/users/${PERSON}/grants`;

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

interface World {
  person: Principal | undefined;
  again: Principal | undefined;
  stored: PersonGrantsRead | undefined;
  outcome: PersonGrantsSaveOutcome;
  kind: 'ordinary' | 'emergency' | undefined;
  auditDown: boolean;
}

const world = (over: Partial<World> = {}): World => ({ person: ADMIN, again: undefined, stored: { role: 'investigator', disabled: false, version: 3, grants: [{ sourceId: 'demo', viewSensitive: true }] }, outcome: { outcome: 'saved', version: 4 }, kind: 'ordinary', auditDown: false, ...over });

async function started(state: World) {
  const webRoot = makeWebRoot();
  const events: unknown[] = [];
  const reads: string[] = [];
  const saves: PersonGrantsSave[] = [];
  const guard = sessionGuard();
  const seams = communitySeams();
  const app = await buildApp({
    server: guard.server,
    identity: {
      ...guard.identity,
      directoryAccountKind: async () => state.kind,
      personGrants: {
        read: async (id) => { reads.push(id); return state.stored; },
        save: async (request) => { saves.push(request); await request.confirm(); return state.outcome; },
      },
    },
    store: memoryStoreWith({ sources: [{ id: 'demo', alias: 'fincrime', state: 'unknown', stateReason: null, synthetic: true, lastTestAt: null }] }),
    mapping: hiddenMapping(undefined, { mode: 'user_based' }),
    webRoot,
    logger: createLogger({ write: () => undefined }),
    seams: {
      ...seams,
      policy: createRolePolicy(),
      principals: { resolve: async () => state.person, current: async () => state.person, again: async () => state.again ?? state.person },
      audit: { record: async (event) => { events.push(event); } },
      readAudit: { record: async (event) => { if (state.auditDown) throw new Error('store is down'); events.push(event); } },
    },
  });
  closers.push(async () => { await app.close(); rmSync(webRoot, { recursive: true, force: true }); });
  const headers = { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' };
  const get = () => app.inject({ method: 'GET', url: URL, headers });
  const put = (payload: object = { expectedVersion: 3, changes: [{ sourceId: 'demo', held: false, sensitive: false }] }) => app.inject({ method: 'PUT', url: URL, headers, payload });
  return { get, put, events, reads, saves };
}

describe('the grants of one person, as the application answers them', () => {
  it('answers every configured source to an Administrator who holds none, with one event that names the person alone', async () => {
    const { get, events } = await started(world());
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(adminUserGrantsResponseSchema.parse(answer.json())).toMatchObject({ userId: PERSON, version: 3, keptElsewhere: false, sources: [{ sourceId: 'demo', name: 'fincrime', held: true, sensitive: true }] });
    expect(events).toEqual([{ actorId: ADMIN.id, actorRole: 'administrator', action: 'user.grants.read', result: 'success', resourceType: 'user', resourceRef: PERSON, traceId: expect.any(String) }]);
  });

  it('releases no grant when the event cannot be written', async () => {
    const { get } = await started(world({ auditDown: true }));
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(503);
    expect(answer.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(answer.body).not.toMatch(/sources|fincrime|version/);
  });

  it.each([
    ['Investigator', { person: { ...ADMIN, role: 'investigator' as const } }, 403],
    ['Viewer', { person: { ...ADMIN, role: 'viewer' as const } }, 403],
    ['no session', { person: undefined }, 401],
  ])('refuses %s before anything is read or changed', async (_name, over, status) => {
    const { get, put, reads, saves } = await started(world(over));
    for (const answer of [await get(), await put()]) expect(answer.statusCode, answer.body).toBe(status);
    expect([reads, saves]).toEqual([[], []]);
  });

  it.each([
    ['an account the directory does not list', { kind: undefined }, 404],
    ['the emergency account', { kind: 'emergency' as const }, 409],
  ])('refuses %s before the body is looked at', async (_name, over, status) => {
    const { get, put, reads, saves } = await started(world(over));
    for (const answer of [await get(), await put({ nonsense: true })]) expect(answer.statusCode, answer.body).toBe(status);
    expect([reads, saves]).toEqual([[], []]);
  });

  it('hands the store the changes, the version and the configured sources, and answers the new version', async () => {
    const { put, saves } = await started(world());
    const answer = await put();
    expect([answer.statusCode, answer.json()]).toEqual([200, { version: 4 }]);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(saves).toEqual([expect.objectContaining({ personId: PERSON, actorId: ADMIN.id, expectedVersion: 3, configured: ['demo'] })]);
  });

  it.each([
    ['grants-changed', 409, 'CONFLICT'],
    ['source-not-configured', 409, 'CONFLICT'],
    ['person-disabled', 409, 'CONFLICT'],
    ['sensitive-not-allowed', 409, 'CONFLICT'],
    ['unknown-person', 404, 'NOT_FOUND'],
    ['not-allowed', 403, 'ACCESS_DENIED'],
    ['not-recorded', 503, 'AUDIT_UNAVAILABLE'],
  ] as const)('answers a save the store refuses as %s', async (refusal, status, code) => {
    const { put } = await started(world({ outcome: { outcome: 'refused', refusal } }));
    const answer = await put();
    expect([answer.statusCode, answer.json()]).toMatchObject([status, { error: { code, ...(code === 'CONFLICT' ? { details: { reason: refusal } } : {}) } }]);
  });
});
