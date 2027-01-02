import { randomBytes } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRolePolicy } from '@neburyx/ee-policy';
import type pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { countTrail, listTrailChoices, listTrailEvents, listTrailMonths, liveInvestigations } from '../db/audit-view-repository.js';
import { createExportStore } from '../db/exports-repository.js';
import { createExportFileStore } from '../exports/store.js';
import { createCursorCodec } from '../gate/cursor/codec.js';
import { uuidv7 } from '../identity/uuid.js';
import type { Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { rows, runInProcess, testPool } from '../testing/database.js';
import { DECLARED, hiddenMapping, ruleDigestForTest } from '../testing/hidden-types-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { createExportService } from '../exports/export-service.js';
import { createAuditExport, createAuditFileCheck } from './admin-export.js';
import { createAuditView } from './admin-view.js';
import { createAuditStore, type AuditStore } from './store-sink.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const uid = (n: number): string => `0192f000-0000-7000-8000-${String(n).padStart(12, '0')}`;
const ADMIN = uid(1);
const OTHER = uid(2);
const TODAY = new Date().toISOString().slice(0, 10);
const mapping = hiddenMapping({ uri: 'neo4j+s://graph.example.test:7687' }, { mode: 'user_based' });
const PERSON: Principal = { ...LOCAL_IDENTITY.principal, id: ADMIN, displayName: 'Avery Admin', role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
const declaredTypesOf = (id: string) => ({ ...DECLARED(id), ruleDigestOf: ruleDigestForTest, confirmRules: () => Promise.resolve() });

let postgres: TestPostgres;
let database: TestDatabase;
let pool: pg.Pool;
let audit: AuditStore;
let directory: string;

const store = () => ({
  ...createExportStore(pool),
  listTrailEvents: (query: Parameters<typeof listTrailEvents>[1]) => listTrailEvents(pool, query),
  listTrailChoices: (range: Parameters<typeof listTrailChoices>[1], limit: number) => listTrailChoices(pool, range, limit),
  countTrail: (query: Parameters<typeof countTrail>[1]) => countTrail(pool, query),
  listTrailMonths: (query: Parameters<typeof listTrailMonths>[1]) => listTrailMonths(pool, query),
  liveInvestigations: (ids: readonly string[]) => liveInvestigations(pool, ids),
});

const common = () => ({ store: store(), mapping, declaredTypesOf, policy: createRolePolicy(), logger: { warn: () => undefined }, clock: Date.now });

function exportOf(sink: AuditStore['sink'] = audit.sink) {
  const create = createAuditExport({ ...common(), files: createExportFileStore(directory), audit: sink, delivery: sink, refusals: sink, retentionDays: () => Promise.resolve(7) });
  return (key: string = uuidv7(), request: Parameters<typeof create>[0]['request'] = { from: TODAY, to: TODAY }) => create({ principal: PERSON, traceId: 'trace', confirm: () => Promise.resolve(), key, fingerprint: 'same', request });
}

/** `count` events of a source, the granted one unless another is named, one microsecond apart. */
const seed = (count: number, sourceId = 'demo'): Promise<unknown> =>
  rows(
    database.ownerUrl,
    `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, source_id, trace_id)
     SELECT gen_random_uuid(), $1::timestamptz + n * interval '1 microsecond', $2::uuid, 'investigator', 'graph.expand', 'success', $4, 'trace' FROM generate_series(1, $3::int) AS n`,
    [`${TODAY}T00:00:01Z`, OTHER, count, sourceId],
  );

/** Two days of a past month, so that the events and their partition do not depend on the day the test runs. */
const FIRST_DAY = '2026-06-14';
const SECOND_DAY = '2026-06-15';
/** Every combination of two days, two actors, two actions and two results, each at a second of its own. */
const MIXED = [FIRST_DAY, SECOND_DAY]
  .flatMap((day) => [ADMIN, OTHER].flatMap((actorId) => ['graph.expand', 'graph.search'].flatMap((action) => (['success', 'denied'] as const).map((result) => ({ day, actorId, action, result })))))
  .map((event, index) => ({ ...event, at: `${event.day}T00:00:${String(index + 10)}.000Z` }));

const exportRows = async (): Promise<{ status: string; storage_key: string | null }[]> => (await rows(database.ownerUrl, 'SELECT status, storage_key FROM exports ORDER BY created_at')) as { status: string; storage_key: string | null }[];
const createdEvents = async () => rows(database.ownerUrl, `SELECT source_id, investigation_id, detail FROM audit_events WHERE action = 'audit.export.create'`);
const fileLines = async (): Promise<string[]> => {
  const [row] = await exportRows();
  return (await createExportFileStore(directory).read(row?.storage_key ?? ''))?.toString('utf8').split('\r\n').filter((line) => line !== '' && !line.includes('"# ')) ?? [];
};

beforeAll(async () => {
  postgres = await startPostgres();
  database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }, SHIPPED);
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  pool = testPool(database.appUrl);
  audit = createAuditStore({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined });
  for (const [id, name] of [[ADMIN, 'Avery Admin'], [OTHER, 'Sam Synthetic']]) await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, 'local', $2, $3, 'investigator')`, [id, id, name]);
  await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, synthetic, config_hash, identity_hash) VALUES ('demo', 'demo', 'neo4j', 'neo4j://example.test', 'neo4j', 'SECRET', true, 'c', 'i'), ('ungranted', 'ungranted', 'neo4j', 'neo4j://example.test', 'neo4j', 'SECRET', true, 'c', 'i')`);
});

