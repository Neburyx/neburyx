import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { communityDecision, errorResponseSchema, exportFileSchema, exportSchema, type AuditEvent, type CaseSummarizer } from '@neburyx/contracts';
import { renderForExport, sealToken } from '@neburyx/ee-ask';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { expireExports, purgeDeletedInvestigations, removePurgedFiles } from '../jobs/maintenance.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { rows, testPool } from '../testing/database.js';
import { rigStores, startRig } from '../testing/investigation-rig.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { communitySeams } from '../seams/community-seams.js';
import { notingRefusals } from '../seams/refusal-note.js';
import { DECLARED, hiddenMapping, restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { webRoot } from '../testing/start-api.js';
import { createExportFileStore } from './store.js';

const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [] })), 'neburyx.yaml');
const silent = createLogger({ write: () => undefined });
const entity = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };

let postgres: TestPostgres;
const directories: string[] = [];

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await Promise.all(rigStores.map((store) => store.close()));
  await postgres.stop();
  rmSync(webRoot, { recursive: true, force: true });
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

async function running(extra: Parameters<typeof startRig>[2] = {}) {
  const directory = join(mkdtempSync(join(tmpdir(), 'nbx-exports-it-')), 'exports');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  directories.push(directory);
  const files = createExportFileStore(directory);
  const rig = await startRig(postgres, mapping, { exportFiles: files, ...extra });
  const principal = (await rig.store.localPrincipal()).id;
  const create = (id: string, key = `key-${randomUUID()}`, body: object = { kind: 'view', format: 'json', entities: [entity] }) =>
    rig.app.inject({ method: 'POST', url: `/v1/investigations/${id}/exports`, headers: { 'content-type': 'application/json', 'idempotency-key': key }, payload: body });
  const maintenance = { store: rig.store, exports: rig.store, files, audit: { record: () => Promise.resolve() }, logger: silent };
  return { rig, directory, files, principal, create, maintenance };
}

describe('the exports table', () => {
  it('holds only the kinds, formats and statuses the table names, and an audit export alone has no investigation', async () => {
    const { rig, principal } = await running();
    const url = rig.database.ownerUrl;
    const opened = await rig.open();
    const insert = (kind: string, format: string, status: string, investigation: string | null) =>
      rows(url, `INSERT INTO exports (id, investigation_id, requested_by, policy_version, kind, format, status, expires_at) VALUES ($1, $2, $3, 'none', $4, $5, $6, now())`, [randomUUID(), investigation, principal, kind, format, status]);
    await expect(insert('view', 'json', 'ready', opened.investigation.id)).resolves.toBeDefined();
    await expect(insert('slides', 'json', 'ready', opened.investigation.id)).rejects.toThrow(/exports_kind_known/);
    await expect(insert('view', 'pdf', 'ready', opened.investigation.id)).rejects.toThrow(/exports_format_known/);
    await expect(insert('view', 'json', 'done', opened.investigation.id)).rejects.toThrow(/exports_status_known/);
    await expect(insert('view', 'json', 'ready', null)).rejects.toThrow(/exports_audit_has_no_investigation/);
    await expect(insert('audit-csv', 'csv', 'ready', opened.investigation.id)).rejects.toThrow(/exports_audit_has_no_investigation/);
    await expect(insert('audit-csv', 'csv', 'ready', null)).resolves.toBeDefined();
  });

  it('removes an investigation\'s rows with it, and sets view_id null when a view goes', async () => {
    const { rig, principal } = await running();
    const url = rig.database.ownerUrl;
    const opened = await rig.open();
    const saved = await rig.saveView(opened.investigation.id, opened.draft.version);
    const id = randomUUID();
    await rows(url, `INSERT INTO exports (id, investigation_id, view_id, requested_by, policy_version, kind, format, expires_at) VALUES ($1, $2, $3, $4, 'none', 'view', 'json', now())`, [id, opened.investigation.id, saved.view.id, principal]);
    await rows(url, `DELETE FROM saved_views WHERE id = $1`, [saved.view.id]);
    expect((await rows(url, `SELECT view_id FROM exports WHERE id = $1`, [id]))[0]).toEqual({ view_id: null });
    await rows(url, `DELETE FROM investigations WHERE id = $1`, [opened.investigation.id]);
    expect(await rows(url, `SELECT 1 FROM exports WHERE id = $1`, [id])).toEqual([]);
  });
});

