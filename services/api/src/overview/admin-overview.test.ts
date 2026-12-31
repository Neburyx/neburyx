import { rmSync } from 'node:fs';
import type { ProfileExtension } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AppStore } from '../app-store.js';
import type { StoredAuditView } from '../db/audit-view-repository.js';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { PROVED, sessionGuard } from '../testing/session-guard.js';
import { makeWebRoot } from '../testing/web-root.js';
import { OVERVIEW_PART_TIMEOUT_MS, OVERVIEW_TIMEOUT_MS, adminOverview } from './admin-overview.js';

const ADMIN: Principal = { ...LOCAL_IDENTITY.principal, id: '0192f000-0000-7000-8000-000000000900', role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

type Directory = NonNullable<ProfileExtension['userDirectory']>;

async function started({ auditDown = false, store = {}, directory = async () => ({ mode: 'user_based', total: 14, active: 12, accounts: [] }), again }: { readonly auditDown?: boolean; readonly store?: Partial<AppStore>; readonly directory?: Directory; readonly again?: () => Principal } = {}) {
  const webRoot = makeWebRoot();
  const events: unknown[] = [];
  const guard = sessionGuard();
  const seams = communitySeams();
  const person = async () => ADMIN;
  const app = await buildApp({
    server: guard.server,
    identity: { ...guard.identity, userDirectory: directory },
    store: { ...memoryStoreWith({ sources: [] }), ...store },
    mapping: hiddenMapping(undefined, { mode: 'user_based' }),
    webRoot,
    logger: createLogger({ write: () => undefined }),
    seams: {
      ...seams,
      policy: createRolePolicy(),
      principals: { resolve: person, current: person, again: async () => again?.() ?? ADMIN },
      audit: { record: async (event) => { events.push(event); } },
      readAudit: { record: async (event) => { if (auditDown) throw new Error('store is down'); events.push(event); } },
    },
  });
  closers.push(async () => { await app.close(); rmSync(webRoot, { recursive: true, force: true }); });
  const get = () => app.inject({ method: 'GET', url: '/v1/admin/overview', headers: { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' } });
  return { get, events };
}

describe('the overview of the console', () => {
  // the test policy that hides types answers as the unrestricted edition, for a person whose grants carry no version
  const { grantsVersion: _version, ...PERSON } = ADMIN;

  it.each<[string, readonly string[], readonly string[]]>([
    ['nothing hidden', [], ['investigations']],
    ['a type hidden', ['vault'], []],
  ])('releases the counts of a listed change as the Audit log does, with %s', async (_name, entityTypes, fields) => {
    const change: StoredAuditView = { id: '0192f000-0000-7000-8000-000000000902', at: '2030-01-01T00:00:00.000Z', actorId: ADMIN.id, actorName: 'Ada Example', actorRole: 'administrator', action: 'source.rebind', result: 'success', sourceId: 'demo', resourceType: 'source', resourceRef: 'demo', investigations: [], resourceName: null, resourceIsLive: false, caseRef: null, detail: { rebind: { identityHash: 'a'.repeat(64), investigations: 3, oldIdentityHashes: ['b'.repeat(64)], oldIdentityHashCount: 1 } } };
    const answer = await adminOverview(
      { directory: undefined, store: { ...memoryStoreWith({ sources: [] }), countTrail: async () => ({ events: 0, requests: 0 }), listTrailEvents: async (query) => (query.actions === undefined ? [] : [change]) }, mapping: hiddenMapping(undefined, { mode: 'user_based' }), policy: restrictingPolicy({ [ADMIN.id]: { entityTypes } }), declaredTypesOf: DECLARED, audit: { record: async () => undefined }, logger: { warn: () => undefined }, clock: () => 0 },
      { principal: PERSON, traceId: 'trace', confirm: async () => undefined },
    );
    expect(answer.recentChanges?.[0]?.details.map((detail) => detail.field)).toEqual(fields);
  });

  it('names the newest refusal by role, action and time alone, whatever is hidden from the person', async () => {
    const newest: StoredAuditView = { id: '0192f000-0000-7000-8000-000000000901', at: '2030-01-01T00:00:00.000Z', actorId: ADMIN.id, actorName: 'Ada Example', actorRole: 'administrator', action: 'export.create', result: 'denied', sourceId: 'demo', resourceType: 'entity', resourceRef: 'vault:v1', investigations: [], resourceName: null, resourceIsLive: false, caseRef: 'CASE-1', detail: null };
    const answer = await adminOverview(
      { directory: undefined, store: { ...memoryStoreWith({ sources: [] }), countTrail: async () => ({ events: 1, requests: 1 }), listTrailEvents: async () => [newest] }, mapping: hiddenMapping(undefined, { mode: 'user_based' }), policy: restrictingPolicy({ [ADMIN.id]: { entityTypes: ['vault'] } }), declaredTypesOf: DECLARED, audit: { record: async () => undefined }, logger: { warn: () => undefined }, clock: () => 0 },
      { principal: PERSON, traceId: 'trace', confirm: async () => undefined },
    );
    expect(answer.denied).toEqual({ count: 1, last: { role: 'administrator', action: 'export.create', at: newest.at } });
  });

  it('releases no number when the event cannot be written', async () => {
    const { get } = await started({ auditDown: true });
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(503);
    expect(answer.body).not.toContain('total');
  });

  it('records that it was viewed and names no account or source', async () => {
    const { get, events } = await started();
    const answer = await get();
    expect(answer.json()).toEqual({ users: { total: 14, active: 12 }, readsToday: 0, denied: { count: 0, last: null }, recentChanges: [], emergencySignIns: { newest: null, months: [] } });
    expect(events).toEqual([{ actorId: ADMIN.id, actorRole: 'administrator', action: 'admin.overview.read', result: 'success', traceId: expect.any(String) }]);
  });

  it.each<[string, Principal]>([
    ['the role', { ...ADMIN, role: 'viewer', grantsVersion: 2 }],
    ['a grant', { ...ADMIN, grantsVersion: 2, grants: [] }],
  ])('releases nothing and records no viewing when %s is removed while the parts are read', async (_name, after) => {
    let now = ADMIN;
    const { get, events } = await started({
      again: () => now,
      directory: async () => {
        now = after;
        return { mode: 'user_based', total: 14, active: 12, accounts: [] };
      },
    });
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(409);
    expect(answer.body).not.toContain('total');
    expect(events.filter((event) => (event as { action: string }).action === 'admin.overview.read')).toEqual([]);
  });

  it.each<[string, Directory]>([
    ['fails', async () => { throw new Error('the database is away'); }],
    ['counts no activity', async () => ({ mode: 'user_based', total: 14, accounts: [] })],
  ])('gives the users as unknown, never zero, when the directory %s', async (_name, directory) => {
    const { get } = await started({ directory });
    const answer = await get();
    expect([answer.statusCode, answer.json()], answer.body).toEqual([200, { users: null, readsToday: 0, denied: { count: 0, last: null }, recentChanges: [], emergencySignIns: { newest: null, months: [] } }]);
  });

  it('gives a count that fails as unknown and still answers the rest', async () => {
    const { get } = await started({ store: { countTrail: () => Promise.reject(new Error('the database is away')) } });
    const answer = await get();
    expect([answer.statusCode, answer.json()], answer.body).toEqual([200, { users: { total: 14, active: 12 }, readsToday: null, denied: null, recentChanges: [], emergencySignIns: { newest: null, months: [] } }]);
  });

  it('gives the changes as unknown, never as none, when they cannot be read', async () => {
    const { get } = await started({ store: { listTrailEvents: () => Promise.reject(new Error('the database is away')) } });
    const answer = await get();
    expect(answer.json()).toMatchObject({ readsToday: 0, recentChanges: null, emergencySignIns: null });
  });

  it('answers within the whole time when every part hangs, so a browser still gets what it can', async () => {
    vi.useFakeTimers();
    try {
      const never = () => new Promise<never>(() => undefined);
      const pending = adminOverview(
        { directory: never, store: { ...memoryStoreWith({ sources: [] }), countTrail: never, listTrailEvents: never, listTrailMonths: never }, mapping: hiddenMapping(undefined, { mode: 'user_based' }), policy: createRolePolicy(), audit: { record: async () => undefined }, logger: { warn: () => undefined }, clock: () => 0 },
        { principal: ADMIN, traceId: 'tr-1', confirm: async () => undefined },
      );
      await vi.advanceTimersByTimeAsync(OVERVIEW_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ users: null, readsToday: null, denied: null, recentChanges: null, emergencySignIns: null });
    } finally {
      vi.useRealTimers();
    }
  });

  it('reads one part at a time, so that one view holds one connection of the store', async () => {
    let open = 0;
    let most = 0;
    const slow = async <T,>(value: T) => {
      most = Math.max(most, ++open);
      await new Promise((resolve) => setTimeout(resolve, 1));
      open -= 1;
      return value;
    };
    await adminOverview(
      {
        directory: () => slow({ mode: 'user_based' as const, total: 0, active: 0, accounts: [] }),
        store: { ...memoryStoreWith({ sources: [] }), countTrail: () => slow({ events: 0, requests: 0 }), listTrailEvents: () => slow([]), listTrailMonths: () => slow([]) },
        mapping: hiddenMapping(undefined, { mode: 'user_based' }), policy: createRolePolicy(), audit: { record: async () => undefined }, logger: { warn: () => undefined }, clock: () => 0,
      },
      { principal: ADMIN, traceId: 'tr-1', confirm: async () => undefined },
    );
    expect(most).toBe(1);
  });

  it('counts reads from UTC midnight and refusals from exactly 24 hours before now', async () => {
    const asked: { since: string; before: string; results: readonly string[] }[] = [];
    await adminOverview(
      { directory: undefined, store: { ...memoryStoreWith({ sources: [] }), countTrail: async (query) => { asked.push(query); return { events: 0, requests: 0 }; } }, mapping: hiddenMapping(undefined, { mode: 'user_based' }), policy: createRolePolicy(), audit: { record: async () => undefined }, logger: { warn: () => undefined }, clock: () => Date.parse('2026-03-02T10:15:30.500Z') },
      { principal: ADMIN, traceId: 'tr-1', confirm: async () => undefined },
    );
    expect(asked.map(({ since, before, results }) => [since, before, results])).toEqual([
      ['2026-03-01T10:15:30.500Z', '2026-03-02T10:15:30.501Z', ['denied']],
      ['2026-03-02T00:00:00.000Z', '2026-03-03T00:00:00.000Z', ['success', 'partial']],
    ]);
  });

  it('gives a part that takes too long as unknown', async () => {
    vi.useFakeTimers();
    try {
      const pending = adminOverview(
        { directory: () => new Promise(() => undefined), store: memoryStoreWith({ sources: [] }), mapping: hiddenMapping(undefined, { mode: 'user_based' }), policy: createRolePolicy(), audit: { record: async () => undefined }, logger: { warn: () => undefined }, clock: () => 0 },
        { principal: ADMIN, traceId: 'tr-1', confirm: async () => undefined },
      );
      await vi.advanceTimersByTimeAsync(OVERVIEW_PART_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ users: null, readsToday: 0, denied: { count: 0, last: null }, recentChanges: [], emergencySignIns: { newest: null, months: [] } });
    } finally {
      vi.useRealTimers();
    }
  });
});
