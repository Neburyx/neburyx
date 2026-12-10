import { randomUUID } from 'node:crypto';
import { link, open, readFile, stat, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { PACK_FILE_NAMES, EvidencePackError, isSafePackId, isValidPackInput, type EvidencePackInput, type EvidencePackListQuery, type EvidencePackPage, type EvidencePackRecord, type EvidencePackStore } from '@neburyx/contracts';
import { sha256Hex } from './checksums.js';
import { readPack } from './read-pack.js';
import { parseChecksums } from './verify-pack.js';

/** What the store needs of a database connection pool: one parameterised query. */
export interface EvidenceDb {
  query(text: string, values?: readonly unknown[]): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
}

const UNIQUE_VIOLATION = '23505';
const FILE_MODE = 0o400;

const keyOf = (packId: string): string => `${packId}.zip`;
const codeOf = (error: unknown): string | undefined => (typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined);

function recordOf(row: Record<string, unknown>): EvidencePackRecord {
  return {
    packId: String(row['pack_id']),
    investigationId: String(row['investigation_id']),
    sourceId: String(row['source_id']),
    createdBy: String(row['created_by']),
    createdAtUtc: (row['created_at'] instanceof Date ? row['created_at'] : new Date(String(row['created_at']))).toISOString(),
    sizeBytes: Number(row['size_bytes']),
    sha256: String(row['sha256']),
  };
}

const encodeCursor = (record: EvidencePackRecord): string => Buffer.from(`${record.createdAtUtc}|${record.packId}`).toString('base64url');
function decodeCursor(cursor: string): { createdAtUtc: string; packId: string } {
  const text = Buffer.from(cursor, 'base64url').toString();
  const [createdAtUtc, packId, ...rest] = text.split('|');
  if (createdAtUtc === undefined || packId === undefined || rest.length > 0 || !isSafePackId(packId) || Number.isNaN(Date.parse(createdAtUtc)) || encodeCursor({ createdAtUtc, packId } as EvidencePackRecord) !== cursor) throw new EvidencePackError('invalid-cursor');
  return { createdAtUtc, packId };
}

/** Whether the bytes are a pack whose checksum list hashes to `expected` and whose files are exactly the listed ones, each with its listed hash (no key is needed: the signature is the verifier's). */
export function isIntact(bytes: Uint8Array, expected: string): boolean {
  try {
    const pack = readPack(bytes);
    if (pack.sha256 !== expected) return false;
    const sums = pack.files.find((file) => file.name === PACK_FILE_NAMES.checksums);
    const listed = sums === undefined ? undefined : parseChecksums(sums.bytes);
    if (listed === undefined) return false;
    const payload = pack.files.filter((file) => file.name !== PACK_FILE_NAMES.checksums && file.name !== PACK_FILE_NAMES.signature);
    const names = pack.files.map((file) => file.name);
    if (new Set(names).size !== names.length) return false;
    return payload.length === listed.size && payload.every((file) => listed.get(file.name) === sha256Hex(file.bytes));
  } catch {
    return false;
  }
}

/** Makes a change to the folder (a new name, a removed name) durable. */
async function syncFolder(directory: string): Promise<void> {
  const handle = await open(directory, 'r');
  try {
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/**
 * Packs as files in one folder and their records in the `evidence_packs` table. A pack is written to a temporary name, flushed, and linked to its final name (a link fails when the name exists, so no file is ever replaced); the row is inserted after. There is no member that changes or removes a pack and none that returns a path.
 */
export function createLocalEvidencePackStore(options: { readonly directory: string; readonly db: EvidenceDb }): EvidencePackStore {
  const { directory, db } = options;

  async function writeTemporary(chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>): Promise<{ path: string; size: number }> {
    const path = join(directory, `.incoming-${randomUUID()}.tmp`);
    const file = await open(path, 'wx', FILE_MODE);
    let size = 0;
    try {
      for await (const chunk of chunks) {
        await file.write(chunk);
        size += chunk.byteLength;
      }
      await file.datasync();
    } catch (error) {
      await file.close().catch(() => undefined);
      await unlink(path).catch(() => undefined);
      throw error;
    }
    await file.close();
    return { path, size };
  }

  return {
    availability: () => ({ available: true }),

    async append(input: EvidencePackInput, chunks) {
      if (!isSafePackId(input.packId)) throw new EvidencePackError('invalid-id');
      if (!isValidPackInput(input)) throw new EvidencePackError('invalid-input');
      const finalPath = join(directory, keyOf(input.packId));
      const written = await writeTemporary(chunks);
      try {
        if (!isIntact(await readFile(written.path), input.sha256)) throw new EvidencePackError('invalid-input');
        try {
          await link(written.path, finalPath);
        } catch (error) {
          if (codeOf(error) === 'EEXIST') throw new EvidencePackError('duplicate');
          throw error;
        }
      } finally {
        await unlink(written.path).catch(() => undefined);
      }
      await syncFolder(directory).catch(async (error: unknown) => {
        await unlink(finalPath).catch(() => undefined);
        throw error;
      });
      try {
        const inserted = await db.query(
          'INSERT INTO evidence_packs (pack_id, investigation_id, source_id, created_by, created_at, size_bytes, sha256, storage_key) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *',
          [input.packId, input.investigationId, input.sourceId, input.createdBy, input.createdAtUtc, written.size, input.sha256, keyOf(input.packId)],
        );
        const row = inserted.rows[0];
        if (row === undefined) throw new Error('the insert returned no row');
        return recordOf(row);
      } catch (error) {
        await unlink(finalPath).catch(() => undefined);
        if (codeOf(error) === UNIQUE_VIOLATION) throw new EvidencePackError('duplicate');
        throw error;
      }
    },

    async read(packId) {
      if (!isSafePackId(packId)) throw new EvidencePackError('invalid-id');
      const found = await db.query('SELECT * FROM evidence_packs WHERE pack_id = $1', [packId]);
      const row = found.rows[0];
      if (row === undefined) return undefined;
      const record = recordOf(row);
      const path = join(directory, String(row['storage_key']));
      let bytes: Buffer;
      try {
        if ((await stat(path)).size !== record.sizeBytes) throw new EvidencePackError('integrity');
        bytes = await readFile(path);
        if (bytes.byteLength !== record.sizeBytes || !isIntact(bytes, record.sha256)) throw new EvidencePackError('integrity');
      } catch {
        throw new EvidencePackError('integrity');
      }
      return { record, bytes };
    },

    async list(query: EvidencePackListQuery): Promise<EvidencePackPage> {
      const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
      const values: unknown[] = [];
      const where: string[] = [];
      if (query.investigationId !== undefined) {
        values.push(query.investigationId);
        where.push(`investigation_id = $${values.length}`);
      }
      if (after !== undefined) {
        values.push(after.createdAtUtc, after.packId);
        where.push(`(created_at < $${values.length - 1}::timestamptz OR (created_at = $${values.length - 1}::timestamptz AND pack_id > $${values.length}))`);
      }
      values.push(query.limit + 1);
      const found = await db.query(`SELECT * FROM evidence_packs ${where.length === 0 ? '' : `WHERE ${where.join(' AND ')}`} ORDER BY created_at DESC, pack_id ASC LIMIT $${values.length}`, values);
      const records = found.rows.map(recordOf);
      const page = records.slice(0, query.limit);
      const last = page.at(-1);
      return { packs: page, ...(records.length > page.length && last !== undefined ? { nextCursor: encodeCursor(last) } : {}) };
    },
  };
}