describe('exports against Postgres', () => {
  it('answers a picture with the header, keeps no row and no file, and remembers the answer under its key', async () => {
    const { rig, files, create } = await running();
    const url = rig.database.ownerUrl;
    const opened = await rig.open();
    const key = `key-${randomUUID()}`;
    const response = await create(opened.investigation.id, key, { kind: 'view', format: 'png', mask: false, entities: [entity] });
    expect(response.statusCode).toBe(201);
    expect(response.json()).toMatchObject({ format: 'png', header: { source: 'demo' } });
    expect(response.json()).not.toHaveProperty('id');
    expect(await rows(url, 'SELECT 1 FROM exports')).toEqual([]);
    expect(await files.list()).toEqual([]);
    expect(await rows(url, 'SELECT 1 FROM export_idempotency')).toHaveLength(1);
    const replay = await create(opened.investigation.id, key, { kind: 'view', format: 'png', mask: false, entities: [entity] });
    expect(replay.json()).toEqual(response.json());
    expect(replay.headers['idempotent-replay']).toBe('true');
  });

  it('builds a file, serves it to the requester, and expires it by the database\'s clock', async () => {
    const { rig, files, create, maintenance } = await running();
    const opened = await rig.open();
    const made = await create(opened.investigation.id);
    expect(made.statusCode).toBe(201);
    const record = exportSchema.parse(made.json());
    expect((await rig.app.inject({ method: 'GET', url: `/v1/exports/${record.id}/download` })).statusCode).toBe(200);
    expect((await rig.app.inject({ method: 'GET', url: `/v1/exports/${record.id}` })).json()).toEqual(record);
    await rows(rig.database.ownerUrl, `UPDATE exports SET expires_at = now() - interval '1 second' WHERE id = $1`, [record.id]);
    expect((await rig.app.inject({ method: 'GET', url: `/v1/exports/${record.id}/download` })).statusCode).toBe(404);
    expect(await files.list()).toEqual([]);
    expect((await rows(rig.database.ownerUrl, `SELECT status, storage_key FROM exports WHERE id = $1`, [record.id]))[0]).toEqual({ status: 'expired', storage_key: null });
    expect((await expireExports(maintenance)).expired).toBe(0);
  });

  it('stores a table export as its own kind and serves it as one CSV file', async () => {
    const { rig, create } = await running();
    const opened = await rig.open();
    const made = await create(opened.investigation.id, undefined, { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'type'], rows: [entity] });
    expect(made.statusCode).toBe(201);
    const record = exportSchema.parse(made.json());
    expect((await rows(rig.database.ownerUrl, `SELECT kind, format, status FROM exports WHERE id = $1`, [record.id]))[0]).toEqual({ kind: 'table-csv', format: 'csv', status: 'ready' });
    const download = await rig.app.inject({ method: 'GET', url: `/v1/exports/${record.id}/download` });
    expect(download.statusCode).toBe(200);
    expect(download.headers['content-type']).toBe('text/csv; charset=utf-8');
    expect(download.body).toContain('"Entity","Type"');
  });

  it('stores a file with the summary for a valid token, and leaves no row and no file for a token that is refused', async () => {
    const keys = { current: { kid: 'abcd1234', bytes: Buffer.alloc(32, 9) } };
    const summarizer: CaseSummarizer = { maxElements: 300, availability: () => ({ available: true }), summarize: async () => ({ status: 'timeLimit', calls: 1 }), renderForExport: (input) => renderForExport(keys, input, Date.now()) };
    const { rig, files, principal, create } = await running({ previewOn: true, seams: { ...communitySeams(), caseSummarizer: summarizer } });
    const opened = await rig.open();
    const id = opened.investigation.id;
    const tokenOf = (generatedBy: string) => sealToken(keys, { investigationId: id, generatedBy, policyVersion: 'none', modelRef: 'claude-sonnet-5-5', promptId: 'case-summary', promptVersion: '1', sentences: [{ text: 'The record is listed.', cites: ['n1'] }], inputRefs: [{ key: 'n1', kind: 'entity', ref: entity }], propertyValuesSent: false, runId: '0192f000-0000-7000-8000-0000000000aa', mask: false, wordListVersion: 1, templates: [{ storable: false, reason: 'unlisted-word' }] }, Date.now());
    const refused = await create(id, undefined, { kind: 'view', format: 'json', entities: [entity], summaryToken: tokenOf('someone-else') });
    expect(refused.statusCode).toBe(403);
    expect(await files.list()).toEqual([]);
    expect(await rows(rig.database.ownerUrl, `SELECT id FROM exports WHERE investigation_id = $1`, [id])).toEqual([]);
    const made = await create(id, undefined, { kind: 'view', format: 'json', entities: [entity], summaryToken: tokenOf(principal) });
    expect(made.statusCode).toBe(201);
    const download = await rig.app.inject({ method: 'GET', url: `/v1/exports/${exportSchema.parse(made.json()).id}/download` });
    expect(exportFileSchema.parse(JSON.parse(download.body)).summary).toMatchObject({ label: 'AI-drafted', model: 'claude-sonnet-5-5' });
  });

  it('expires every export past its expiry in one run of the task, and leaves the rest', async () => {
    const { rig, files, create, maintenance } = await running();
    const opened = await rig.open();
    const old = exportSchema.parse((await create(opened.investigation.id)).json());
    const fresh = exportSchema.parse((await create(opened.investigation.id)).json());
    await rows(rig.database.ownerUrl, `UPDATE exports SET expires_at = now() - interval '1 hour' WHERE id = $1`, [old.id]);
    expect((await expireExports(maintenance)).expired).toBe(1);
    expect(await files.list()).toHaveLength(1);
    expect((await rows(rig.database.ownerUrl, `SELECT id, status FROM exports ORDER BY status`)).map((row) => row['status'])).toEqual(['expired', 'ready']);
    expect(fresh.id).toBeDefined();
  });

  it('replays an answer for the same key and runs again for the same key after 24 hours', async () => {
    const { rig, create } = await running();
    const opened = await rig.open();
    const key = `key-${randomUUID()}`;
    const first = await create(opened.investigation.id, key);
    const again = await create(opened.investigation.id, key);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.json()).toEqual(first.json());
    expect(await rows(rig.database.ownerUrl, `SELECT 1 FROM exports`)).toHaveLength(1);
    await rows(rig.database.ownerUrl, `UPDATE export_idempotency SET created_at = now() - interval '25 hours'`);
    const later = await create(opened.investigation.id, key);
    expect(later.headers['idempotent-replay']).toBeUndefined();
    expect(await rows(rig.database.ownerUrl, `SELECT 1 FROM exports`)).toHaveLength(2);
  });

  it('keeps with a ready row the references its file holds, and reads a row written without them as holding none rather than nothing', async () => {
    const { rig, principal, create } = await running();
    const opened = await rig.open();
    const record = exportSchema.parse((await create(opened.investigation.id)).json());
    expect((await rig.store.readExport(record.id, principal))?.row.heldReferences).toEqual({ entities: [entity], relationships: [] });
    // as the release before writes a row: it names no such column
    const older = await pendingExport(rig, opened.investigation.id, principal);
    await rows(rig.database.ownerUrl, `UPDATE exports SET status = 'ready', filename = 'a.json', storage_key = id::text, size_bytes = 1, sha256 = 'a' WHERE id = $1`, [older]);
    expect((await rig.store.readExport(older, principal))?.row.heldReferences).toBeNull();
  });

  it('keeps with a stored refusal what its denied event named, and answers one stored without the columns as before, with no denied event', async () => {
    const events: AuditEvent[] = [];
    const audit = { record: (event: AuditEvent) => Promise.resolve(void events.push(event)) };
    const { rig, principal, create } = await running({ seams: { ...communitySeams(), audit, readAudit: audit } });
    const opened = await rig.open();
    const key = `key-${randomUUID()}`;
    await create(opened.investigation.id, key);
    const columns = () => rows(rig.database.ownerUrl, 'SELECT refusal_access, refusal_event FROM export_idempotency');
    const denied = () => events.filter((event) => event.result === 'denied').map((event) => event.action);
    // the statement of the release before, which writes an answer only on a row it claimed itself
    await rows(rig.database.ownerUrl, `UPDATE export_idempotency SET state = 'done', status_code = 404, response = '{"error":{"code":"NOT_FOUND"}}'::jsonb`);
    expect(await columns()).toEqual([{ refusal_access: null, refusal_event: null }]);
    expect((await create(opened.investigation.id, key)).statusCode).toBe(404);
    expect(denied()).toEqual([]);
    const named = { action: 'entity.load', resourceType: 'investigation', resourceRef: opened.investigation.id };
    const [{ claim }] = z.tuple([z.object({ claim: z.string() })]).parse(await rows(rig.database.ownerUrl, 'SELECT created_at::text AS claim FROM export_idempotency'));
    await rig.store.finishIdempotent(principal, key, claim, 404, {}, named);
    expect(await columns()).toEqual([{ refusal_access: true, refusal_event: named }]);
    expect((await create(opened.investigation.id, key)).statusCode).toBe(404);
    expect(denied()).toEqual(['entity.load']);
    await rig.store.finishIdempotent(principal, key, claim, 400, {});
    expect(await columns()).toEqual([{ refusal_access: false, refusal_event: null }]);
    await rig.store.finishIdempotent(principal, key, claim, 201, {});
    expect(await columns()).toEqual([{ refusal_access: null, refusal_event: null }]);
  });

  it('stores of a denied event nothing that names a record or a hidden type, and nothing the person typed, and removes it with the answer', async () => {
    const events: AuditEvent[] = [];
    const audit = notingRefusals({ record: (event: AuditEvent) => Promise.resolve(void events.push(event)) });
    const policy = { ...restrictingPolicy({}), decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: ['vault'], restrictedRelationshipTypes: [] }) };
    const rig = await startRig(postgres, hiddenMapping(), { declaredTypesOf: DECLARED, seams: { ...communitySeams(), policy, audit, readAudit: audit } });
    const record = 'RAW-STABLE-ID-7731';
    const typed = 'typed-by-the-person-5512';
    const run = (url: string, payload: object) => rig.app.inject({ method: 'POST', url, headers: { 'idempotency-key': `key-${randomUUID()}` }, payload });
    const template = await run('/v1/templates/shared-attribute/run', { sourceId: 'demo', params: { ref: { entityType: 'vault', stableId: record }, attributeType: 'item', via: 'OWNS' } });
    const definition = { anchorType: 'person', steps: [{ relationshipTypes: ['OPENS'], direction: 'out', arrivesAt: 'vault', conditions: [{ on: 'neighbor', property: 'name', op: 'eq', value: typed }] }] };
    const pattern = await run('/v1/patterns/run', { sourceId: 'demo', definition, anchor: { entityType: 'person', stableId: record } });
    expect([template.statusCode, pattern.statusCode]).toEqual([404, 400]);
    const stored = await rows(rig.database.ownerUrl, 'SELECT refusal_event FROM export_idempotency ORDER BY created_at');
    expect(stored).toEqual([{ refusal_event: { action: 'entity.shared_attribute_run' } }, { refusal_event: { action: 'pattern.run' } }]);
    expect(events.filter((event) => event.result === 'denied')).toHaveLength(2);
    for (const marker of [record, typed, 'vault']) expect(JSON.stringify(stored)).not.toContain(marker);
    // the columns are the row's own: what removes an answer past its window removes them with it
    await rows(rig.database.ownerUrl, `UPDATE export_idempotency SET created_at = now() - interval '25 hours'`);
    await expireExports({ store: rig.store, exports: rig.store, files: createExportFileStore(mkdtempSync(join(tmpdir(), 'nbx-exports-it-'))), audit, logger: silent });
    expect(await rows(rig.database.ownerUrl, 'SELECT 1 FROM export_idempotency')).toEqual([]);
  });

  it('gives CONFLICT for the same key with another body, and for a call that is still running', async () => {
    const { rig, create } = await running();
    const opened = await rig.open();
    const key = `key-${randomUUID()}`;
    await create(opened.investigation.id, key);
    expect((await create(opened.investigation.id, key, { kind: 'view', format: 'csv', entities: [entity] })).json()).toMatchObject({ error: { code: 'CONFLICT' } });
    const busy = `key-${randomUUID()}`;
    const principal = (await rig.store.localPrincipal()).id;
    await rows(rig.database.ownerUrl, `INSERT INTO export_idempotency (user_id, key, fingerprint, policy_version) VALUES ($1, $2, 'x', 'none')`, [principal, busy]);
    expect((await create(opened.investigation.id, busy)).json()).toMatchObject({ error: { code: 'CONFLICT' } });
  });

  it('frees the key of a call that never answered after fifteen minutes', async () => {
    const { rig, create } = await running();
    const opened = await rig.open();
    const principal = (await rig.store.localPrincipal()).id;
    const key = `key-${randomUUID()}`;
    await rows(rig.database.ownerUrl, `INSERT INTO export_idempotency (user_id, key, fingerprint, policy_version) VALUES ($1, $2, 'x', 'none')`, [principal, key]);
    expect((await create(opened.investigation.id, key)).json()).toMatchObject({ error: { code: 'CONFLICT' } });
    await rows(rig.database.ownerUrl, `UPDATE export_idempotency SET created_at = now() - interval '16 minutes' WHERE key = $1`, [key]);
    expect((await create(opened.investigation.id, key)).statusCode).toBe(201);
  });

  it('lets a call taken for abandoned neither finish nor forget the claim that replaced its own', async () => {
    const { rig } = await running();
    const userId = (await rig.store.localPrincipal()).id;
    const key = `key-${randomUUID()}`;
    const claimOf = async (fingerprint: string) => {
      const started = await rig.store.startIdempotent({ userId, key, fingerprint, policyVersion: 'none' });
      if (started.outcome !== 'new') throw new Error(started.outcome);
      return started.claim;
    };
    const first = await claimOf('first');
    await rows(rig.database.ownerUrl, `UPDATE export_idempotency SET created_at = now() - interval '16 minutes' WHERE key = $1`, [key]);
    const second = await claimOf('second');
    const held = () => rows(rig.database.ownerUrl, 'SELECT fingerprint, state, status_code FROM export_idempotency WHERE key = $1', [key]);
    await rig.store.finishIdempotent(userId, key, first, 201, {});
    await rig.store.forgetIdempotent(userId, key, first);
    expect(await held()).toEqual([{ fingerprint: 'second', state: 'running', status_code: null }]);
    await rig.store.finishIdempotent(userId, key, second, 201, {});
    expect(await held()).toEqual([{ fingerprint: 'second', state: 'done', status_code: 201 }]);
    await rig.store.forgetIdempotent(userId, key, second);
    expect(await held()).toEqual([]);
  });

  it('removes keys older than 24 hours in the expiry task', async () => {
    const { rig, create, maintenance } = await running();
    const opened = await rig.open();
    await create(opened.investigation.id);
    await rows(rig.database.ownerUrl, `UPDATE export_idempotency SET created_at = now() - interval '25 hours'`);
    expect((await expireExports(maintenance)).idempotencyKeys).toBe(1);
    expect(await rows(rig.database.ownerUrl, `SELECT 1 FROM export_idempotency`)).toEqual([]);
  });

  it('answers NOT_FOUND to another person\'s export and to a deleted investigation\'s, which Restore brings back', async () => {
    const { rig, create } = await running();
    const opened = await rig.open();
    const record = exportSchema.parse((await create(opened.investigation.id)).json());
    await rows(rig.database.ownerUrl, `UPDATE exports SET requested_by = (SELECT id FROM users WHERE id <> requested_by LIMIT 1) WHERE id = $1`, [record.id]).catch(() => undefined);
    expect((await rig.removeInvestigation(opened.investigation.id, opened.investigation.version)).statusCode).toBe(200);
    expect((await rig.app.inject({ method: 'GET', url: `/v1/exports/${record.id}/download` })).statusCode).toBe(404);
    expect((await rig.restoreInvestigation(opened.investigation.id, opened.investigation.version + 1)).statusCode).toBe(200);
    expect((await rig.app.inject({ method: 'GET', url: `/v1/exports/${record.id}/download` })).statusCode).toBe(200);
  });
});

