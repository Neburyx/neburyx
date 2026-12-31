import { rmSync } from 'node:fs';
import type { ProfileExtension } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { hiddenMapping } from '../testing/hidden-types-fixtures.js';
import { PROVED, sessionGuard } from '../testing/session-guard.js';
import { makeWebRoot } from '../testing/web-root.js';
import { OVERVIEW_PART_TIMEOUT_MS, adminOverview } from './admin-overview.js';

const ADMIN: Principal = { ...LOCAL_IDENTITY.principal, id: '0192f000-0000-7000-8000-000000000900', role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };

const closers: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const close of closers.splice(0)) await close();
});

type Directory = NonNullable<ProfileExtension['userDirectory']>;

async function started({ auditDown = false, directory = async () => ({ mode: 'user_based', total: 14, active: 12, accounts: [] }), again }: { readonly auditDown?: boolean; readonly directory?: Directory; readonly again?: () => Principal } = {}) {
  const webRoot = makeWebRoot();
  const events: unknown[] = [];
  const guard = sessionGuard();
  const seams = communitySeams();
  const person = async () => ADMIN;
  const app = await buildApp({
    server: guard.server,
    identity: { ...guard.identity, userDirectory: directory },
    store: memoryStoreWith({ sources: [] }),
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
  it('releases no number when the event cannot be written', async () => {
    const { get } = await started({ auditDown: true });
    const answer = await get();
    expect(answer.statusCode, answer.body).toBe(503);
    expect(answer.body).not.toContain('total');
  });

  it('records that it was viewed and names no account or source', async () => {
    const { get, events } = await started();
    const answer = await get();
    expect(answer.json()).toEqual({ users: { total: 14, active: 12 } });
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
    expect([answer.statusCode, answer.json()], answer.body).toEqual([200, { users: null }]);
  });

  it('gives a part that takes too long as unknown', async () => {
    vi.useFakeTimers();
    try {
      const pending = adminOverview(
        { directory: () => new Promise(() => undefined), audit: { record: async () => undefined }, logger: { warn: () => undefined }, clock: () => 0 },
        { principal: ADMIN, traceId: 'tr-1', confirm: async () => undefined },
      );
      await vi.advanceTimersByTimeAsync(OVERVIEW_PART_TIMEOUT_MS);
      await expect(pending).resolves.toEqual({ users: null });
    } finally {
      vi.useRealTimers();
    }
  });
});
