import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { stringify } from 'yaml';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { TestExecutor, TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode } from '../testing/normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { AuditEvent, AuditSinkContext } from '@neburyx/contracts';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { attempt, fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { uuidv7 } from '../identity/uuid.js';
import pg from 'pg';
import { createAuditStore, type AuditStore, type StorePool } from './store-sink.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };
const CORE_AUDIT_MIGRATION = '0023-audit-events';

let postgres: TestPostgres;
const folders: string[] = [];
const stores: AuditStore[] = [];

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await postgres.stop();
  removeFixtureFolders();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
  clearRegisteredExtension();
});

const environment = (database: TestDatabase) => ({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole });
const previewOn = (database: TestDatabase) => ({ ...environment(database), NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' });

/** The shipped community migrations before the one that adopts the audit table, as a database made by the build before it had them: a later migration is left out too, so the order of the applied ones holds. */
function communityBeforeAuditStore(): string {
  const folder = mkdtempSync(join(tmpdir(), 'audit-core-'));
  folders.push(folder);
  cpSync(SHIPPED, folder, { recursive: true, filter: (source) => !/^\d{4}-/u.test(basename(source)) || basename(source) < CORE_AUDIT_MIGRATION });
  return folder;
}

async function migrated(env: Readonly<Record<string, string | undefined>>, directory: string, extra: { readonly extensionLoader?: ExtensionLoader } = {}): Promise<void> {
  const result = await runInProcess(env, directory, extra);
  expect(result.stderr).toBe('');
  expect(result.code).toBe(0);
}

function storeFor(database: TestDatabase, url = database.appUrl): AuditStore {
  const context: AuditSinkContext = { databaseUrl: url, poolSize: 2, connectionTimeoutMs: 2000, statementTimeoutMs: 2000, queryTimeoutMs: 2000, newId: uuidv7, onConnectionError: () => undefined };
  const store = createAuditStore(context);
  stores.push(store);
  return store;
}

const auditNames = (url: string) => rows(url, `SELECT name FROM kysely_migration WHERE name LIKE '%audit%' ORDER BY name`);
const eeNames = (url: string) => rows(url, 'SELECT name FROM kysely_migration_ee ORDER BY name');
const traceIndexes = async (url: string) => (await rows(url, `SELECT indexname FROM pg_indexes WHERE tablename = 'audit_events' AND indexname = 'audit_events_trace'`)).length;
const tableCount = async (url: string) => Number((await rows(url, `SELECT count(*) AS n FROM pg_class WHERE relname = 'audit_events' AND relkind IN ('r', 'p')`))[0]?.['n']);
const eventCount = async (url: string, trace: string) => Number((await rows(url, 'SELECT count(*) AS n FROM audit_events WHERE trace_id = $1', [trace]))[0]?.['n']);

describe('the audit store in a Community install', () => {
  it('has the table, its indexes and append-only rights for the application login, with no preview loaded', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    expect(await tableCount(database.ownerUrl)).toBe(1);
    expect(await traceIndexes(database.ownerUrl)).toBe(1);
    const append = 'SELECT public.audit_append($1, $2, $3, $4, $5, NULL, NULL, NULL, NULL, $6, NULL)';
    expect(await attempt(database.appUrl, append, [randomUUID(), randomUUID(), 'viewer', 'entity.load', 'success', 'tr-community'])).toBe('allowed');
    expect(await attempt(database.appUrl, `UPDATE audit_events SET action = 'x'`)).toContain('permission denied');
    expect(await attempt(database.appUrl, 'DELETE FROM audit_events')).toContain('permission denied');
    expect(await attempt(database.appUrl, 'TRUNCATE audit_events')).toContain('permission denied');
    expect(await eventCount(database.ownerUrl, 'tr-community')).toBe(1);
  });

  it('stores an event that a second connection sees, and the probe leaves no row behind', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    const store = storeFor(database);
    await store.probe();
    expect(Number((await rows(database.ownerUrl, `SELECT count(*) AS n FROM audit_events WHERE action = 'audit.probe' OR trace_id = 'audit-store-probe'`))[0]?.['n'])).toBe(0);
    await store.sink.record({ actorId: randomUUID(), actorRole: 'investigator', action: 'entity.load', result: 'success', sourceId: 'demo', traceId: 'tr-stored' });
    expect(await eventCount(database.ownerUrl, 'tr-stored')).toBe(1);
  });

  it('keeps synchronous commit on for the pool when the connection string asks for off, and for the transaction of a caller whose session starts with it off', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    // the probe runs in a session of the pool and refuses a session that reports off
    const url = `${database.appUrl}${database.appUrl.includes('?') ? '&' : '?'}options=${encodeURIComponent('-c synchronous_commit=off')}`;
    await storeFor(database, url).probe();
    const store = storeFor(database);
    // a session that starts with the setting off, as a login whose default is off does
    const client = new pg.Client({ connectionString: url });
    await client.connect();
    try {
      await client.query('BEGIN');
      expect((await client.query('SHOW synchronous_commit')).rows[0]).toEqual({ synchronous_commit: 'off' });
      await store.sink.record({ actorId: randomUUID(), actorRole: 'investigator', action: 'entity.load', result: 'success', sourceId: 'demo', traceId: 'tr-tx' }, { transaction: client as never });
      expect((await client.query('SHOW synchronous_commit')).rows[0]).toEqual({ synchronous_commit: 'on' });
      await client.query('COMMIT');
    } finally {
      await client.end();
    }
    expect(await eventCount(database.ownerUrl, 'tr-tx')).toBe(1);
  });

  it('fails the probe for a function that is not there, and for a login that may not run it, and writes no row', async () => {
    const without = await postgres.newDatabase();
    await migrated(environment(without), communityBeforeAuditStore());
    expect(await tableCount(without.ownerUrl)).toBe(0);
    await expect(storeFor(without).probe()).rejects.toMatchObject({ cause_: 'missing-function' });

    const revoked = await postgres.newDatabase();
    await migrated(environment(revoked), SHIPPED);
    await rows(revoked.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM ${revoked.appRole}`);
    const store = storeFor(revoked);
    await expect(store.probe()).rejects.toMatchObject({ cause_: 'no-execute-right' });
    await expect(store.sink.record({ actorId: randomUUID(), actorRole: 'viewer', action: 'entity.load', result: 'success', traceId: 'tr-refused' })).rejects.toMatchObject({ code: 'AUDIT_WRITE_FAILED' });
    expect(await eventCount(revoked.ownerUrl, 'tr-refused')).toBe(0);
  });

  it('fails the probe for a database that cannot be reached', async () => {
    const database = await postgres.newDatabase();
    const unreachable = { ...database, appUrl: database.appUrl.replace(/@[^/]+\//, '@127.0.0.1:1/') };
    await expect(storeFor(unreachable).probe()).rejects.toMatchObject({ cause_: expect.stringMatching(/unreachable|timeout/) });
  });
});

describe('the audit table with the AI extension', () => {
  it('is made once on a fresh install of the extension, with both migration histories and one trace index', async () => {
    const database = await postgres.newDatabase();
    await migrated(previewOn(database), SHIPPED, { extensionLoader: loader });
    expect(await tableCount(database.ownerUrl)).toBe(1);
    expect(await traceIndexes(database.ownerUrl)).toBe(1);
    expect((await auditNames(database.ownerUrl)).map((row) => row['name'])).toEqual([CORE_AUDIT_MIGRATION, '0029-audit-role-optional', '0035-audit-partitions', '0036-audit-append', '0037-audit-direct-insert-closed', '0038-audit-create-partition', '0040-audit-retention']);
    expect((await eeNames(database.ownerUrl)).map((row) => row['name'])).toEqual(expect.arrayContaining(['0001-audit-events', '0003-ask-plans']));
    expect(await attempt(database.appUrl, `UPDATE audit_events SET action = 'x'`)).toContain('permission denied');
  });

  it('keeps the table, its rows and its rights when a Community database turns the extension on', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    await storeFor(database).sink.record({ actorId: randomUUID(), actorRole: 'viewer', action: 'entity.load', result: 'success', traceId: 'tr-before-extension' });
    await migrated(previewOn(database), SHIPPED, { extensionLoader: loader });
    expect(await eventCount(database.ownerUrl, 'tr-before-extension')).toBe(1);
    expect(await tableCount(database.ownerUrl)).toBe(1);
    expect(await traceIndexes(database.ownerUrl)).toBe(1);
    expect(await attempt(database.appUrl, `DELETE FROM audit_events`)).toContain('permission denied');
  });

  it('keeps the rows, the rights and both histories of a database the extension made before the core table existed', async () => {
    const database = await postgres.newDatabase();
    await migrated(previewOn(database), communityBeforeAuditStore(), { extensionLoader: loader });
    expect(await tableCount(database.ownerUrl)).toBe(1);
    await rows(database.ownerUrl, `INSERT INTO audit_events (id, actor_id, actor_role, action, result, trace_id) VALUES ($1, $2, 'viewer', 'entity.load', 'success', 'tr-existing-ee')`, [randomUUID(), randomUUID()]);
    const before = await eeNames(database.ownerUrl);
    await migrated(previewOn(database), SHIPPED, { extensionLoader: loader });
    expect(await eventCount(database.ownerUrl, 'tr-existing-ee')).toBe(1);
    expect(await tableCount(database.ownerUrl)).toBe(1);
    expect(await traceIndexes(database.ownerUrl)).toBe(1);
    expect(await eeNames(database.ownerUrl)).toEqual(before);
    expect((await auditNames(database.ownerUrl)).map((row) => row['name'])).toEqual([CORE_AUDIT_MIGRATION, '0029-audit-role-optional', '0035-audit-partitions', '0036-audit-append', '0037-audit-direct-insert-closed', '0038-audit-create-partition', '0040-audit-retention']);
    expect(await attempt(database.appUrl, `UPDATE audit_events SET action = 'x'`)).toContain('permission denied');
    await expect(storeFor(database).probe()).resolves.toBeUndefined();
  });
});

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));
const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [], budgets: { requests_per_minute: 60 } })), 'neburyx.yaml');

/** A store on a real pool whose acknowledgement of a write can be held: the row is committed when the write ends on the server, and the writer is told after `hold` resolves. */
function holdingStore(database: TestDatabase, queryTimeoutMs: number, batch: { readonly waitMs: number; readonly maxRows: number } = { waitMs: 2, maxRows: 64 }): { readonly store: AuditStore; hold(): { release(): void; seen(): number } } {
  const real = new pg.Pool({ connectionString: database.appUrl, max: 2 });
  stores.push({ close: () => real.end() } as AuditStore);
  let held: { gate: Promise<void>; seen: number } | undefined;
  const pool: StorePool = {
    query: async (text, values) => {
      const result = await real.query(text, values as unknown[]);
      if (held !== undefined) {
        held.seen += 1;
        await held.gate;
      }
      return result;
    },
    connect: async () => (await real.connect()) as never,
    end: () => real.end(),
    on: () => undefined,
  };
  const context: AuditSinkContext = { databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 2000, statementTimeoutMs: 2000, queryTimeoutMs, newId: uuidv7, onConnectionError: () => undefined, batchWaitMs: batch.waitMs, batchMaxRows: batch.maxRows };
  const store = createAuditStore(context, { createPool: () => pool });
  return {
    store,
    hold() {
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => (release = resolve));
      const state = { gate, seen: 0 };
      held = state;
      return { release: () => (held = undefined, release()), seen: () => state.seen };
    },
  };
}

describe('a grouped write over the real audit store', () => {
  it('stores no row of a group when the database rejects one of its rows, and refuses every member of it', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    const context: AuditSinkContext = { databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 2000, statementTimeoutMs: 2000, queryTimeoutMs: 4000, newId: uuidv7, onConnectionError: () => undefined, batchWaitMs: 100, batchMaxRows: 64 };
    const store = createAuditStore(context);
    stores.push(store);
    const event = (result: string): AuditEvent => ({ actorId: '0190c1a0-0000-7000-8000-000000000001', actorRole: 'investigator', action: 'entity.load', result: result as AuditEvent['result'], sourceId: 'demo', traceId: `tr-${result}` });
    const outcomes = await Promise.all(['success', 'success', 'not-a-result', 'success'].map((result) => store.sink.record(event(result)).then(() => 'stored', (error: unknown) => (error as { code?: string }).code)));
    expect(outcomes).toEqual(['AUDIT_WRITE_FAILED', 'AUDIT_WRITE_FAILED', 'AUDIT_WRITE_FAILED', 'AUDIT_WRITE_FAILED']);
    expect(store.counters()).toMatchObject({ batches: 1, written: 0, refused: 4, outstanding: 0 });
    expect(await rows(database.ownerUrl, `SELECT 1 FROM audit_events WHERE action = 'entity.load'`)).toEqual([]);
    // the same four, with a valid row only, are stored by one statement
    await Promise.all(['success', 'denied'].map((result) => store.sink.record(event(result))));
    expect((await rows(database.ownerUrl, `SELECT result FROM audit_events WHERE action = 'entity.load' ORDER BY result`)).map((row) => row['result'])).toEqual(['denied', 'success']);
    expect(store.counters().batches).toBe(2);
  });
});

describe('a read of an entity answered over the real audit store', () => {
  async function appOver(store: AuditStore) {
    const [source] = mapping.sources;
    if (source === undefined) throw new Error('the mapping has no source');
    const seams = { ...communitySeams(), readAudit: store.sink };
    const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), async () => ({ status: 'rows' as const, rows: [{ n: plainNode(['Widget'], { widgetId: 'W-1' }, '4:s:W-1') }] })));
    const parts = testSourceGate(mapping, { executor, seams, referenceKeys: TEST_REFERENCE_KEYS });
    return buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, seams, referenceKeys: TEST_REFERENCE_KEYS });
  }

  it('is answered once its event is stored, and refused with no data when the store stops taking events', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    const store = storeFor(database);
    const app = await appOver(store);
    const entityEvents = () => rows(database.ownerUrl, `SELECT result FROM audit_events WHERE action = 'entity.load' ORDER BY at`);

    const answered = await app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' });
    expect(answered.statusCode).toBe(200);
    expect(answered.body).toContain('W-1');
    // the event was stored before the answer left, as a second connection sees it
    expect((await entityEvents()).map((row) => row['result'])).toEqual(['success']);

    await rows(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM ${database.appRole}`);
    const refused = await app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' });
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE', retryable: true } });
    expect(refused.body).not.toContain('W-1');
    expect(refused.body).not.toContain('Widget');
    expect((await entityEvents()).map((row) => row['result'])).toEqual(['success']);

    await rows(database.ownerUrl, `GRANT EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) TO ${database.appRole}`);
    expect((await app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' })).statusCode).toBe(200);
    expect((await entityEvents()).map((row) => row['result'])).toEqual(['success', 'success']);
    await app.close();
  });

  it('holds the answer while the commit acknowledgement is held, with the row already stored as a second connection sees it, and answers when it is released', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    const { store, hold } = holdingStore(database, 2000);
    const app = await appOver(store);
    const storedEvents = () => rows(database.ownerUrl, `SELECT action FROM audit_events`);
    const held = hold();
    let answered = false;
    const pending = app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' }).then((response) => ((answered = true), response));
    await vi.waitFor(() => expect(held.seen()).toBe(1));
    // committed on the server, not yet acknowledged to the writer: the read is not answered
    // the events of the read (the index read's and its own) share the statement that is held
    expect((await storedEvents()).length).toBeGreaterThanOrEqual(1);
    expect(answered).toBe(false);
    held.release();
    const response = await pending;
    expect(response.statusCode).toBe(200);
    expect(response.body).toContain('W-1');
    expect(store.counters()).toMatchObject({ refused: 0, outstanding: 0 });
    expect(store.counters().written).toBeGreaterThanOrEqual(2);
    await app.close();
  });

  it('writes the events of concurrent reads in one statement, holds every answer while the commit acknowledgement is held with all the rows stored as a second connection sees them, and answers them all when it is released', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    const { store, hold } = holdingStore(database, 4000, { waitMs: 50, maxRows: 64 });
    const app = await appOver(store);
    const stored = async () => Number((await rows(database.ownerUrl, `SELECT count(*) AS n FROM audit_events WHERE action <> 'audit.probe'`))[0]?.['n']);
    const held = hold();
    let answered = 0;
    const pending = Array.from({ length: 6 }, () => app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' }).then((response) => ((answered += 1), response)));
    await vi.waitFor(async () => expect(await stored()).toBeGreaterThanOrEqual(2));
    // the rows of the reads are committed, by fewer statements than rows, and no read is answered yet
    expect(held.seen()).toBeLessThan(await stored());
    expect(answered).toBe(0);
    held.release();
    const responses = await Promise.all(pending);
    expect(responses.map((response) => response.statusCode)).toEqual([200, 200, 200, 200, 200, 200]);
    expect(store.counters().batches).toBeLessThan(store.counters().written);
    expect(store.counters()).toMatchObject({ refused: 0, outstanding: 0 });
    await app.close();
  });

  it('refuses every read of a group with no data when the statement of the group fails, and stores no row of it', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    const store = storeFor(database);
    const app = await appOver(store);
    await rows(database.ownerUrl, `REVOKE EXECUTE ON FUNCTION public.audit_append(uuid, uuid, text, text, text, text, uuid, text, text, text, jsonb) FROM ${database.appRole}`);
    const responses = await Promise.all(Array.from({ length: 6 }, () => app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' })));
    for (const response of responses) {
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
      expect(response.body).not.toContain('W-1');
    }
    expect(Number((await rows(database.ownerUrl, `SELECT count(*) AS n FROM audit_events`))[0]?.['n'])).toBe(0);
    await app.close();
  });

  it('refuses the read, with no data, when the acknowledgement of a committed row comes after the deadline, and counts it as late: the row exists and the read was not answered', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    const { store, hold } = holdingStore(database, 300);
    const app = await appOver(store);
    const held = hold();
    const response = await app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' });
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(response.body).not.toContain('W-1');
    // the writes were committed on the server though their acknowledgement came too late: the rows exist, and the read was not answered
    const stored = (await rows(database.ownerUrl, `SELECT action FROM audit_events WHERE action <> 'audit.probe'`)).length;
    expect(stored).toBeGreaterThanOrEqual(1);
    const timedOut = store.counters().timedOut;
    expect(timedOut).toBeGreaterThanOrEqual(1);
    // every event of the read whose outcome is not known yet: the one that timed out and any that the end of the request cut short
    const unknown = store.counters().unknownCommit;
    expect(unknown).toBeGreaterThanOrEqual(timedOut);
    expect(store.counters().written).toBe(0);
    held.release();
    await vi.waitFor(() => expect(store.counters()).toMatchObject({ lateAcknowledged: unknown, unknownCommit: 0, outstanding: 0 }));
    await app.close();
  });
});