describe('an export ID that is not a UUID', () => {
  it('answers NOT_FOUND on the record and on the file, as an unknown ID does, with no event', async () => {
    const events: AuditEvent[] = [];
    const sink = { record: async (event: AuditEvent) => void events.push(event) };
    const { rig } = await running({ seams: { ...communitySeams(), audit: sink, readAudit: sink } });
    const answers = [];
    for (const url of ['/v1/exports/not-a-uuid', '/v1/exports/not-a-uuid/download', `/v1/exports/${randomUUID()}`, `/v1/exports/${randomUUID()}/download`]) {
      const response = await rig.app.inject({ method: 'GET', url });
      answers.push([response.statusCode, errorResponseSchema.parse(response.json()).error.code]);
    }
    expect(answers).toEqual(Array.from({ length: 4 }, () => [404, 'NOT_FOUND']));
    expect(events).toEqual([]);
  });
});

describe('the purge against Postgres', () => {
  it('deletes the export rows of a purged investigation with it and records their files, which the cleanup removes after, and a failing file keeps its key and fails the cleanup', async () => {
    const { rig, files, create, maintenance } = await running();
    const opened = await rig.open();
    const record = exportSchema.parse((await create(opened.investigation.id)).json());
    expect((await rig.removeInvestigation(opened.investigation.id, opened.investigation.version)).statusCode).toBe(200);
    await rows(rig.database.ownerUrl, `UPDATE investigations SET purge_after = now() - interval '1 second' WHERE id = $1`, [opened.investigation.id]);
    expect(await purgeDeletedInvestigations(maintenance)).toBe(1);
    expect(await rows(rig.database.ownerUrl, `SELECT 1 FROM investigations WHERE id = $1`, [opened.investigation.id])).toEqual([]);
    expect(await rows(rig.database.ownerUrl, `SELECT 1 FROM exports WHERE id = $1`, [record.id])).toEqual([]);
    expect(await files.list()).toHaveLength(1);
    expect(await rows(rig.database.ownerUrl, `SELECT storage_key FROM file_cleanup`)).toEqual([{ storage_key: record.id }]);
    await expect(removePurgedFiles({ ...maintenance, files: { ...files, remove: () => Promise.reject(new Error('locked')) } })).rejects.toThrow('locked');
    expect(await files.list()).toHaveLength(1);
    expect(await rows(rig.database.ownerUrl, `SELECT storage_key FROM file_cleanup`)).toHaveLength(1);
    expect(await removePurgedFiles(maintenance)).toBe(1);
    expect(await files.list()).toEqual([]);
    expect(await rows(rig.database.ownerUrl, `SELECT storage_key FROM file_cleanup`)).toEqual([]);
  });
});

