import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { link, open, readFile, unlink, type FileHandle } from 'node:fs/promises';
import { join } from 'node:path';
import { auditTransaction, PACK_FILE_NAMES, EvidencePackError, EVIDENCE_PACK_FINDINGS_MAX, isSafePackId, isValidPackInput, type EvidencePackInput, type EvidencePackListQuery, type EvidencePackPage, type EvidencePackRecord, type EvidencePackStore } from '@neburyx/contracts';
import { sha256Hex } from './checksums.js';
import { readPack } from './read-pack.js';
import { parseChecksums } from './verify-pack.js';

/** What the store needs of a database connection pool: one parameterised query. */
export interface EvidenceDb {
  query(text: string, values?: readonly unknown[]): Promise<{ readonly rows: readonly Record<string, unknown>[] }>;
  /** One connection for a transaction (a pool has it); a database without it takes no step inside the transaction of an append. */
  connect?(): Promise<EvidenceClient>;
}

/** A connection a transaction runs on. */
export interface EvidenceClient {
  query(text: string, values?: readonly unknown[]): Promise<{ readonly rows: readonly Record<string, unknown>[]; readonly command?: string }>;
  release(error?: boolean): void;
}

const UNIQUE_VIOLATION = '23505';

/** A commit was sent and failed: whether it took effect is not known. */
class CommitUncertain extends Error {
  constructor(readonly cause_: unknown) {
    super('commit outcome unknown');
  }
}
const FILE_MODE = 0o400;

/** A SQLSTATE: five characters of digits and capitals. A socket error (`ECONNRESET`, `EPIPE`, `ETIMEDOUT`) has a code too, and is not an answer of the server. */
const isServerAnswer = (error: unknown): boolean => /^[0-9A-Z]{5}$/.test(codeOf(error) ?? '');

const keyOf = (packId: string): string => `${packId}.zip`;
const codeOf = (error: unknown): string | undefined => (typeof error === 'object' && error !== null && 'code' in error ? String(error.code) : undefined);

const nullableText = (value: unknown): string | null => (value === null || value === undefined ? null : String(value));

