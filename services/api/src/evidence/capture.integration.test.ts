import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidencePackCreatedSchema, type ExtensionRequest, packQueryLineSchema, type AuditEvent, type AuditSink, type AuditWriteOptions, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute, createLocalEvidencePackStore, readPack, verifyPack, type EvidenceDb } from '@neburyx/ee-evidence';
import { testPublicKeyPem, testSigner } from '@neburyx/ee-evidence/testing';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { POOL_SIZE } from '../db/pool.js';
import { uuidv7 } from '../identity/uuid.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { createAuditStore } from '../audit/store-sink.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess, testPool } from '../testing/database.js';
import { el, exportWebRoot, linkRef, startExportRig, type ExportRigOptions } from '../testing/export-rig.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { rmSync } from 'node:fs';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };
const json = { 'content-type': 'application/json' };
const view = { entities: [el('widget', 'W-1'), el('widget', 'W-2')] };

let postgres: TestPostgres;
const cleanups: (() => Promise<void>)[] = [];
beforeAll(async () => {
  postgres = await startPostgres();
});
afterAll(async () => {
  for (const cleanup of cleanups) await cleanup();
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
  rmSync(exportWebRoot, { recursive: true, force: true });
});

/** The audit writer of the application, or one that wraps it: the event goes through the transaction it is given. */
type Wrap = (real: AuditSink) => AuditSink;

/** What the store's connection does with a statement of the transaction: the test makes COMMIT fail, or answer without naming a command. */
type CommitFault = { readonly code?: string; readonly unnamed?: true };

async function started(wrap: Wrap = (real) => real, commitFault?: CommitFault, rigOptions: ExportRigOptions = {}) {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect(migrated.code).toBe(0);
  const directory = await mkdtemp(join(tmpdir(), 'capture-e2e-'));
  const pool = testPool(database.appUrl);
  const audit = createAuditStore({ databaseUrl: database.appUrl, poolSize: POOL_SIZE, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined });
  const db: EvidenceDb =
    commitFault === undefined
      ? pool
      : {
          query: (text, values) => pool.query(text, values as unknown[] | undefined),
          connect: async () => {
            const client = await pool.connect();
            return {
              query: (text, values) => {
                if (text !== 'COMMIT') return client.query(text, values as unknown[] | undefined);
                if (commitFault.unnamed === true) return Promise.resolve({ rows: [] });
                return Promise.reject(Object.assign(new Error('the commit failed'), commitFault.code === undefined ? {} : { code: commitFault.code }));
              },
              release: (error) => client.release(error),
            };
          },
        };
  const store = createLocalEvidencePackStore({ directory, db });
  const writer = wrap(audit.sink);
  const extension: ProfileExtension = { name: 'evidence', routeGroups: [{ routes: [createCaptureRoute({ current: () => ({ ready: true, store, signer: testSigner }), audit: () => writer })] }] };
  const rig = await startExportRig({ extension, ...rigOptions });
  // the scripted source reports where its reads ran, as the adapter does
  const original = rig.executor.execute.bind(rig.executor);
  rig.executor.execute = async (call) => {
    const outcome = await original(call);
    return outcome.status === 'rows' && call.withContext === true ? { ...outcome, readContext: { database: 'scripted-db', serverVersion: 'Neo4j/5.26.0', bookmarks: ['bm-scripted-1'] } } : outcome;
  };
  cleanups.push(async () => {
    await rig.stop();
    await audit.close();
    await pool.end();
    await rm(directory, { recursive: true, force: true });
  });
  let sequence = 0;
  const capture = (id: string, body: unknown = view) =>
    rig.app.inject({ method: 'POST', url: `/v1/investigations/${id}/evidence-packs`, headers: { ...json, 'idempotency-key': `capture-e2e-${String((sequence += 1)).padStart(8, '0')}-abc` }, payload: JSON.stringify(body) });
  const packRows = () => rows(database.ownerUrl, 'SELECT pack_id FROM evidence_packs');
  const auditRows = () => rows(database.ownerUrl, "SELECT action, result, resource_type, resource_ref, detail FROM audit_events WHERE action = 'evidence.pack.create'");
  return { rig, directory, capture, packRows, auditRows, store, writer };
}

