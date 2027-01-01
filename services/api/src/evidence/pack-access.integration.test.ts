import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { generateKeyPairSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute, createLocalEvidencePackStore, createLocalSigner, createPackDownloadRoute, createPackReadRoute, readPack, verifyPack, zipChunks, type EvidenceDb, type PackSigner } from '@neburyx/ee-evidence';
import { testPublicKeyPem, testSigner } from '@neburyx/ee-evidence/testing';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppStore, type AppStore } from '../app-store.js';
import { POOL_SIZE } from '../db/pool.js';
import { uuidv7 } from '../identity/uuid.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { createAuditStore } from '../audit/store-sink.js';
import { reportFromServer } from '../source-test/report.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess, testPool } from '../testing/database.js';
import { el, exportWebRoot, startExportRig } from '../testing/export-rig.js';
import { queuedAudit } from '../testing/queued-audit.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { rmSync } from 'node:fs';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };
const json = { 'content-type': 'application/json' };
const view = { entities: [el('widget', 'W-1'), el('widget', 'W-2')] };
const SERVER = { product: 'Neo4j Kernel', version: '5.26.32', edition: 'community', versionSupported: true, operations: [] };

let postgres: TestPostgres;
const cleanups: (() => Promise<void>)[] = [];
beforeAll(async () => {
  postgres = await startPostgres();
});
afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
  rmSync(exportWebRoot, { recursive: true, force: true });
});

/** One migrated database, with the folder of the pack files, the durable writer of the application and the signer that is current. */
async function environment() {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect(migrated.code).toBe(0);
  const directory = await mkdtemp(join(tmpdir(), 'pack-access-'));
  const pool = testPool(database.appUrl);
  const audit = createAuditStore({ databaseUrl: database.appUrl, poolSize: POOL_SIZE, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined });
  const evidence = createLocalEvidencePackStore({ directory, db: pool as EvidenceDb });
  const signer: { current: PackSigner } = { current: testSigner };
  cleanups.push(async () => {
    await audit.close();
    await pool.end();
    await rm(directory, { recursive: true, force: true });
  });
  return { database, directory, evidence, audit, signer };
}
type Environment = Awaited<ReturnType<typeof environment>>;