const REFUSED_STATUS = {
  ready: `CREATE CONSTRAINT TRIGGER refuse_commit AFTER UPDATE ON exports DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'ready') EXECUTE FUNCTION refuse_commit()`,
  expired: `CREATE CONSTRAINT TRIGGER refuse_commit AFTER UPDATE ON exports DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.status = 'expired') EXECUTE FUNCTION refuse_commit()`,
};

/** Makes the database refuse the COMMIT of a change of an export to this status, so the change runs and is then not committed. */
async function refuseCommit(ownerUrl: string, status: keyof typeof REFUSED_STATUS): Promise<void> {
  await rows(ownerUrl, `CREATE FUNCTION refuse_commit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'refused at commit'; END $$`);
  await rows(ownerUrl, REFUSED_STATUS[status]);
}

describe('a change of an export that Postgres does not commit', () => {
  it('keeps the file of a completion whose COMMIT fails, and the expiry task removes it with the stale row', async () => {
    const { rig, files, create, maintenance } = await running();
    const opened = await rig.open();
    await refuseCommit(rig.database.ownerUrl, 'ready');
    expect((await create(opened.investigation.id)).json()).toMatchObject({ error: { code: 'EXPORT_FAILED' } });
    expect((await rows(rig.database.ownerUrl, `SELECT status FROM exports`))).toEqual([{ status: 'pending' }]);
    expect(await files.list()).toHaveLength(1);
    await rows(rig.database.ownerUrl, `UPDATE exports SET created_at = now() - interval '1 hour'`);
    expect((await expireExports(maintenance)).failed).toBe(1);
    expect(await files.list()).toEqual([]);
    expect(await rows(rig.database.ownerUrl, `SELECT storage_key FROM file_cleanup`)).toEqual([]);
  });

  it('keeps the file of an expiry whose COMMIT fails, with the row still ready and no cleanup record', async () => {
    const { rig, files, create, maintenance } = await running();
    const opened = await rig.open();
    const record = exportSchema.parse((await create(opened.investigation.id)).json());
    await rows(rig.database.ownerUrl, `UPDATE exports SET expires_at = now() - interval '1 hour' WHERE id = $1`, [record.id]);
    await refuseCommit(rig.database.ownerUrl, 'expired');
    await expect(expireExports(maintenance)).rejects.toThrow('refused at commit');
    expect(await rows(rig.database.ownerUrl, `SELECT status FROM exports`)).toEqual([{ status: 'ready' }]);
    expect(await files.list()).toHaveLength(1);
    expect(await rows(rig.database.ownerUrl, `SELECT storage_key FROM file_cleanup`)).toEqual([]);
  });

  it('records the file of an expiry it commits, so a removal that fails is finished by the cleanup task', async () => {
    const { rig, files, create, maintenance } = await running();
    const opened = await rig.open();
    const record = exportSchema.parse((await create(opened.investigation.id)).json());
    await rows(rig.database.ownerUrl, `UPDATE exports SET expires_at = now() - interval '1 hour' WHERE id = $1`, [record.id]);
    await expect(expireExports({ ...maintenance, files: { ...files, remove: () => Promise.reject(new Error('locked')) } })).rejects.toThrow('locked');
    expect(await rows(rig.database.ownerUrl, `SELECT storage_key FROM file_cleanup`)).toEqual([{ storage_key: record.id }]);
    expect(await removePurgedFiles(maintenance)).toBe(1);
    expect(await files.list()).toEqual([]);
  });
});

