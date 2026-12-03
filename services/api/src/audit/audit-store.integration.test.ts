import { cpSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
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
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditSinkContext } from '@neburyx/contracts';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { attempt, fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { uuidv7 } from '../identity/uuid.js';
import { createAuditStore, type AuditStore } from './store-sink.js';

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

/** The shipped community migrations without the one that adopts the audit table, as a database made by the build before it had them. */
function communityBeforeAuditStore(): string {
  const folder = mkdtempSync(join(tmpdir(), 'audit-core-'));
  folders.push(folder);
  cpSync(SHIPPED, folder, { recursive: true, filter: (source) => !source.includes(CORE_AUDIT_MIGRATION) });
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
const tableCount = async (url: string) => Number((await rows(url, `SELECT count(*) AS n FROM pg_class WHERE relname = 'audit_events' AND relkind = 'r'`))[0]?.['n']);
const eventCount = async (url: string, trace: string) => Number((await rows(url, 'SELECT count(*) AS n FROM audit_events WHERE trace_id = $1', [trace]))[0]?.['n']);

describe('the audit store in a Community install', () => {
  it('has the table, its indexes and append-only rights for the application login, with no preview loaded', async () => {
    const database = await postgres.newDatabase();
    await migrated(environment(database), SHIPPED);
    expect(await tableCount(database.ownerUrl)).toBe(1);
    expect(await traceIndexes(database.ownerUrl)).toBe(1);
    const insert = 'INSERT INTO audit_events (id, actor_id, actor_role, action, result, trace_id) VALUES ($1, $2, $3, $4, $5, $6)';
    expect(await attempt(database.appUrl, insert, [randomUUID(), randomUUID(), 'viewer', 'entity.load', 'success', 'tr-community'])).toBe('allowed');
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

  it('fails the probe for a table that is not there, and for a login that may not insert, and writes no row', async () => {
    const without = await postgres.newDatabase();
    await migrated(environment(without), communityBeforeAuditStore());
    expect(await tableCount(without.ownerUrl)).toBe(0);
    await expect(storeFor(without).probe()).rejects.toMatchObject({ cause_: 'missing-table' });

    const revoked = await postgres.newDatabase();
    await migrated(environment(revoked), SHIPPED);
    await rows(revoked.ownerUrl, `REVOKE INSERT ON audit_events FROM ${revoked.appRole}`);
    const store = storeFor(revoked);
    await expect(store.probe()).rejects.toMatchObject({ cause_: 'no-insert-right' });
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
    expect((await auditNames(database.ownerUrl)).map((row) => row['name'])).toEqual([CORE_AUDIT_MIGRATION]);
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
    await storeFor(database).sink.record({ actorId: randomUUID(), actorRole: 'viewer', action: 'entity.load', result: 'success', traceId: 'tr-existing-ee' });
    const before = await eeNames(database.ownerUrl);
    await migrated(previewOn(database), SHIPPED, { extensionLoader: loader });
    expect(await eventCount(database.ownerUrl, 'tr-existing-ee')).toBe(1);
    expect(await tableCount(database.ownerUrl)).toBe(1);
    expect(await traceIndexes(database.ownerUrl)).toBe(1);
    expect(await eeNames(database.ownerUrl)).toEqual(before);
    expect((await auditNames(database.ownerUrl)).map((row) => row['name'])).toEqual([CORE_AUDIT_MIGRATION]);
    expect(await attempt(database.appUrl, `UPDATE audit_events SET action = 'x'`)).toContain('permission denied');
    await expect(storeFor(database).probe()).resolves.toBeUndefined();
  });
});

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));
const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [], budgets: { requests_per_minute: 60 } })), 'neburyx.yaml');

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

    await rows(database.ownerUrl, `REVOKE INSERT ON audit_events FROM ${database.appRole}`);
    const refused = await app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' });
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE', retryable: true } });
    expect(refused.body).not.toContain('W-1');
    expect(refused.body).not.toContain('Widget');
    expect((await entityEvents()).map((row) => row['result'])).toEqual(['success']);

    await rows(database.ownerUrl, `GRANT INSERT ON audit_events TO ${database.appRole}`);
    expect((await app.inject({ method: 'GET', url: '/v1/entities/demo/widget/W-1' })).statusCode).toBe(200);
    expect((await entityEvents()).map((row) => row['result'])).toEqual(['success', 'success']);
    await app.close();
  });
});
