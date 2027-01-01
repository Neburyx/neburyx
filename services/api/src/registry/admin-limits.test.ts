import { rmSync } from 'node:fs';
import { adminLimitsResponseSchema, type SavedLimits, type SourceLimitsStore } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createCursorCodec, type CursorCodec } from '../gate/cursor/codec.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { hiddenMapping } from '../testing/hidden-types-fixtures.js';
import { withoutRunValues } from '../testing/run-values.js';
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
  readonly mode?: 'sso' | 'user_based' | 'none';
  readonly auditDown?: boolean;
  readonly store?: SourceLimitsStore;
  readonly cursors?: CursorCodec;
  /** Sent as a save in place of the read. */
  readonly payload?: object;
  readonly changeDown?: boolean;
}

async function read({ person = admin, after = person, url = `${URL_PATH}?sourceId=demo`, offline = false, mode = 'user_based', auditDown = false, store, cursors, payload, changeDown = false }: Run = {}) {
  const webRoot = makeWebRoot();
  const mapping = hiddenMapping({ uri: 'neo4j+s://graph.example.test:7012', auth: { kind: 'basic', username_env: 'DEMO_USER', password_env: 'SECRET_SENTINEL' }, budgets: { timeout_ms: 8000 } }, mode === 'none' ? undefined : authBlockOf(mode));
  const events: object[] = [];
  const seams = communitySeams();
  const app = await buildApp({
    ...sessionGuard(),
    store: memoryStoreWith({ sources: [] }),
    mapping,
    webRoot,
    logger: createLogger({ write: () => undefined }),
    ...(cursors === undefined ? {} : { cursors }),
    ...(store === undefined ? {} : { identity: { ...sessionGuard().identity, sourceLimits: () => store } }),
    seams: {
      ...seams,
      principals: { resolve: async () => person, current: async () => after, again: async () => after },
      policy: createRolePolicy(),
      audit: {
        record: async (event) => {
          if (auditDown) throw new Error('down');
          events.push(event);
        },
      },
      privilegedAudit: {
        record: async (event) => {
          if (changeDown) throw new Error('down');
          events.push(event);
        },
      },
      readAudit: {
        record: async (event) => {
          if (offline) throw new Error('down');
          events.push(event);
        },
      },
    },
  });
  try {
    const headers = { ...PROVED, host: 'localhost:80', origin: 'http://localhost', 'sec-fetch-site': 'same-origin' };
    const result = await app.inject(payload === undefined ? { method: 'GET', url, headers } : { method: 'PUT', url, headers, payload });
    expect(result.headers['cache-control']).toBe('no-store');
    expect(withoutRunValues(result.body)).not.toMatch(SECRET);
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

  it('is refused where no one signs in', async () => {
    const { result } = await read({ mode: 'none', person: LOCAL_IDENTITY.principal });
    expect(result.statusCode, result.body).toBe(403);
    expect(result.body).not.toMatch(/demo|limits/);
  });

  it('is still refused when the refusal cannot be stored', async () => {
    const { result } = await read({ person: { ...admin, role: 'viewer' }, auditDown: true });
    expect(result.statusCode, result.body).toBe(403);
    expect(result.body).not.toMatch(/demo|limits/);
  });

  it('reads no further with a cursor that has expired or that was made for another person', async () => {
    let now = 1_000_000;
    const cursors = createCursorCodec({ key: Buffer.alloc(32, 7), clock: () => now });
    const version = (number: number) => ({ version: number, updatedBy: 'Synthetic Person', updatedAt: '2026-01-01T00:00:00.000Z', values: { maxPage: 20, maxHops: 4, timeoutMs: 6000, pathResultsCap: 5, userConcurrency: 2, sourceConcurrency: 32, queueWaitMs: 2000, heavyOpThreshold: 500 } });
    const store: SourceLimitsStore = { current: async () => new Map([['demo', version(12)]]), versions: async (_sourceId, { before }) => Array.from({ length: (before ?? 13) - 1 }, (_, index) => version((before ?? 13) - 1 - index)).slice(0, 11), save: async () => ({ outcome: 'stale' }) };
    const first = await read({ store, cursors });
    const cursor = encodeURIComponent(adminLimitsResponseSchema.parse(first.result.json()).history.nextCursor ?? '');
    const url = `${URL_PATH}?sourceId=demo&cursor=${cursor}`;
    expect((await read({ store, cursors, url })).result.statusCode).toBe(200);
    const foreign = await read({ store, cursors, url, person: { ...admin, id: '0192f000-0000-7000-8000-00000000000a' } });
    now += 31 * 60_000;
    const expired = await read({ store, cursors, url });
    for (const { result } of [foreign, expired]) {
      expect(result.statusCode, result.body).toBe(409);
      expect(result.json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
      expect(result.body).not.toMatch(/timeoutMs|history/);
    }
  });
});

const FILLED: SavedLimits['values'] = { maxPage: 50, maxHops: 4, timeoutMs: 8000, pathResultsCap: 25, userConcurrency: 2, sourceConcurrency: 32, queueWaitMs: 2000, heavyOpThreshold: 500 };

/** A store in memory that keeps the rules of the real one: the version first, and nothing kept when the work before the commit fails. */
function memoryLimits(current?: SavedLimits) {
  const rows: SavedLimits[] = current === undefined ? [] : [current];
  const store: SourceLimitsStore = {
    current: async () => new Map(rows.length === 0 ? [] : [['demo', rows.at(-1) as SavedLimits]]),
    versions: async () => [],
    save: async ({ expectedVersion, next, beforeCommit }) => {
      const newest = rows.at(-1);
      if ((newest?.version ?? 0) !== expectedVersion) return { outcome: 'stale' };
      const values = next(newest);
      if (values === undefined) return { outcome: 'unchanged', version: expectedVersion };
      await beforeCommit({ query: () => Promise.reject(new Error('not used')) } as never);
      rows.push({ version: expectedVersion + 1, values });
      return { outcome: 'saved', version: expectedVersion + 1 };
    },
  };
  return { rows, store };
}

const save = async (limits: object, { expectedVersion = 0, saved, ...run }: Run & { expectedVersion?: number; saved?: SavedLimits } = {}) => {
  const memory = memoryLimits(saved);
  const answered = await read({ store: memory.store, url: URL_PATH, payload: { sourceId: 'demo', limits, expectedVersion }, ...run });
  return { ...answered, rows: memory.rows };
};

describe('saving the limits of one source', () => {
  it.each(['sso', 'user_based'] as const)('stores the first version with the values in force and records only what changed, in %s mode', async (mode) => {
    const { result, events, rows } = await save({ maxPage: 20 }, authBlockOf(mode));
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toEqual({ sourceId: 'demo', version: 1 });
    expect(rows).toEqual([{ version: 1, values: { ...FILLED, maxPage: 20 } }]);
    expect(events).toMatchObject([{ action: 'admin.limits.update', result: 'success', sourceId: 'demo', actorId: admin.id, detail: { limitsChange: { version: 1, changes: [{ key: 'maxPage', from: 50, to: 20 }] } } }]);
    expect(events).toHaveLength(1);
  });

  it('keeps a stored value above a ceiling lowered since, and checks only what was submitted', async () => {
    const stored = { version: 3, values: { ...FILLED, timeoutMs: 9500 } };
    const { result, events, rows } = await save({ maxHops: 3 }, { saved: stored, expectedVersion: 3 });
    expect(result.statusCode, result.body).toBe(200);
    expect(rows.at(-1)).toEqual({ version: 4, values: { ...stored.values, maxHops: 3 } });
    expect(events).toMatchObject([{ detail: { limitsChange: { version: 4, changes: [{ key: 'maxHops', from: 4, to: 3 }] } } }]);
  });

  it.each([{}, { maxPage: 50 }])('adds no version and no event where nothing changes: %j', async (limits) => {
    const { result, events, rows } = await save(limits, { saved: { version: 2, values: FILLED }, expectedVersion: 2 });
    expect(result.statusCode, result.body).toBe(200);
    expect(result.json()).toEqual({ sourceId: 'demo', version: 2 });
    expect(rows).toHaveLength(1);
    expect(events).toHaveLength(0);
  });

  it.each<[string, object, number]>([
    ['an older version', { maxPage: 20 }, 1],
    ['an older version with nothing changed', { maxPage: 50 }, 1],
    ['an older version with a value that would be refused', { timeoutMs: 9999 }, 1],
    ['a version not reached yet', { maxPage: 20 }, 3],
  ])('answers CONFLICT and stores nothing for %s', async (_name, limits, expectedVersion) => {
    const { result, events, rows } = await save(limits, { saved: { version: 2, values: FILLED }, expectedVersion });
    expect(result.statusCode, result.body).toBe(409);
    expect(result.json()).toMatchObject({ error: { code: 'CONFLICT' } });
    expect(rows).toHaveLength(1);
    expect(events).toHaveLength(0);
  });

  it.each<[string, object]>([
    ['above the file’s ceiling', { timeoutMs: 8001 }],
    ['above the product’s ceiling', { maxPage: 20_000 }],
    ['a threshold above the default that bounds a count', { heavyOpThreshold: 501 }],
    ['more for a person than for the source', { sourceConcurrency: 1 }],
    ['below one', { maxHops: 0 }],
    ['a fraction', { maxHops: 1.5 }],
    ['a limit there is not', { breakerFailures: 3 }],
  ])('refuses a value %s and stores nothing', async (_name, limits) => {
    const { result, events, rows } = await save(limits);
    expect(result.statusCode, result.body).toBe(400);
    expect(rows).toHaveLength(0);
    expect(events).toHaveLength(0);
  });

  it.each<[string, Run]>([
    ['a query', { url: `${URL_PATH}?sourceId=demo` }],
    ['another field', { payload: { sourceId: 'demo', limits: {}, expectedVersion: 0, note: 'x' } }],
    ['no version', { payload: { sourceId: 'demo', limits: {} } }],
  ])('refuses %s', async (_name, run) => {
    const { result, rows } = await save({ maxPage: 20 }, run);
    expect(result.statusCode, result.body).toBe(400);
    expect(rows).toHaveLength(0);
  });

  it('keeps nothing when the event cannot be stored', async () => {
    const { result, rows } = await save({ maxPage: 20 }, { changeDown: true });
    expect(result.statusCode, result.body).toBe(503);
    expect(result.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(rows).toHaveLength(0);
  });

  it.each<[string, Run, number]>([
    ['a viewer', { person: { ...admin, role: 'viewer' } }, 403],
    ['an investigator', { person: { ...admin, role: 'investigator' } }, 403],
    ['a mode where no one signs in', { mode: 'none', person: LOCAL_IDENTITY.principal }, 403],
    ['a source without a grant', { person: { ...admin, grants: [] } }, 404],
  ])('refuses %s and stores nothing', async (_name, run, status) => {
    const { result, events, rows } = await save({ maxPage: 20 }, run);
    expect(result.statusCode, result.body).toBe(status);
    expect(events).toMatchObject([{ result: 'denied' }]);
    expect(rows).toHaveLength(0);
  });

  it.each<[string, Principal]>([
    ['the grant', { ...admin, grantsVersion: 2, grants: [] }],
    ['the role', { ...admin, role: 'viewer' }],
  ])('keeps nothing when %s is lost before the write', async (_name, after) => {
    const { result, rows } = await save({ maxPage: 20 }, { after });
    expect(result.statusCode, result.body).not.toBe(200);
    expect(rows).toHaveLength(0);
  });
});