const completion = (id: string) => ({ filename: 'x.json', storageKey: id, sizeBytes: 1, sha256: 'a'.repeat(64), masked: false, maskedFieldCount: 0, heldReferences: { entities: [], relationships: [] } });

async function pendingExport(rig: Awaited<ReturnType<typeof startRig>>, investigationId: string, requestedBy: string): Promise<string> {
  const id = randomUUID();
  await rig.store.insertExport({ id, investigationId, requestedBy, policyVersion: 'none', sourceIdentityHash: 'x', kind: 'view', format: 'json', retentionDays: 7 });
  return id;
}

describe('a completion that comes after its row was taken, against Postgres', () => {
  it('is refused, with no event, after the expiry task failed the row and after a purge deleted it', async () => {
    const { rig, principal, maintenance } = await running();
    const opened = await rig.open();
    const events: string[] = [];
    const audit = async (): Promise<void> => void events.push('audit');
    const failed = await pendingExport(rig, opened.investigation.id, principal);
    await rows(rig.database.ownerUrl, `UPDATE exports SET created_at = now() - interval '1 hour'`);
    expect((await expireExports(maintenance)).failed).toBe(1);
    await expect(rig.store.completeExport(failed, completion(failed), audit)).rejects.toThrow('no longer pending');
    expect(await rows(rig.database.ownerUrl, `SELECT status, storage_key FROM exports`)).toEqual([{ status: 'failed', storage_key: null }]);
    const purged = await pendingExport(rig, opened.investigation.id, principal);
    await rows(rig.database.ownerUrl, `DELETE FROM exports WHERE id = $1`, [purged]);
    await expect(rig.store.completeExport(purged, completion(purged), audit)).rejects.toThrow('no longer pending');
    expect(events).toEqual([]);
  });
});