describe('a capture end to end over the local store, the audit table and a scripted source', () => {
  it('refuses a view over the limits and a view with an item that no longer resolves, keeping nothing and reading nothing for the first', async () => {
    const { rig, capture, packRows, auditRows, directory } = await started();
    const investigation = await rig.open();
    const before = rig.executor.calls.length;
    const tooMany = await capture(investigation.id, { entities: Array.from({ length: 301 }, (_unused, i) => el('widget', `W-${i}`)) });
    expect(tooMany.json()).toMatchObject({ error: { code: 'INVALID_REQUEST', details: { reason: 'pack-too-large' } } });
    expect(rig.executor.calls.length).toBe(before);
    const gone = await capture(investigation.id, { entities: [el('widget', 'W-1'), el('widget', 'W-404')] });
    expect(gone.json()).toMatchObject({ error: { code: 'INVALID_REQUEST', details: { reason: 'export-view-changed' } } });
    expect(await packRows()).toEqual([]);
    expect(await auditRows()).toEqual([]);
    expect(await readdir(directory)).toEqual([]);
  });

  it('stores the evidence line of a stored edge and a manifest whose counts equal the lines of the files, read back through the local store', async () => {
    const { rig, capture, store } = await started(undefined, undefined, { linkMapping: { evidence: ['firstRecord', 'secondRecord'] }, links: ['L-1'], linkProps: () => ({ firstRecord: 'rec-1', secondRecord: 'rec-2' }) });
    const investigation = await rig.open();
    const response = await capture(investigation.id, { entities: [el('widget', 'W-1')], edges: [linkRef('L-1')] });
    expect(response.statusCode).toBe(201);
    const created = evidencePackCreatedSchema.parse(response.json());
    const bytes = (await store.read(created.packId))?.bytes ?? new Uint8Array();
    expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true });
    const files = new Map(readPack(bytes).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
    expect((files.get('evidence.jsonl') ?? '').trim().split('\n').map((line) => JSON.parse(line) as unknown)).toEqual([{ edgeRef: linkRef('L-1'), evidenceRefs: ['rec-1', 'rec-2'] }]);
    expect(JSON.parse(files.get('manifest.json') ?? '{}')).toMatchObject({ counts: { edges: 1, evidenceRefs: 2 } });
  });

  it('keeps no row, no audit event and no file when the audit write fails, whether it fails before or after its insert', async () => {
    const failing: Wrap = (real) => ({ record: () => Promise.reject(new Error('the writer is down')), ...(real.failed === undefined ? {} : { failed: real.failed }) });
    const afterInsert: Wrap = (real) => ({
      record: async (event: AuditEvent, options?: AuditWriteOptions) => {
        await real.record(event, options);
        throw new Error('the writer failed after its insert');
      },
    });
    for (const wrap of [failing, afterInsert]) {
      const { rig, capture, packRows, auditRows, directory } = await started(wrap);
      const investigation = await rig.open();
      const response = await capture(investigation.id);
      expect(response.statusCode).toBe(503);
      expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
      expect(await packRows()).toEqual([]);
      expect(await auditRows()).toEqual([]);
      expect(await readdir(directory)).toEqual([]);
    }
  });

  it('keeps no row and no audit event when the commit fails with an answer of the server, and removes the file; when the connection is lost or the answer names no command it keeps the unreferenced file', async () => {
    for (const [fault, files] of [[{ code: '40001' }, 0], [{}, 1], [{ code: 'ECONNRESET' }, 1], [{ unnamed: true }, 1]] as const) {
      const { rig, capture, packRows, auditRows, directory } = await started(undefined, fault);
      const investigation = await rig.open();
      const response = await capture(investigation.id);
      expect(response.statusCode).toBe(500);
      expect(response.body).not.toContain('commit');
      expect(await packRows()).toEqual([]);
      expect(await auditRows()).toEqual([]);
      expect(await readdir(directory)).toHaveLength(files);
    }
  });

  it('keeps no row, no audit event and no file when the request is cancelled between the audit insert and the commit', async () => {
    const { rig, packRows, auditRows, directory, store, writer } = await started();
    const controller = new AbortController();
    const node = { ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, display: { title: 'W-1', type: 'Widget' }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } };
    const investigation = await rig.open();
    const request = {
      principalId: '0192f000-0000-7000-8000-000000000042',
      principalRole: 'investigator',
      previewOn: true,
      traceId: 'tr-cancel',
      audit: { record: () => Promise.resolve() },
      body: { entities: [] },
      investigation: { id: investigation.id, sourceId: 'demo' },
      signText: () => 'f'.repeat(64),
      signal: controller.signal,
      readCapture: () => Promise.resolve({ reading: { nodes: [node], edges: [], notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 }, maskedFields: 0, masked: false, window: { from: '2026-12-10T10:00:00.000Z', to: '2026-12-10T10:00:01.000Z' }, database: 'db', serverVersion: 'unknown', bookmarks: [], reads: [] }),
    } as unknown as ExtensionRequest;
    // the request is cancelled once the audit event is inserted
    const aborting: AuditSink = { record: async (event, options) => { await writer.record(event, options); controller.abort(); } };
    const cancelled = createCaptureRoute({ current: () => ({ ready: true, store, signer: testSigner }), audit: () => aborting });
    await expect(cancelled.handler(request)).rejects.toBeInstanceOf(Error);
    expect(await packRows()).toEqual([]);
    expect(await auditRows()).toEqual([]);
    expect(await readdir(directory)).toEqual([]);
  });

  it('stores a pack that verifies with the signer\'s key, whose context and queries are the scripted source\'s, with its audit event in the audit table', async () => {
    const { rig, capture, packRows, auditRows, store } = await started();
    const investigation = await rig.open();
    const response = await capture(investigation.id);
    expect(response.statusCode).toBe(201);
    const created = evidencePackCreatedSchema.parse(response.json());
    expect((await packRows()).map((row) => row['pack_id'])).toEqual([created.packId]);
    const stored = await store.read(created.packId);
    const bytes = stored?.bytes ?? new Uint8Array();
    expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true });
    const files = new Map(readPack(bytes).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
    const manifest = JSON.parse(files.get('manifest.json') ?? '') as { sourceReadContext: unknown; captureWindow: { from: string; to: string }; counts: { nodes: number }; completeness: { partial: boolean } };
    expect(manifest.sourceReadContext).toEqual({ database: 'scripted-db', serverVersion: 'Neo4j/5.26.0', bookmarks: ['bm-scripted-1'] });
    expect(manifest.counts.nodes).toBe(2);
    expect(Date.parse(manifest.captureWindow.from)).toBeLessThanOrEqual(Date.parse(manifest.captureWindow.to));
    const queries = (files.get('queries.jsonl') ?? '').trim().split('\n').map((line) => packQueryLineSchema.parse(JSON.parse(line)));
    expect(queries.length).toBeGreaterThan(0);
    expect(queries.every((query) => query.templateSha256.length === 64)).toBe(true);
    // the history names the elements by their stable ids and holds no property value
    expect(files.get('queries.jsonl')).not.toContain('Ana Silva');
    const [event] = await auditRows();
    expect(event).toMatchObject({ result: 'success', resource_type: 'investigation', resource_ref: investigation.id, detail: { evidencePack: { packId: created.packId, sha256: created.sha256, nodes: 2, edges: 0, sizeBytes: created.sizeBytes } } });
  });
});
