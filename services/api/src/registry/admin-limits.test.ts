import { rmSync } from 'node:fs';
import { adminLimitsResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { hiddenMapping } from '../testing/hidden-types-fixtures.js';
import { authBlockOf } from '../testing/sign-in-mapping.js';
import { PROVED, sessionGuard } from '../testing/session-guard.js';
import { makeWebRoot } from '../testing/web-root.js';

const URL_PATH = '/v1/admin/policies/limits';
const SECRET = /graph\.example|DEMO_USER|SECRET_SENTINEL|7012/;

const admin: Principal = { ...LOCAL_IDENTITY.principal, id: '0192f000-0000-7000-8000-000000000009', role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };

interface Run {
  readonly person?: Principal;
  /** Who the person is by the time the answer is released. */
  readonly after?: Principal;
  readonly url?: string;
  readonly offline?: boolean;
  readonly mode?: 'sso' | 'user_based';
}

async function read({ person = admin, after = person, url = `${URL_PATH}?sourceId=demo`, offline = false, mode = 'user_based' }: Run = {}) {
  const webRoot = makeWebRoot();
  const mapping = hiddenMapping({ uri: 'neo4j+s://graph.example.test:7012', auth: { kind: 'basic', username_env: 'DEMO_USER', password_env: 'SECRET_SENTINEL' }, budgets: { timeout_ms: 8000 } }, authBlockOf(mode));
  const events: object[] = [];
  const seams = communitySeams();
  const app = await buildApp({
    ...sessionGuard(),
    store: memoryStoreWith({ sources: [] }),
    mapping,
    webRoot,
    logger: createLogger({ write: () => undefined }),
    seams: {
      ...seams,
      principals: { resolve: async () => person, current: async () => after, again: async () => after },
      policy: createRolePolicy(),
      audit: { record: async (event) => { events.push(event); } },
      readAudit: {
        record: async (event) => {
          if (offline) throw new Error('down');
          events.push(event);
        },
      },
    },
  });
  try {
    const result = await app.inject({ method: 'GET', url, headers: { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' } });
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).not.toMatch(SECRET);
    return { result, events };
  } finally {
    await app.close();
    rmSync(webRoot, { recursive: true, force: true });
  }
}

describe('the limits of one source for an Administrator', () => {
  it.each(['sso', 'user_based'] as const)('answers every limit with its origin and ceilings in %s mode, after one stored event', async (mode) => {
    const { result, events } = await read(authBlockOf(mode));
    expect(result.statusCode, result.body).toBe(200);
    const answer = adminLimitsResponseSchema.parse(result.json());
    expect(answer).toMatchObject({ sourceId: 'demo', version: 0 });
    expect(answer.limits.find(({ key }) => key === 'timeoutMs')).toEqual({ key: 'timeoutMs', value: 8000, origin: 'mapping', productCeiling: 10_000, mappingCeiling: 8000 });
    expect(answer.limits.find(({ key }) => key === 'maxHops')).toMatchObject({ origin: 'default', mappingCeiling: null });
    expect(events).toMatchObject([{ action: 'admin.limits.read', result: 'success', sourceId: 'demo', actorId: admin.id }]);
  });

  it.each(['viewer', 'investigator'] as const)('refuses a %s before anything is looked at', async (role) => {
    const { result, events } = await read({ person: { ...admin, role } });
    expect(result.statusCode, result.body).toBe(403);
    expect(result.body).not.toMatch(/demo|limits/);
    expect(events).toMatchObject([{ action: 'access.denied', result: 'denied' }]);
    expect(events).toHaveLength(1);
  });

  it('answers a source without a grant and one that is not configured alike, naming only the configured one in the record', async () => {
    const ungranted = await read({ person: { ...admin, grants: [] } });
    const unknown = await read({ url: `${URL_PATH}?sourceId=absent` });
    for (const { result } of [ungranted, unknown]) {
      expect(result.statusCode, result.body).toBe(404);
      expect(result.body).not.toMatch(/demo|absent|limits/);
    }
    expect({ ...ungranted.result.json().error, traceId: undefined }).toEqual({ ...unknown.result.json().error, traceId: undefined });
    expect(ungranted.events).toMatchObject([{ action: 'admin.limits.read', result: 'denied', sourceId: 'demo' }]);
    expect(unknown.events).toMatchObject([{ action: 'admin.limits.read', result: 'denied' }]);
    expect(unknown.events[0]).not.toHaveProperty('sourceId');
  });

  it.each(['', '?sourceId=', '?sourceId=demo&extra=1', '?sourceId=demo&sourceId=demo'])('refuses the query %j', async (query) => {
    const { result, events } = await read({ url: URL_PATH + query });
    expect(result.statusCode, result.body).toBe(400);
    expect(events).toHaveLength(0);
  });

  it.each<[string, Principal]>([
    ['the grant', { ...admin, grantsVersion: 2, grants: [] }],
    ['the role', { ...admin, role: 'viewer' }],
  ])('withholds the answer when %s is lost while the request runs', async (_name, after) => {
    const { result } = await read({ after });
    expect(result.statusCode, result.body).not.toBe(200);
    expect(result.body).not.toMatch(/limits|timeoutMs/);
  });

  it('holds no limit when its event cannot be stored', async () => {
    const { result } = await read({ offline: true });
    expect(result.statusCode, result.body).toBe(503);
    expect(result.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(result.body).not.toMatch(/limits|timeoutMs|demo/);
  });
});