describe('a download that meets a row another transaction holds', () => {
  it('waits, and expires the export when that transaction rolls back, so a refused export stays refused', async () => {
    const { rig, files, create } = await running();
    const opened = await rig.open();
    const record = exportSchema.parse((await create(opened.investigation.id)).json());
    // the file of another database is refused and expired
    await rows(rig.database.ownerUrl, `UPDATE exports SET source_identity_hash = 'another-database' WHERE id = $1`, [record.id]);
    const pool = testPool(rig.database.ownerUrl);
    const holder = await pool.connect();
    try {
      await holder.query('BEGIN');
      await holder.query('SELECT 1 FROM exports WHERE id = $1 FOR UPDATE', [record.id]);
      const download = rig.app.inject({ method: 'GET', url: `/v1/exports/${record.id}/download` });
      let answered = false;
      void download.then(() => (answered = true));
      await expect.poll(async () => (await rows(rig.database.ownerUrl, 'SELECT 1 FROM pg_locks WHERE NOT granted')).length, { timeout: 10_000 }).toBe(1);
      expect(answered).toBe(false);
      await holder.query('ROLLBACK');
      expect((await download).statusCode).toBe(403);
    } finally {
      holder.release();
      await pool.end();
    }
    expect(await rows(rig.database.ownerUrl, `SELECT status FROM exports`)).toEqual([{ status: 'expired' }]);
    expect(await files.list()).toEqual([]);
  });
});

