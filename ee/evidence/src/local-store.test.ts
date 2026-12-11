import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, mkdtempSync, readdirSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { EvidencePackError } from '@neburyx/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sha256Hex } from './checksums.js';
import { createLocalEvidencePackStore, isIntact, type EvidenceDb } from './local-store.js';
import { readPack } from './read-pack.js';
import { createSamplePack } from './testing/index.js';
import { zipChunks } from './zip.js';

const rebuilt = (bytes: Uint8Array, change: (files: { name: string; bytes: Uint8Array }[]) => { name: string; bytes: Uint8Array }[]): Uint8Array =>
  Buffer.concat(zipChunks(change(readPack(bytes).files.map((file) => ({ name: file.name, bytes: file.bytes })))));

describe('isIntact', () => {
  it('accepts a pack as built and refuses a changed file, a duplicated file and a wrong hash', async () => {
    const { bytes, sha256 } = await createSamplePack();
    expect(isIntact(bytes, sha256)).toBe(true);
    expect(isIntact(bytes, 'b'.repeat(64))).toBe(false);
    const payload = readPack(bytes).files.filter((file) => !file.name.startsWith('SHA256SUMS'));
    const first = payload[0];
    const last = payload[payload.length - 1];
    expect(first && last && first.name !== last.name).toBe(true);
    if (first === undefined || last === undefined) return;
    expect(isIntact(rebuilt(bytes, (files) => files.map((file) => (file.name === first.name ? { ...file, bytes: Buffer.from('changed') } : file))), sha256)).toBe(false);
    expect(isIntact(rebuilt(bytes, (files) => files.map((file) => (file.name === last.name ? { name: first.name, bytes: first.bytes } : file))), sha256)).toBe(false);
  });
});


const folders: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

/** A database of one table held in memory: the insert keeps the row it is given, the select returns it. */
function memoryDb(): EvidenceDb {
  const table = new Map<string, Record<string, unknown>>();
  return {
    query: async (text, values = []) => {
      if (text.startsWith('INSERT')) {
        const [packId, investigationId, sourceId, createdBy, createdAt, size, sha256, storageKey, identity, policy, zip] = values;
        const row = { pack_id: packId, investigation_id: investigationId, source_id: sourceId, created_by: createdBy, created_at: createdAt, size_bytes: size, sha256, storage_key: storageKey, source_identity_hash: identity, policy_version: policy, zip_sha256: zip };
        table.set(String(packId), row);
        return { rows: [row] };
      }
      const row = table.get(String(values[0]));
      return { rows: row === undefined ? [] : [row] };
    },
  };
}

async function stored() {
  const directory = mkdtempSync(join(tmpdir(), 'local-store-'));
  folders.push(directory);
  const store = createLocalEvidencePackStore({ directory, db: memoryDb() });
  const sample = await createSamplePack();
  const input = { packId: 'pack-1', investigationId: 'inv-1', sourceId: 'alpha', createdBy: 'person-1', createdAtUtc: '2026-12-09T10:00:00.000Z', sha256: sample.sha256, sourceIdentityHash: 'a'.repeat(64), policyVersion: '7' };
  return { directory, store, sample, input, file: join(directory, 'pack-1.zip') };
}

/** The prototype every file handle shares, so a spy sees the calls of the store. */
async function handlePrototype(path: string): Promise<{ read: (...args: unknown[]) => Promise<{ bytesRead: number }>; write: (...args: unknown[]) => Promise<{ bytesWritten: number }>; stat: (...args: unknown[]) => Promise<{ size: number }> }> {
  const handle = await open(path, 'r');
  const prototype = Object.getPrototypeOf(handle) as never;
  await handle.close();
  return prototype;
}

