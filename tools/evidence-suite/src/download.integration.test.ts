import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ProfileExtension } from '@neburyx/contracts';
import { checksumsText, createCaptureRoute, createLocalEvidencePackStore, createPackDownloadRoute, createPackReadRoute, type EvidenceDb } from '@neburyx/ee-evidence';
import { testPublicKeyPem, testSigner } from '@neburyx/ee-evidence/testing';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createAppStore } from '../../../services/api/src/app-store.js';
import { createAuditStore } from '../../../services/api/src/audit/store-sink.js';
import { POOL_SIZE } from '../../../services/api/src/db/pool.js';
import { uuidv7 } from '../../../services/api/src/identity/uuid.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../../../services/api/src/profile/extension.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess, testPool } from '../../../services/api/src/testing/database.js';
import { el, exportWebRoot, startExportRig } from '../../../services/api/src/testing/export-rig.js';
import { startPostgres, type TestPostgres } from '../../../services/api/src/testing/postgres.js';
import { queuedAudit } from '../../../services/api/src/testing/queued-audit.js';
import { rmSync } from 'node:fs';
import { filesOf, runVerifier, zipped } from './testing/pack-tools.js';

const SHIPPED = fileURLToPath(new URL('../../../services/api/migrations', import.meta.url));
const EXTENSION_MIGRATIONS = fileURLToPath(new URL('../../../ee/migrations', import.meta.url));
const CONFIG = join(fixtureFolder({ 'neburyx.yaml': 'sources: []\nai:\n  preview: true\n' }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'evidence-migrations', routeGroups: [], migrationsDirectory: EXTENSION_MIGRATIONS }) };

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

/** The real application with the local store over Postgres and a folder, the real routes, and the durable audit table. */
async function started() {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: CONFIG, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect(migrated.code).toBe(0);
  const directory = await mkdtemp(join(tmpdir(), 'evidence-suite-'));
  const pool = testPool(database.appUrl);
  const audit = createAuditStore({ databaseUrl: database.appUrl, poolSize: POOL_SIZE, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined });
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  await store.initialize();
  const evidence = createLocalEvidencePackStore({ directory, db: pool as EvidenceDb });
  const durable = audit.sink;
  const deps = { current: () => ({ ready: true as const, store: evidence, signer: testSigner }), durable: () => durable, logger: () => undefined };
  const extension: ProfileExtension = { name: 'evidence', routeGroups: [{ routes: [createCaptureRoute({ current: deps.current, audit: () => durable }), createPackReadRoute(deps), createPackDownloadRoute(deps)] }] };
  const rig = await startExportRig({ extension, store, auditMember: queuedAudit(durable).audit });
  cleanups.push(async () => {
    await rig.stop();
    await audit.close();
    await pool.end();
    await rm(directory, { recursive: true, force: true });
  });
  const investigation = await rig.open();
  const response = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': `suite-${uuidv7()}` }, payload: JSON.stringify({ entities: [el('widget', 'W-1')] }) });
  expect(response.statusCode, response.body).toBe(201);
  const packId = (response.json() as { packId: string }).packId;
  const record = (await rows(database.ownerUrl, 'SELECT storage_key FROM evidence_packs WHERE pack_id = $1', [packId]))[0] ?? {};
  return { rig, database, packId, file: join(directory, String(record['storage_key'])) };
}

const flipped = (bytes: Buffer): Buffer => Buffer.from(bytes.map((byte, index) => (index === Math.floor(bytes.length / 3) ? byte ^ 0xff : byte)));

/** A changed file with the sums rewritten for it and the old signature kept: only the signature and the stored hashes can catch it. */
const rebuiltWithSums = (bytes: Buffer): Buffer => {
  const entries = filesOf(bytes).map((entry) => (entry.name === 'queries.jsonl' ? { name: entry.name, bytes: Buffer.from('changed\n') } : entry));
  const sums = checksumsText(entries.filter((entry) => entry.name !== 'SHA256SUMS' && entry.name !== 'SHA256SUMS.sig'));
  return Buffer.from(zipped(entries.map((entry) => (entry.name === 'SHA256SUMS' ? { name: entry.name, bytes: Buffer.from(sums) } : entry))));
};

describe('a pack stored by the local store and changed on its disk', () => {
  it('downloads as it was stored and passes verify-pack', async () => {
    const { rig, packId } = await started();
    const response = await rig.app.inject({ url: `/v1/evidence-packs/${packId}/download` });
    expect(response.statusCode).toBe(200);
    expect((await runVerifier(response.rawPayload, testPublicKeyPem)).exit).toBe(0);
  });

  const refusedWhenChanged = async (change: (bytes: Buffer) => Buffer): Promise<void> => {
    const { rig, database, packId, file } = await started();
    const original = await readFile(file);
    await chmod(file, 0o600);
    await writeFile(file, change(original));
    for (const suffix of ['', '/download']) {
      const response = await rig.app.inject({ url: `/v1/evidence-packs/${packId}${suffix}` });
      expect(response.statusCode, suffix).toBe(500);
      expect(response.json()).toMatchObject({ error: { code: 'EVIDENCE_PACK_DAMAGED' } });
      expect(response.headers['content-disposition']).toBeUndefined();
      expect(response.rawPayload.includes(original.subarray(0, 40))).toBe(false);
    }
    for (const action of ['evidence.pack.read', 'evidence.pack.download']) {
      await vi.waitFor(async () => {
        const refused = await rows(database.ownerUrl, "SELECT detail FROM audit_events WHERE action = $1 AND result = 'refused'", [action]);
        expect(refused).toHaveLength(1);
        expect(refused[0]).toMatchObject({ detail: { evidencePackAccess: { cause: 'integrity' } } });
      });
    }
  };

  it('is refused as damaged on read and download, serves no byte and leaves a refusal event when a byte is changed', () => refusedWhenChanged(flipped));
  it('is refused as damaged on read and download, serves no byte and leaves a refusal event when the sums are rewritten and the signature kept', () => refusedWhenChanged(rebuiltWithSums));
});
