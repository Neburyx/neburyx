import { randomUUID } from 'node:crypto';
import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createLocalEvidencePackStore, readPack, zipChunks } from '@neburyx/ee-evidence';
import { createSamplePack, createStubEvidencePackStore, runStoreConformance } from '@neburyx/ee-evidence/testing';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };

let postgres: TestPostgres;
const folders: string[] = [];
beforeAll(async () => {
  postgres = await startPostgres();
});
afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
  for (const folder of folders) await rm(folder, { recursive: true, force: true });
});

async function fresh(): Promise<{ database: TestDatabase; directory: string; store: ReturnType<typeof createLocalEvidencePackStore>; cleanup: () => Promise<void> }> {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect(migrated.code).toBe(0);
  const directory = await mkdtemp(join(tmpdir(), 'evidence-store-'));
  folders.push(directory);
  const pool = testPool(database.appUrl);
  return { database, directory, store: createLocalEvidencePackStore({ directory, db: pool }), cleanup: async () => void (await pool.end()) };
}

const PACK = { investigationId: 'inv-1', sourceId: 'alpha', createdBy: 'person-1', createdAtUtc: '2026-12-10T10:00:00.000Z', sourceIdentityHash: 'c'.repeat(64), policyVersion: '7' };
async function made(packId: string) {
  const sample = await createSamplePack();
  return { given: { ...PACK, packId, sha256: sample.sha256 }, bytes: Buffer.from(sample.bytes), sha256: sample.sha256 };
}

runStoreConformance('the local store', {
  create: async () => {
    const held = await fresh();
    return { store: held.store, cleanup: held.cleanup };
  },
  createUnavailable: async () => {
    return { store: createStubEvidencePackStore({ unavailable: 'not-configured' }) };
  },
});

describe('the local evidence pack store', () => {
  it('writes the file under a name made from the id, read-only for its owner, with a relative storage key, and reads it back byte for byte with the stored hash', async () => {
    const held = await fresh();
    const { given, bytes, sha256 } = await made('pack-1');
    await held.store.append(given, [bytes]);
    expect(await readdir(held.directory)).toEqual(['pack-1.zip']);
    expect((await stat(join(held.directory, 'pack-1.zip'))).mode & 0o777).toBe(0o400);
    const row = (await rows(held.database.ownerUrl, 'SELECT storage_key, sha256 FROM evidence_packs'))[0];
    expect(row).toMatchObject({ storage_key: 'pack-1.zip', sha256 });
    const read = await held.store.read('pack-1');
    expect(Buffer.from(read?.bytes ?? []).equals(bytes)).toBe(true);
    expect(readPack(read?.bytes ?? new Uint8Array()).sha256).toBe(read?.record.sha256);
    await held.cleanup();
  });

  it('refuses an append whose file already exists with no row, leaving that file untouched', async () => {
    const held = await fresh();
    const { given, bytes } = await made('pack-1');
    await writeFile(join(held.directory, 'pack-1.zip'), 'someone else');
    await expect(held.store.append(given, [bytes])).rejects.toMatchObject({ code: 'duplicate' });
    expect(await readFile(join(held.directory, 'pack-1.zip'), 'utf8')).toBe('someone else');
    expect(await readdir(held.directory)).toEqual(['pack-1.zip']);
    await held.cleanup();
  });

  it('removes only its own file when the row insert fails, and leaves an earlier pack of the same id untouched', async () => {
    const held = await fresh();
    const first = await made('pack-1');
    await held.store.append(first.given, [first.bytes]);
    const second = await made('pack-2');
    const failing = createLocalEvidencePackStore({ directory: held.directory, db: { query: () => Promise.reject(new Error('insert failed')) } });
    await expect(failing.append(second.given, [second.bytes])).rejects.toThrow('insert failed');
    expect(await readdir(held.directory)).toEqual(['pack-1.zip']);
    await expect(held.store.append(first.given, [second.bytes])).rejects.toMatchObject({ code: 'duplicate' });
    expect(Buffer.from((await held.store.read('pack-1'))?.bytes ?? []).equals(first.bytes)).toBe(true);
    await held.cleanup();
  });

  it('refuses an append whose hash is not the hash of its pack, leaving no file and no row', async () => {
    const held = await fresh();
    const { given, bytes } = await made('pack-1');
    await expect(held.store.append({ ...given, sha256: 'b'.repeat(64) }, [bytes])).rejects.toMatchObject({ code: 'invalid-input' });
    expect(await readdir(held.directory)).toEqual([]);
    expect(await rows(held.database.ownerUrl, 'SELECT 1 FROM evidence_packs')).toEqual([]);
    await held.cleanup();
  });

  it('refuses a read when a file was changed and the zip was rebuilt so that its own checks still pass', async () => {
    const held = await fresh();
    const { given, bytes } = await made('pack-1');
    await held.store.append(given, [bytes]);
    const path = join(held.directory, 'pack-1.zip');
    const files = readPack(bytes).files.map((file) => (file.name === 'queries.jsonl' ? { name: file.name, bytes: Buffer.from('changed\n') } : file));
    await chmod(path, 0o600);
    await writeFile(path, Buffer.concat(zipChunks(files)));
    await expect(held.store.read('pack-1')).rejects.toMatchObject({ code: 'integrity' });
    await held.cleanup();
  });

  it('refuses a read with the integrity error and no byte when the file is gone or a byte changed', async () => {
    const held = await fresh();
    const { given, bytes } = await made('pack-1');
    await held.store.append(given, [bytes]);
    const path = join(held.directory, 'pack-1.zip');
    await chmod(path, 0o600);
    const changed = Buffer.from(bytes);
    changed[changed.length >> 1] ^= 0xff;
    await writeFile(path, changed);
    await expect(held.store.read('pack-1')).rejects.toMatchObject({ code: 'integrity' });
    await rm(path);
    await expect(held.store.read('pack-1')).rejects.toMatchObject({ code: 'integrity' });
    await held.cleanup();
  });

  it('exposes only availability, append, read, list and the members of findings, none of which returns a path', async () => {
    const held = await fresh();
    expect(Object.keys(held.store).sort()).toEqual(['append', 'availability', 'findings', 'list', 'read', 'readRecord', 'recordFinding']);
    await held.cleanup();
  });

  it('streams the chunks to the file one at a time: the file holds each chunk before the next is asked for', async () => {
    const held = await fresh();
    const { given, bytes } = await made('pack-1');
    const half = Math.floor(bytes.length / 2);
    const sizes: number[] = [];
    async function* source() {
      yield bytes.subarray(0, half);
      const [name] = (await readdir(held.directory)).filter((entry) => entry.endsWith('.tmp'));
      sizes.push(name === undefined ? -1 : (await stat(join(held.directory, name))).size);
      yield bytes.subarray(half);
    }
    await held.store.append(given, source());
    expect(sizes).toEqual([half]);
    await held.cleanup();
  });

  it('does not pick up a pack id twice at once: two appends of one id leave one file and one row', async () => {
    const held = await fresh();
    const { given, bytes } = await made(randomUUID());
    const answers = await Promise.allSettled([held.store.append(given, [bytes]), held.store.append(given, [bytes])]);
    expect(answers.map((answer) => answer.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await readdir(held.directory)).filter((name) => name.endsWith('.zip'))).toEqual([`${given.packId}.zip`]);
    await held.cleanup();
  });
});