describe('the local store over files that give and take less than was asked', () => {
  it('stores the exact bytes when each write takes at most seven bytes, and records the size and the whole-file hash of what was flushed', async () => {
    const { store, sample, input, file, directory } = await stored();
    const probe = join(directory, 'probe');
    appendFileSync(probe, 'x');
    const proto = await handlePrototype(probe);
    const original = proto.write;
    vi.spyOn(proto, 'write').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const [chunk, offset, length] = args as [Uint8Array, number, number];
      return original.call(this, chunk, offset, Math.min(7, length));
    });
    const record = await store.append(input, [sample.bytes]);
    expect(readFileSync(file).equals(Buffer.from(sample.bytes))).toBe(true);
    expect(record.sizeBytes).toBe(sample.bytes.byteLength);
    expect(record.zipSha256).toBe(sha256Hex(sample.bytes));
  });

  it('reads a pack whole when each read gives at most seven bytes', async () => {
    const { store, sample, input, file } = await stored();
    await store.append(input, [sample.bytes]);
    const proto = await handlePrototype(file);
    const original = proto.read;
    vi.spyOn(proto, 'read').mockImplementation(function (this: unknown, ...args: unknown[]) {
      const [buffer, offset, length, position] = args as [Buffer, number, number, number];
      return original.call(this, buffer, offset, Math.min(7, length), position);
    });
    const read = await store.read('pack-1');
    expect(Buffer.from(read?.bytes ?? []).equals(Buffer.from(sample.bytes))).toBe(true);
  });
});

describe('the local store when a write makes no progress', () => {
  it('stops with an error, and keeps no temporary file and no row', async () => {
    const { store, sample, input, directory } = await stored();
    const probe = join(directory, 'probe');
    appendFileSync(probe, 'x');
    const proto = await handlePrototype(probe);
    const original = proto.write;
    let calls = 0;
    vi.spyOn(proto, 'write').mockImplementation(function (this: unknown, ...args: unknown[]) {
      calls += 1;
      if (calls === 1) {
        const [chunk, offset, length] = args as [Uint8Array, number, number];
        return original.call(this, chunk, offset, Math.min(7, length));
      }
      return Promise.resolve({ bytesWritten: 0 });
    });
    await expect(store.append(input, [sample.bytes])).rejects.toThrow(/no byte/);
    expect(readdirSync(directory).filter((name) => name !== 'probe')).toEqual([]);
    await expect(store.readRecord('pack-1')).resolves.toBeUndefined();
  });
});

describe('the local store over a file that is not the pack that was stored', () => {
  it('refuses a special file in its place without blocking on it', async () => {
    const { store, sample, input, file } = await stored();
    await store.append(input, [sample.bytes]);
    unlinkSync(file);
    execFileSync('mkfifo', [file]);
    await expect(store.read('pack-1')).rejects.toMatchObject({ code: 'integrity' });
  }, 5000);

  it('reads nothing when the size differs', async () => {
    const { store, sample, input, file } = await stored();
    await store.append(input, [sample.bytes]);
    const proto = await handlePrototype(file);
    const reads = vi.spyOn(proto, 'read');
    chmodSync(file, 0o600);
    appendFileSync(file, 'x');
    await expect(store.read('pack-1')).rejects.toBeInstanceOf(EvidencePackError);
    expect(reads).not.toHaveBeenCalled();
  });

  it('cuts a file that grows during the read one byte past the record, and refuses it', async () => {
    const { store, sample, input, file } = await stored();
    await store.append(input, [sample.bytes]);
    const proto = await handlePrototype(file);
    chmodSync(file, 0o600);
    const original = proto.stat;
    vi.spyOn(proto, 'stat').mockImplementation(async function (this: unknown, ...args: unknown[]) {
      const result = await original.call(this, ...args);
      appendFileSync(file, 'x'.repeat(4096));
      return result;
    });
    const reads = vi.spyOn(proto, 'read');
    await expect(store.read('pack-1')).rejects.toMatchObject({ code: 'integrity' });
    const asked = reads.mock.calls.map((call) => (call as unknown as [Buffer, number, number])[2]);
    expect(Math.max(...asked)).toBeLessThanOrEqual(sample.bytes.byteLength + 1);
  });
});