beforeEach(async () => {
  directory = mkdtempSync(join(tmpdir(), 'nbx-audit-export-'));
  await rows(database.ownerUrl, 'DELETE FROM audit_events');
  await rows(database.ownerUrl, 'DELETE FROM exports');
  await rows(database.ownerUrl, 'DELETE FROM export_idempotency');
});

afterAll(async () => {
  await audit.close();
  await pool.end();
  await postgres.stop();
  rmSync(directory, { recursive: true, force: true });
});

describe('an export of the audit log against Postgres', () => {
  it('holds the events the list shows, in its order, and not its own', async () => {
    await seed(3);
    // one of each kind the list treats differently: a source with no grant, a sign-in, and an investigation that is deleted
    const deleted = uid(102);
    await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title, case_ref, deleted_at, purge_after) VALUES ($1, 'demo', 'i', $2, 'A title', 'CASE-DELETED', now(), now()) ON CONFLICT DO NOTHING`, [deleted, OTHER]);
    for (const [at, action, source, investigation] of [['00:00:02', 'graph.expand', 'ungranted', null], ['00:00:03', 'auth.signin', null, null], ['00:00:04', 'graph.expand', 'demo', deleted]]) {
      await rows(database.ownerUrl, `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, source_id, investigation_id, trace_id) VALUES (gen_random_uuid(), $1::timestamptz, $2, 'investigator', $3, 'success', $4, $5, 'trace')`, [`${TODAY}T${at}Z`, OTHER, action, source, investigation]);
    }
    const list = createAuditView({ ...common(), cursors: createCursorCodec({ key: randomBytes(32), clock: Date.now }), audit: { record: () => Promise.resolve() } });
    const page = await list({ principal: PERSON, traceId: 'trace', confirm: () => Promise.resolve(), from: TODAY, to: TODAY });
    const record = await exportOf()();
    const [columns, ...lines] = await fileLines();
    expect(columns).toContain('"Timestamp (UTC)"');
    expect(lines.map((line) => [line.split(',')[0], line.split(',')[4], line.split(',')[5]])).toEqual(page.items.map((item) => [`"${new Date(item.at).toISOString()}"`, `"${item.action}"`, `"${item.caseRef ?? ''}"`]));
    // the three of the source and the sign-in: the source with no grant and the deleted investigation are left out
    expect(page.items).toHaveLength(4);
    expect(lines.join()).not.toMatch(/ungranted|CASE-DELETED/);
    expect(record.record.status).toBe('ready');
    expect(await createdEvents()).toEqual([{ source_id: null, investigation_id: null, detail: { export: { format: 'csv', kind: 'audit-csv', from: TODAY, to: TODAY, rows: 4 } } }]);
  });

  it.each([
    ['one day of two', { from: FIRST_DAY, to: FIRST_DAY }],
    ['both days', { from: FIRST_DAY, to: SECOND_DAY }],
    ['one person', { from: FIRST_DAY, to: SECOND_DAY, actorId: OTHER }],
    ['one action', { from: FIRST_DAY, to: SECOND_DAY, action: 'graph.search' }],
    ['one result', { from: FIRST_DAY, to: SECOND_DAY, result: 'denied' as const }],
    ['a narrower range and every filter', { from: SECOND_DAY, to: SECOND_DAY, actorId: ADMIN, action: 'graph.expand', result: 'success' as const }],
  ])('holds the rows the list shows for the same range and filters: %s', async (_case, request) => {
    await rows(database.ownerUrl, "SELECT audit_create_partition('2026-06-01')");
    for (const { at, actorId, action, result } of MIXED) {
      await rows(database.ownerUrl, `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, source_id, trace_id) VALUES (gen_random_uuid(), $1::timestamptz, $2, 'investigator', $3, $4, 'demo', 'trace')`, [at, actorId, action, result]);
    }
    const asked: { from: string; to: string; actorId?: string; action?: string; result?: 'success' | 'denied' } = request;
    const expected = MIXED.filter((event) => event.day >= asked.from && event.day <= asked.to && (asked.actorId ?? event.actorId) === event.actorId && (asked.action ?? event.action) === event.action && (asked.result ?? event.result) === event.result)
      .map((event) => event.at)
      .reverse();
    const list = createAuditView({ ...common(), cursors: createCursorCodec({ key: randomBytes(32), clock: Date.now }), audit: { record: () => Promise.resolve() } });

    const page = await list({ principal: PERSON, traceId: 'trace', confirm: () => Promise.resolve(), ...asked });
    await exportOf()(uuidv7(), asked);
    const [, ...lines] = await fileLines();

    expect(page.items.map((item) => new Date(item.at).toISOString())).toEqual(expected);
    expect(lines.map((line) => line.split(',')[0])).toEqual(expected.map((at) => `"${at}"`));
  });

  it('makes one export of two calls with one key at once, and lists the event of a repeat', async () => {
    await seed(1);
    const run = exportOf();
    const both = await Promise.allSettled([run('audit-export-key-1'), run('audit-export-key-1')]);
    expect(both.filter((each) => each.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    for (const each of both) if (each.status === 'rejected') expect(each.reason).toMatchObject({ code: 'CONFLICT' });
    expect(await exportRows()).toHaveLength(1);
    expect((await run('audit-export-key-1')).replayed).toBe(true);
    const list = createAuditView({ ...common(), cursors: createCursorCodec({ key: randomBytes(32), clock: Date.now }), audit: { record: () => Promise.resolve() } });
    const actions = async () => (await list({ principal: PERSON, traceId: 'trace', confirm: () => Promise.resolve(), from: TODAY, to: TODAY })).items.map((item) => item.action);
    expect(await actions()).toContain('request.replay');
    // a repeat with no source of another route would tell that a source is no longer configured
    await rows(database.ownerUrl, `UPDATE audit_events SET resource_type = 'pattern.saved_run' WHERE action = 'request.replay'`);
    expect(await actions()).not.toContain('request.replay');
  });

  it('still hands out a file after a late event and a rename, and removes the row 30 days after its expiry', async () => {
    await seed(1);
    const { record } = await exportOf()();
    await seed(1);
    await rows(database.ownerUrl, `UPDATE users SET display_name = 'Renamed' WHERE id = $1`, [OTHER]);
    const exports = createExportStore(pool);
    const row = (await exports.readExport(record.id, ADMIN))?.row;
    const check = createAuditFileCheck({ ...common(), store: store() });
    expect(row === undefined ? 'no row' : await check(PERSON, row)).toBeUndefined();
    await rows(database.ownerUrl, `UPDATE exports SET created_at = now() - interval '40 days', expires_at = now() - interval '29 days'`);
    await exports.expireExport(record.id);
    expect(await exports.deleteOldAuditExports()).toBe(0);
    await rows(database.ownerUrl, `UPDATE exports SET expires_at = now() - interval '31 days'`);
    expect(await exports.deleteOldAuditExports()).toBe(1);
    expect(await exportRows()).toEqual([]);
  });

  it('keeps no ready export when the database refuses its event', async () => {
    await seed(1);
    await rows(database.ownerUrl, `ALTER TABLE audit_events ADD CONSTRAINT refuse_export CHECK (action <> 'audit.export.create') NOT VALID`);
    try {
      await expect(exportOf()()).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    } finally {
      await rows(database.ownerUrl, 'ALTER TABLE audit_events DROP CONSTRAINT refuse_export');
    }
    expect(await exportRows()).toEqual([{ status: 'failed', storage_key: null }]);
    expect(await createdEvents()).toEqual([]);
  });

  it('sends no byte of a download when the database refuses its event', async () => {
    await seed(1);
    const { record } = await exportOf()();
    const files = createExportFileStore(directory);
    // the download of an audit export uses the store, the files, the two sinks and the check of the file, and nothing that reads a source
    const service = createExportService({ retentionDays: () => Promise.resolve(7), store: createExportStore(pool), files, mapping, audit: audit.sink, refusalAudit: audit.sink, auditFiles: createAuditFileCheck({ ...common(), store: store() }), logger: { warn: () => undefined } } as unknown as Parameters<typeof createExportService>[0]);
    const download = () => service.download({ traceId: 'trace', principal: PERSON, id: record.id });
    await rows(database.ownerUrl, `ALTER TABLE audit_events ADD CONSTRAINT refuse_download CHECK (action <> 'audit.export.download') NOT VALID`);
    try {
      await expect(download()).rejects.toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
    } finally {
      await rows(database.ownerUrl, 'ALTER TABLE audit_events DROP CONSTRAINT refuse_download');
    }
    expect((await download()).bytes.length).toBeGreaterThan(0);
  });

  it('names both accounts of a transfer in the file', async () => {
    await rows(
      database.ownerUrl,
      `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, resource_type, resource_ref, trace_id, detail)
       VALUES (gen_random_uuid(), $1::timestamptz, $2::uuid, 'administrator', 'user.investigations.transfer', 'success', 'user', $3, 'trace', $4::jsonb)`,
      [`${TODAY}T00:00:01Z`, ADMIN, OTHER, JSON.stringify({ ownerTransfer: { from: OTHER, to: ADMIN } })],
    );

    await exportOf()();

    const [source] = await rows(database.ownerUrl, 'SELECT display_name FROM users WHERE id = $1', [OTHER]);
    const [, line] = await fileLines();
    expect(line).toContain(`"User","${String(source?.['display_name'])} → Avery Admin"`);
  });

  it('writes a file of exactly the limit and refuses one event more', async () => {
    await seed(10_000);
    // events of a source without a grant are no part of the selection, so they use up none of the limit
    await seed(5, 'ungranted');
    const started = performance.now();
    await exportOf()();
    // eslint-disable-next-line no-console -- the measured time is recorded from the test output
    console.info(`export of 10,000 events: ${Math.round(performance.now() - started)} ms`);
    expect(await fileLines()).toHaveLength(10_001);
    await seed(1);
    await expect(exportOf()()).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-too-large', maxEvents: 10_000 } });
    expect(await exportRows()).toHaveLength(1);
  }, 120_000);
});