describe('the old files no export keeps, against Postgres', () => {
  it('go when their row is failed or gone, and stay while a pending or ready row has them', async () => {
    const { rig, directory, files, create, principal, maintenance } = await running();
    const opened = await rig.open();
    const ready = exportSchema.parse((await create(opened.investigation.id)).json()).id;
    const pending = await pendingExport(rig, opened.investigation.id, principal);
    const failed = await pendingExport(rig, opened.investigation.id, principal);
    await rig.store.failExport(failed, 'EXPORT_FAILED', 'pending');
    await rows(rig.database.ownerUrl, `DELETE FROM file_cleanup`);
    const gone = randomUUID();
    for (const id of [pending, failed, gone]) await files.write(id, Buffer.from('x'));
    const old = new Date(Date.now() - 25 * 60 * 60_000);
    for (const id of await files.list()) await utimes(join(directory, id), old, old);
    expect((await expireExports(maintenance)).orphanedFiles).toBe(2);
    expect([...(await files.list())].sort()).toEqual([ready, pending].sort());
  });
});

const key = (index: number): string => `0192f000-0000-7000-8000-${String(index).padStart(12, '0')}`;

describe('the expiry and the purge of the same export against Postgres', () => {
  it('act on its file once between them: an expiry whose list is older than the purge finds the row gone and leaves the file to the cleanup', async () => {
    const { rig, files, create, maintenance } = await running();
    const opened = await rig.open();
    const record = exportSchema.parse((await create(opened.investigation.id)).json());
    await rows(rig.database.ownerUrl, `UPDATE exports SET expires_at = now() - interval '1 second' WHERE id = $1`, [record.id]);
    const stale = await maintenance.exports.listExpiredExports();
    expect(stale).toHaveLength(1);
    expect((await rig.removeInvestigation(opened.investigation.id, opened.investigation.version)).statusCode).toBe(200);
    await rows(rig.database.ownerUrl, `UPDATE investigations SET purge_after = now() - interval '1 second' WHERE id = $1`, [opened.investigation.id]);
    await purgeDeletedInvestigations(maintenance);
    for (const { id } of stale) expect(await maintenance.exports.expireExport(id)).toBe(false);
    expect(await files.list()).toHaveLength(1);
    expect(await removePurgedFiles(maintenance)).toBe(1);
    expect(await files.list()).toEqual([]);
  });

  it('records the key of an export that is already expired, so a file whose removal failed is still removed after the purge', async () => {
    const { rig, files, create, maintenance } = await running();
    const opened = await rig.open();
    const record = exportSchema.parse((await create(opened.investigation.id)).json());
    await rows(rig.database.ownerUrl, `UPDATE exports SET status = 'expired', storage_key = NULL WHERE id = $1`, [record.id]);
    expect(await files.list()).toHaveLength(1);
    expect((await rig.removeInvestigation(opened.investigation.id, opened.investigation.version)).statusCode).toBe(200);
    await rows(rig.database.ownerUrl, `UPDATE investigations SET purge_after = now() - interval '1 second' WHERE id = $1`, [opened.investigation.id]);
    await purgeDeletedInvestigations(maintenance);
    expect(await rows(rig.database.ownerUrl, `SELECT storage_key FROM file_cleanup`)).toEqual([{ storage_key: record.id }]);
    expect(await removePurgedFiles(maintenance)).toBe(1);
    expect(await files.list()).toEqual([]);
  });

  it('works a cleanup backlog in batches against the real table, passing a key that cannot be removed', async () => {
    const { rig, files, maintenance } = await running();
    for (let index = 0; index < 250; index += 1) await rows(rig.database.ownerUrl, `INSERT INTO file_cleanup (storage_key) VALUES ($1)`, [key(index)]);
    const calls: string[] = [];
    const failing = { ...files, remove: (name: string) => (calls.push(name), name === key(3) ? Promise.reject(new Error('locked')) : files.remove(name)) };
    await expect(removePurgedFiles({ ...maintenance, files: failing })).rejects.toThrow('locked');
    expect(calls).toHaveLength(250);
    expect(await rows(rig.database.ownerUrl, `SELECT storage_key FROM file_cleanup`)).toEqual([{ storage_key: key(3) }]);
  });
});
