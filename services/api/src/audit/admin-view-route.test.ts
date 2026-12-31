import { rmSync } from 'node:fs';
import { adminAuditResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { idleExportDeps } from '../testing/export-deps.js';
import { DECLARED, hiddenMapping, ruleDigestForTest } from '../testing/hidden-types-fixtures.js';
import { PROVED, sessionGuard } from '../testing/session-guard.js';
import { makeWebRoot } from '../testing/web-root.js';

const actor = { ...LOCAL_IDENTITY.principal, id: '0192f000-0000-7000-8000-000000000009', role: 'administrator' as const, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const HEADERS = { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' };

interface Options {
  readonly principal?: Principal;
  /** The person as they are when read again before release. */
  readonly again?: Principal;
  readonly audit?: 'offline';
  readonly read?: 'times out';
}

async function answerTo(url: string, options: Options = {}) {
  const webRoot = makeWebRoot();
  const mapping = hiddenMapping({ uri: 'neo4j+s://graph.example.test:7687' }, { mode: 'user_based' });
  const store = memoryStoreWith({ sources: [] });
  await store.syncSources(mapping.sources);
  const events: unknown[] = [];
  let reads = 0;
  const seams = communitySeams();
  const principal = options.principal ?? actor;
  const app = await buildApp({
    ...sessionGuard(),
    store: { ...store, listTrailEvents: () => { reads += 1; return options.read === 'times out' ? Promise.reject(new Error('canceling statement due to statement timeout')) : Promise.resolve([]); } },
    mapping,
    webRoot,
    logger: createLogger({ write: () => undefined }),
    declaredTypesOf: (id) => ({ ...DECLARED(id), ruleDigestOf: ruleDigestForTest, confirmRules: () => Promise.resolve() }),
    seams: {
      ...seams,
      principals: { resolve: async () => principal, current: async () => principal, again: async () => options.again ?? principal },
      policy: createRolePolicy(),
      audit: { record: async (event) => { events.push(event); } },
      readAudit: { record: async (event) => {
        if (options.audit === 'offline') throw new Error('not stored');
        events.push(event);
      } },
    },
  });
  try {
    const result = await app.inject({ method: 'GET', url, headers: HEADERS });
    expect(result.headers['cache-control']).toBe('no-store');
    return { result, events, reads };
  } finally {
    await app.close();
    rmSync(webRoot, { recursive: true, force: true });
  }
}

describe('GET /v1/admin/audit', () => {
  it('refuses the local workspace administrator', async () => {
    const webRoot = makeWebRoot();
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryStoreWith({ sources: [] }) });
    try {
      const denied = await app.inject('/v1/admin/audit');
      expect(denied.statusCode).toBe(403);
      expect(denied.headers['cache-control']).toBe('no-store');
      expect(denied.body).not.toContain('items');
    } finally {
      await app.close();
      rmSync(webRoot, { recursive: true, force: true });
    }
  });

  it.each(['investigator', 'viewer'] as const)('refuses the %s role before anything is read, with its event', async (role) => {
    const { result, events, reads } = await answerTo('/v1/admin/audit?limit=abc', { principal: { ...actor, role } });
    expect(result.statusCode, result.body).toBe(403);
    expect(events).toMatchObject([{ action: 'access.denied', result: 'denied' }]);
    expect(reads).toBe(0);
  });

  it('answers an Administrator with the resolved range and records the page', async () => {
    const { result, events } = await answerTo('/v1/admin/audit?from=2026-03-01&to=2026-03-02');
    expect(result.statusCode, result.body).toBe(200);
    expect(adminAuditResponseSchema.parse(result.json())).toEqual({ from: '2026-03-01', to: '2026-03-02', items: [], nextCursor: null, choices: { actors: { items: [], complete: true }, actions: { items: [], complete: true } } });
    expect(events).toMatchObject([{ action: 'audit.list', result: 'success' }]);
  });

  it.each([
    ['?source=demo', 400, 'INVALID_REQUEST'],
    ['?from=yesterday', 400, 'INVALID_REQUEST'],
    ['?actorId=someone', 400, 'INVALID_REQUEST'],
    ['?result=fine', 400, 'INVALID_REQUEST'],
    ['?limit=101', 422, 'QUERY_BUDGET_EXCEEDED'],
    ['?cursor=not-a-cursor', 409, 'CURSOR_INVALIDATED'],
  ] as const)('answers %s with %s', async (query, status, code) => {
    const { result, events, reads } = await answerTo(`/v1/admin/audit${query}`);
    expect(result.statusCode, result.body).toBe(status);
    expect(result.json()).toMatchObject({ error: { code } });
    expect([events, reads]).toEqual([[], 0]);
  });

  it.each([
    ['their grants changed', { ...actor, grantsVersion: 2, grants: [] }],
    ['their role changed', { ...actor, role: 'investigator' as const }],
  ])('releases nothing when %s during the read', async (_name, again) => {
    const { result, events } = await answerTo('/v1/admin/audit', { again });
    expect(result.statusCode, result.body).toBe(409);
    expect(result.body).not.toContain('items');
    expect(events).not.toContainEqual(expect.objectContaining({ action: 'audit.list' }));
  });

  it('releases nothing when its own event cannot be stored, or when the read fails', async () => {
    const offline = await answerTo('/v1/admin/audit', { audit: 'offline' });
    expect(offline.result.statusCode, offline.result.body).toBe(503);
    expect(offline.result.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    const timedOut = await answerTo('/v1/admin/audit', { read: 'times out' });
    expect(timedOut.result.statusCode, timedOut.result.body).toBe(500);
    expect(timedOut.result.body).not.toContain('items');
    expect(timedOut.events).toEqual([]);
  });
});

describe('POST /v1/admin/audit/exports', () => {
  async function post(role: 'administrator' | 'investigator' | 'viewer', body: object, headers: Record<string, string>) {
    const webRoot = makeWebRoot();
    const mapping = hiddenMapping({ uri: 'neo4j+s://graph.example.test:7687' }, { mode: 'user_based' });
    const events: unknown[] = [];
    const seams = communitySeams();
    const principal = { ...actor, role };
    const exportDeps = idleExportDeps();
    const app = await buildApp({ ...sessionGuard(), store: { ...memoryStoreWith({ sources: [] }), ...{ listTrailEvents: () => Promise.resolve([]) } }, exportFiles: exportDeps.files, mapping, webRoot, logger: createLogger({ write: () => undefined }), seams: { ...seams, principals: { resolve: async () => principal, current: async () => principal, again: async () => principal }, policy: createRolePolicy(), audit: { record: async (event) => { events.push(event); } } } });
    try {
      return { result: await app.inject({ method: 'POST', url: '/v1/admin/audit/exports', headers: { ...HEADERS, ...headers }, payload: body }), events };
    } finally {
      await app.close();
      rmSync(webRoot, { recursive: true, force: true });
    }
  }
  const KEY = { 'idempotency-key': 'audit-export-key-1' };
  const BODY = { from: '2026-03-01', to: '2026-03-02' };

  it.each(['investigator', 'viewer'] as const)('refuses the %s role with its event', async (role) => {
    const { result, events } = await post(role, BODY, KEY);
    expect(result.statusCode, result.body).toBe(403);
    expect(events).toMatchObject([{ action: 'access.denied', result: 'denied' }]);
  });

  it.each([
    ['no key', BODY, {}],
    ['an unknown field', { ...BODY, limit: 5 }, KEY],
    ['no range', {}, KEY],
    ['a range over 31 days', { from: '2026-01-01', to: '2026-03-02' }, KEY],
  ] as const)('refuses %s', async (_name, body, headers) => {
    const { result } = await post('administrator', body, headers);
    expect(result.statusCode, result.body).toBe(400);
  });
});