/** One start of the application over the environment: its own store of the application, its own mapping (the database the source names) and its own queue of refusal events in front of the audit table. */
async function application(env: Environment, options: { readonly sourceDatabase?: string } = {}) {
  const store: AppStore = createAppStore(env.database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  await store.initialize();
  const durable = env.audit.sink;
  const deps = { current: () => ({ ready: true as const, store: env.evidence, signer: env.signer.current }), durable: () => durable, logger: () => undefined };
  const extension: ProfileExtension = { name: 'evidence', routeGroups: [{ routes: [createCaptureRoute({ current: deps.current, audit: () => durable }), createPackReadRoute(deps), createPackDownloadRoute(deps)] }] };
  const rig = await startExportRig({ extension, store, auditMember: queuedAudit(durable).audit, ...(options.sourceDatabase === undefined ? {} : { database: options.sourceDatabase }) });
  cleanups.push(async () => {
    // stopping the application closes its store
    await rig.stop();
  });
  let sequence = 0;
  const capture = async (investigationId: string) => {
    const response = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigationId}/evidence-packs`, headers: { ...json, 'idempotency-key': `access-e2e-${uuidv7()}-${String((sequence += 1))}` }, payload: JSON.stringify(view) });
    expect(response.statusCode, response.body).toBe(201);
    return (response.json() as { packId: string }).packId;
  };
  const get = (id: string, suffix = '') => rig.app.inject({ url: `/v1/evidence-packs/${id}${suffix}` });
  return { rig, store, capture, get };
}

/** The events of an action, once at least `count` of them are in the audit table: the queue in front of it hands them over after the answer. */
async function events(env: Environment, action: string, count: number, result?: string) {
  let found: readonly Record<string, unknown>[] = [];
  await vi.waitFor(async () => {
    found = await rows(env.database.ownerUrl, `SELECT result, resource_ref, detail FROM audit_events WHERE action = '${action}' ${result === undefined ? '' : `AND result = '${result}'`} ORDER BY at`);
    expect(found.length).toBeGreaterThanOrEqual(count);
  });
  return found;
}

async function captured(sourceDatabase?: string) {
  const env = await environment();
  const app = await application(env, sourceDatabase === undefined ? {} : { sourceDatabase });
  const investigation = await app.rig.open();
  const packId = await app.capture(investigation.id);
  const record = (await rows(env.database.ownerUrl, `SELECT * FROM evidence_packs WHERE pack_id = '${packId}'`))[0] ?? {};
  return { env, app, investigation, packId, record, file: join(env.directory, String(record['storage_key'])) };
}

describe('a stored pack served through the real application on Postgres', () => {
  it('records what the pack is bound to, serves it, and stores the events of the read and of the download', async () => {
    const { env, app, packId, record, investigation } = await captured();
    expect(String(record['source_identity_hash'])).toMatch(/^[0-9a-f]{64}$/);
    expect(typeof record['policy_version']).toBe('string');
    expect(String(record['zip_sha256'])).toMatch(/^[0-9a-f]{64}$/);
    expect((await app.get(packId)).statusCode).toBe(200);
    const download = await app.get(packId, '/download');
    expect(download.statusCode).toBe(200);
    expect(verifyPack(download.rawPayload, testPublicKeyPem)).toMatchObject({ ok: true });
    expect((await events(env, 'evidence.pack.read', 1))[0]).toMatchObject({ result: 'success', resource_ref: investigation.id, detail: { evidencePackAccess: { packId } } });
    expect((await events(env, 'evidence.pack.download', 1))[0]).toMatchObject({ result: 'success' });
  });

  it('refuses a row from before the migration, a row of another identity and a row with no whole-file hash, each with its refusal event', async () => {
    const { env, app, record, investigation } = await captured();
    const insert = (id: string, identity: string | null, policy: string | null, zip: string | null) =>
      rows(
        env.database.ownerUrl,
        `INSERT INTO evidence_packs (pack_id, investigation_id, source_id, created_by, created_at, size_bytes, sha256, storage_key, source_identity_hash, policy_version, zip_sha256) VALUES ('${id}', '${investigation.id}', 'demo', '${String(record['created_by'])}', now(), ${String(record['size_bytes'])}, '${String(record['sha256'])}', '${String(record['storage_key'])}', ${identity === null ? 'NULL' : `'${identity}'`}, ${policy === null ? 'NULL' : `'${policy}'`}, ${zip === null ? 'NULL' : `'${zip}'`})`,
      );
    await insert('legacy-1', null, null, null);
    await insert('rebound-1', 'e'.repeat(64), String(record['policy_version']), String(record['zip_sha256']));
    await insert('no-zip-1', String(record['source_identity_hash']), String(record['policy_version']), null);
    for (const id of ['legacy-1', 'rebound-1', 'no-zip-1']) {
      for (const suffix of ['', '/download']) {
        const response = await app.get(id, suffix);
        expect(response.statusCode, `${id}${suffix}`).toBe(403);
        expect(response.headers['content-disposition']).toBeUndefined();
      }
    }
    expect((await app.get('rebound-1')).json()).toMatchObject({ error: { details: { reason: 'pack-source-changed' } } });
    expect((await app.get('legacy-1')).json()).toMatchObject({ error: { details: { reason: 'pack-source-changed' } } });
    expect((await app.get('no-zip-1')).json()).toMatchObject({ error: { details: { reason: 'pack-access-changed' } } });
    const refused = await events(env, 'evidence.pack.read', 3);
    const causes = refused.filter((row) => row['result'] === 'denied').map((row) => (row['detail'] as { evidencePackAccess: { cause: string } }).evidencePackAccess.cause);
    expect(causes).toEqual(expect.arrayContaining(['source-changed', 'legacy-record']));
    expect((await events(env, 'evidence.pack.download', 3)).filter((row) => row['result'] === 'denied')).toHaveLength(3);
  });
});

describe('a source that is re-pointed and then rebound', () => {
  it('serves the pack before, refuses it from the moment the source points elsewhere, still refuses it after the rebind with the event of the identity, and serves a pack made after', async () => {
    const { env, app: first, investigation, packId } = await captured();
    expect((await first.get(packId, '/download')).statusCode).toBe(200);

    // the next start of the application has a mapping whose source names another database
    const second = await application(env, { sourceDatabase: 'another' });
    const [source] = second.rig.mapping.sources;
    if (source === undefined) throw new Error('the mapping has a source');
    const refusedWhileUnbound = await second.get(packId, '/download');
    expect(refusedWhileUnbound.statusCode).toBe(403);
    expect(refusedWhileUnbound.headers['content-disposition']).toBeUndefined();

    // the operator confirms the new connection on purpose
    await second.store.recordSourceCheck({ id: uuidv7(), report: reportFromServer(source, SERVER, null, '2026-12-10T10:00:00.000Z'), triggeredBy: null, identityHash: identityHashOf(source), configHash: source.configHash });
    expect(await second.store.rebindSource('demo', identityHashOf(source), () => Promise.resolve())).toEqual({ outcome: 'rebound', count: 1 });

    const afterRebind = await second.get(packId, '/download');
    expect(afterRebind.statusCode).toBe(403);
    expect(afterRebind.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'pack-source-changed' } } });
    expect(afterRebind.headers['content-disposition']).toBeUndefined();
    const refusals = (await events(env, 'evidence.pack.download', 3)).filter((row) => row['result'] === 'denied');
    expect(refusals).toHaveLength(2);
    expect(refusals[1]).toMatchObject({ resource_ref: investigation.id, detail: { evidencePackAccess: { cause: 'source-changed' } } });

    const fresh = await second.capture(investigation.id);
    const served = await second.get(fresh, '/download');
    expect(served.statusCode).toBe(200);
    expect(verifyPack(served.rawPayload, testPublicKeyPem)).toMatchObject({ ok: true });
  });
});

describe('a stored zip changed on disk is refused and never served', () => {
  const alteredSignature = (bytes: Buffer) =>
    Buffer.concat(zipChunks(readPack(bytes).files.map((entry) => ({ name: entry.name, bytes: entry.name === 'SHA256SUMS.sig' ? Buffer.from(entry.bytes.map((byte, i) => (i === 0 ? byte ^ 0x01 : byte))) : entry.bytes }))));
  const changes: readonly (readonly [string, (bytes: Buffer) => Buffer, boolean])[] = [
    ['a flipped payload byte', (bytes) => Buffer.from(bytes.map((byte, i) => (i === Math.floor(bytes.length / 3) ? byte ^ 0xff : byte))), false],
    ['a truncated file', (bytes) => bytes.subarray(0, bytes.length - 30), false],
    ['a file that grew', (bytes) => Buffer.concat([bytes, Buffer.from('tail')]), false],
    ['a replaced file of the same size', (bytes) => Buffer.alloc(bytes.length, 7), false],
    ['a same-size change of container metadata that leaves every entry intact', (bytes) => Buffer.from(bytes.map((byte, i) => (i === 10 ? byte ^ 0x01 : byte))), false],
    ['the entries in another order with intact contents', (bytes) => Buffer.concat(zipChunks(readPack(bytes).files.map((entry) => ({ name: entry.name, bytes: entry.bytes })).reverse())), false],
    ['a same-length altered signature', alteredSignature, false],
    ['a same-length altered signature of a pack made under a key that is no longer the current one', alteredSignature, true],
    ['a missing signature', (bytes) => Buffer.concat(zipChunks(readPack(bytes).files.filter((entry) => entry.name !== 'SHA256SUMS.sig').map((entry) => ({ name: entry.name, bytes: entry.bytes })))), false],
  ];

  it.each(changes)('answers EVIDENCE_PACK_DAMAGED for %s, sends no byte of it, and leaves the record as it was', async (_name, change, rotated) => {
    const { env, app, file, packId } = await captured();
    if (rotated) {
      env.signer.current = createLocalSigner(generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString());
      // the key rotation alone is no damage: the pack is still served, its signature is not judged by a key that did not make it
      expect((await app.get(packId, '/download')).statusCode).toBe(200);
    }
    const original = await readFile(file);
    const before = await rows(env.database.ownerUrl, `SELECT * FROM evidence_packs WHERE pack_id = '${packId}'`);
    // the stored file is read-only; a test replaces it the way an operator with the folder would
    await chmod(file, 0o600);
    await writeFile(file, change(original));
    for (const suffix of ['', '/download']) {
      const response = await app.get(packId, suffix);
      expect(response.statusCode, suffix).toBe(500);
      expect(response.json()).toMatchObject({ error: { code: 'EVIDENCE_PACK_DAMAGED' } });
      expect(response.headers['content-disposition']).toBeUndefined();
      expect(response.rawPayload.includes(original.subarray(0, 40))).toBe(false);
    }
    expect(await rows(env.database.ownerUrl, `SELECT * FROM evidence_packs WHERE pack_id = '${packId}'`)).toEqual(before);
    for (const action of ['evidence.pack.read', 'evidence.pack.download']) {
      const refused = await events(env, action, 1, 'refused');
      expect(refused, action).toHaveLength(1);
      expect(refused[0], action).toMatchObject({ detail: { evidencePackAccess: { cause: 'integrity' } } });
    }
    await writeFile(file, original);
    expect((await app.get(packId)).statusCode).toBe(200);
  });

  it('answers EVIDENCE_PACK_DAMAGED when the file of a stored row is missing', async () => {
    const { app, file, packId } = await captured();
    await rm(file);
    for (const suffix of ['', '/download']) {
      const response = await app.get(packId, suffix);
      expect(response.statusCode, suffix).toBe(500);
      expect(response.json()).toMatchObject({ error: { code: 'EVIDENCE_PACK_DAMAGED' } });
    }
  });
});
