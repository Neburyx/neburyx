import { rmSync } from 'node:fs';
import { expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { adminSourcesResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { uuidv7 } from '../identity/uuid.js';
import { reportFromServer } from '../source-test/report.js';
import { identityHashOf } from './identity-hash.js';
import { UnrecordedRules } from '../errors.js';
import { communitySeams } from '../seams/community-seams.js';
import { DECLARED, hiddenMapping, ruleDigestForTest } from '../testing/hidden-types-fixtures.js';
import { withoutRunValues } from '../testing/run-values.js';
import { sessionGuard, PROVED } from '../testing/session-guard.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { makeWebRoot } from '../testing/web-root.js';

it('refuses the local workspace administrator without a sign-in mode and still lists ordinary sources', async () => {
  const webRoot = makeWebRoot();
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryStoreWith({ sources: [] }) });
  try {
    const denied = await app.inject('/v1/admin/sources');
    expect(denied.statusCode).toBe(403);
    expect(denied.headers['cache-control']).toBe('no-store');
    expect(denied.body).not.toContain('items');
    const marker = 'synthetic-field-outside-the-answer';
    const refused = await app.inject('/v1/admin/sources?invalid=' + marker);
    expect(refused.statusCode).toBe(403);
    expect(refused.body).not.toContain(marker);
    expect((await app.inject('/v1/sources')).statusCode).toBe(200);
  } finally {
    await app.close();
    rmSync(webRoot, { recursive: true, force: true });
  }
});

const mode = { mode: 'user_based' };
const actor = {
  ...LOCAL_IDENTITY.principal,
  id: '0192f000-0000-7000-8000-000000000009',
  role: 'administrator' as const,
  grantsVersion: 1,
  grants: [{ sourceId: 'demo', viewSensitive: false }],
};
const withheld = /vault|KEPT_IN|OPENS|outside-projection|7012|SECRET_SENTINEL/i;

async function signedRead(behavior: 'narrowed' | 'unserved' | 'policy offline' | 'audit offline', query = '') {
  const webRoot = makeWebRoot();
  const mapping = hiddenMapping({ uri: 'neo4j+s://graph.example.test:7012', auth: { kind: 'basic', username_env: 'DEMO_USER', password_env: 'SECRET_SENTINEL' } }, mode);
  const store = memoryStoreWith({ sources: [] });
  await store.syncSources(mapping.sources);
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('missing synthetic source');
  const server = { product: 'outside-projection', version: '5.26.19', edition: 'community' as const, versionSupported: true, operations: [] };
  const report = reportFromServer(source, server, false, '2026-10-02T10:00:00.000Z');
  await store.recordSourceCheck({ id: uuidv7(), report, triggeredBy: null, identityHash: identityHashOf(source), configHash: source.configHash });
  const lines: string[] = [];
  const events: unknown[] = [];
  const roles = createRolePolicy();
  const seams = communitySeams();
  const app = await buildApp({
    ...sessionGuard(),
    store, mapping, webRoot,
    logger: createLogger({ write: (line) => { lines.push(line); } }),
    declaredTypesOf: (id) => ({
      ...DECLARED(id), ruleDigestOf: ruleDigestForTest,
      confirmRules: async () => { if (behavior === 'unserved') throw new UnrecordedRules(); },
    }),
    seams: {
      ...seams,
      principals: { resolve: async () => actor, current: async () => actor, again: async () => actor },
      policy: {
        ...roles,
        decideSource: async (request) => {
          if (behavior === 'policy offline') return { allowed: false, reason: 'policy-unavailable' };
          const answer = await roles.decideSource?.(request);
          if (answer === undefined) throw new Error('expected a decision');
          return answer.allowed ? { ...answer, restrictedEntityTypes: ['vault'] } : answer;
        },
      },
      audit: { record: async (event) => { events.push(event); } },
      readAudit: { record: async (event) => {
        events.push(event);
        if (behavior === 'audit offline') throw new Error('outside-projection');
      } },
    },
  });
  try {
    const result = await app.inject({ method: 'GET', url: `/v1/admin/sources${query}`, headers: { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' } });
    expect(result.headers['cache-control']).toBe('no-store');
    expect(withoutRunValues(JSON.stringify({ lines, events, headers: result.headers }))).not.toMatch(withheld);
    expect(result.body).not.toMatch(/vault|KEPT_IN|OPENS|outside-projection/i);
    return { result, events };
  } finally {
    await app.close();
    rmSync(webRoot, { recursive: true, force: true });
  }
}

it('counts the permitted mapping only and records a single list delivery', async () => {
  const { result, events } = await signedRead('narrowed');
  expect(result.statusCode, result.body).toBe(200);
  const page = adminSourcesResponseSchema.parse(result.json());
  expect(page.items).toMatchObject([{ id: 'demo', lastCheck: { version: '5.26.19' }, mappingSummary: { entityTypes: 3, relationshipTypes: 2, derivedRules: 1 } }]);
  expect(events).toMatchObject([{ action: 'source.list', result: 'success' }]);
});

it('omits all connection and check details when the rules are unrecorded', async () => {
  const { result } = await signedRead('unserved');
  expect(result.statusCode, result.body).toBe(200);
  expect(withoutRunValues(result.body)).not.toMatch(withheld);
  expect(adminSourcesResponseSchema.parse(result.json()).items).toMatchObject([
    { id: 'demo', state: 'unavailable', connection: null, secretReference: null, mappingSummary: null, identity: null, lastCheck: null, users: null, limits: null },
  ]);
});

it.each([['policy offline', 500, 'INTERNAL_ERROR'], ['audit offline', 503, 'AUDIT_UNAVAILABLE']] as const)('withholds every source and detail with %s', async (behavior, code, reason) => {
  const { result, events } = await signedRead(behavior);
  expect(result.statusCode, result.body).toBe(code);
  expect(result.json()).toMatchObject({ error: { code: reason } });
  expect(withoutRunValues(result.body)).not.toMatch(withheld);
  expect(result.body).not.toMatch(/demo|graph\.example|items|mappingSummary/);
  expect(events).toHaveLength(behavior === 'audit offline' ? 1 : 0);
});

it.each(['sourceId=outside-projection', 'cursor=a&cursor=b', `cursor=${'x'.repeat(5000)}`, '__proto__=outside-projection'])('refuses the query %s without echoing it or recording a delivery', async (query) => {
  const { result, events } = await signedRead('narrowed', `?${query}`);
  expect(result.statusCode, result.body).toBe(400);
  expect(result.body).not.toMatch(/outside-projection|xxxx|items/);
  expect(events).toEqual([]);
});