function recordOf(row: Record<string, unknown>): EvidencePackRecord {
  return {
    packId: String(row['pack_id']),
    investigationId: String(row['investigation_id']),
    sourceId: String(row['source_id']),
    createdBy: String(row['created_by']),
    createdAtUtc: (row['created_at'] instanceof Date ? row['created_at'] : new Date(String(row['created_at']))).toISOString(),
    sizeBytes: Number(row['size_bytes']),
    sha256: String(row['sha256']),
    sourceIdentityHash: nullableText(row['source_identity_hash']),
    policyVersion: nullableText(row['policy_version']),
    zipSha256: nullableText(row['zip_sha256']),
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

/** The file's bytes when it is a regular file exactly `size` long: anything else, or a different size, reads nothing, and a file that grows while it is read is cut one byte past `size`, so the read never holds more than the record says plus one. */
async function readBounded(path: string, size: number): Promise<Buffer> {
  // a special file put in the place of the pack must not block the open
  const handle = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await handle.stat();
    if (!stat.isFile() || stat.size !== size) throw new EvidencePackError('integrity');
    const buffer = Buffer.alloc(size + 1);
    let total = 0;
    while (total < buffer.length) {
      const { bytesRead } = await handle.read(buffer, total, buffer.length - total, total);
      if (bytesRead === 0) break;
      total += bytesRead;
    }
    return buffer.subarray(0, total);
  } finally {
    await handle.close();
  }
}

/** Writes every byte: one call to `write` may take less than it was given. */
async function writeAll(file: FileHandle, chunk: Uint8Array): Promise<void> {
  let offset = 0;
  while (offset < chunk.byteLength) {
    const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset);
    // a write that takes nothing would never end
    if (bytesWritten === 0) throw new Error('the pack file took no byte of a write');
    offset += bytesWritten;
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

  async function writeTemporary(chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>): Promise<string> {
    const path = join(directory, `.incoming-${randomUUID()}.tmp`);
    const file = await open(path, 'wx', FILE_MODE);
    try {
      for await (const chunk of chunks) await writeAll(file, chunk);
      await file.datasync();
    } catch (error) {
      await file.close().catch(() => undefined);
      await unlink(path).catch(() => undefined);
      throw error;
    }
    await file.close();
    return path;
  }

  return {
    availability: () => ({ available: true }),

    async append(input: EvidencePackInput, chunks, inTransaction) {
      if (!isSafePackId(input.packId)) throw new EvidencePackError('invalid-id');
      if (!isValidPackInput(input)) throw new EvidencePackError('invalid-input');
      const finalPath = join(directory, keyOf(input.packId));
      const temporary = await writeTemporary(chunks);
      // the size and the whole-file hash of the record are those of the bytes that were flushed and are linked, read back from the temporary file
      let size = 0;
      let zipSha256 = '';
      try {
        const persisted = await readFile(temporary);
        if (!isIntact(persisted, input.sha256)) throw new EvidencePackError('invalid-input');
        size = persisted.byteLength;
        zipSha256 = sha256Hex(persisted);
        try {
          await link(temporary, finalPath);
        } catch (error) {
          if (codeOf(error) === 'EEXIST') throw new EvidencePackError('duplicate');
          throw error;
        }
      } finally {
        await unlink(temporary).catch(() => undefined);
      }
      await syncFolder(directory).catch(async (error: unknown) => {
        await unlink(finalPath).catch(() => undefined);
        throw error;
      });
      try {
        const values = [input.packId, input.investigationId, input.sourceId, input.createdBy, input.createdAtUtc, size, input.sha256, keyOf(input.packId), input.sourceIdentityHash, input.policyVersion, zipSha256];
        const insert = 'INSERT INTO evidence_packs (pack_id, investigation_id, source_id, created_by, created_at, size_bytes, sha256, storage_key, source_identity_hash, policy_version, zip_sha256) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING *';
        if (inTransaction === undefined) {
          const inserted = await db.query(insert, values);
          const row = inserted.rows[0];
          if (row === undefined) throw new Error('the insert returned no row');
          return recordOf(row);
        }
        if (db.connect === undefined) throw new Error('the database has no connection for a transaction');
        const client = await db.connect();
        let broken = false;
        let commitSent = false;
        try {
          await client.query('BEGIN');
          const inserted = await client.query(insert, values);
          const row = inserted.rows[0];
          if (row === undefined) throw new Error('the insert returned no row');
          const record = recordOf(row);
          const held = auditTransaction((text, values) => client.query(text, values));
          await inTransaction(record, held.transaction);
          commitSent = true;
          const { command } = await client.query('COMMIT');
          if (held.committed(command)) return record;
          // a transaction the server rolled back stored nothing, so its file goes; any other answer leaves the outcome unknown and the file stays
          if (command === 'ROLLBACK') commitSent = false;
          throw new Error('the evidence pack record was not committed');
        } catch (error) {
          // a rollback that fails leaves the connection unusable: it is not given back to the pool
          await client.query('ROLLBACK').catch(() => {
            broken = true;
          });
          // a commit that was sent and not answered by the server may have reached the server: the file stays, since a record with no file is the worse state (an unreferenced read-only file is not)
          // an error the server answered (it has a SQLSTATE) is a commit that failed; an error with none is a lost connection
          if (commitSent && !isServerAnswer(error)) throw new CommitUncertain(error);
          throw error;
        } finally {
          client.release(broken);
        }
      } catch (error) {
        if (!(error instanceof CommitUncertain)) await unlink(finalPath).catch(() => undefined);
        if (error instanceof CommitUncertain) throw error.cause_;
        if (codeOf(error) === UNIQUE_VIOLATION) throw new EvidencePackError('duplicate');
        throw error;
      }
    },

    async readRecord(packId) {
      if (!isSafePackId(packId)) throw new EvidencePackError('invalid-id');
      const found = await db.query('SELECT * FROM evidence_packs WHERE pack_id = $1', [packId]);
      const row = found.rows[0];
      return row === undefined ? undefined : recordOf(row);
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
        bytes = await readBounded(path, record.sizeBytes);
        if (bytes.byteLength !== record.sizeBytes || !isIntact(bytes, record.sha256)) throw new EvidencePackError('integrity');
        if (record.zipSha256 !== null && sha256Hex(bytes) !== record.zipSha256) throw new EvidencePackError('integrity');
      } catch {
        throw new EvidencePackError('integrity');
      }
      return { record, bytes };
    },

    async recordFinding(packId) {
      if (!isSafePackId(packId)) throw new EvidencePackError('invalid-id');
      await db.query("INSERT INTO evidence_pack_findings (pack_id, kind) VALUES ($1, 'damaged') ON CONFLICT DO NOTHING", [packId]);
    },

    async findings(packIds) {
      if (packIds.length > EVIDENCE_PACK_FINDINGS_MAX) throw new EvidencePackError('invalid-input');
      if (packIds.length === 0) return new Set<string>();
      const found = await db.query("SELECT pack_id FROM evidence_pack_findings WHERE kind = 'damaged' AND pack_id = ANY($1::text[])", [[...packIds]]);
      return new Set(found.rows.map((row) => String(row['pack_id'])));
    },

    async list(query: EvidencePackListQuery): Promise<EvidencePackPage> {
      const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
      const values: unknown[] = [];
      const where: string[] = [];
      if (query.investigationId !== undefined) {
        values.push(query.investigationId);
        where.push(`investigation_id = $${values.length}`);
      }
      if (query.createdBy !== undefined) {
        values.push(query.createdBy);
        where.push(`created_by = $${values.length}`);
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
