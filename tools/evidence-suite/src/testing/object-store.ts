import { createHash, createHmac, randomBytes } from 'node:crypto';
import { EVIDENCE_PACK_FINDINGS_MAX, EvidencePackError, EvidenceUnavailableError, evidencePackRecordSchema, isSafePackId, isValidPackInput, type EvidencePackInput, type EvidencePackPage, type EvidencePackRecord, type EvidencePackStatus, type EvidencePackStore, type EvidenceUnavailableReason } from '@neburyx/contracts';
import { readPack } from '@neburyx/ee-evidence';

/** What an object store offers: a body under a key, written only if the key is free. No path, no directory. */
export interface ObjectBucket {
  putIfAbsent(key: string, body: Uint8Array): Promise<boolean>;
  get(key: string): Promise<Uint8Array | undefined>;
  keys(prefix: string): Promise<readonly string[]>;
}

export function createMemoryBucket(): ObjectBucket & { readonly size: () => number; readonly overwrite: (key: string, body: Uint8Array) => void } {
  const objects = new Map<string, Uint8Array>();
  return {
    putIfAbsent: (key, body) => {
      if (objects.has(key)) return Promise.resolve(false);
      objects.set(key, body.slice());
      return Promise.resolve(true);
    },
    get: (key) => Promise.resolve(objects.get(key)?.slice()),
    keys: (prefix) => Promise.resolve([...objects.keys()].filter((key) => key.startsWith(prefix)).sort()),
    size: () => objects.size,
    overwrite: (key, body) => void objects.set(key, body.slice()),
  };
}

const PACK_PREFIX = 'packs/';
const bodyKey = (packId: string): string => `${PACK_PREFIX}${packId}/pack.zip`;
const findingKey = (packId: string): string => `${PACK_PREFIX}${packId}/finding`;
const recordKey = (packId: string): string => `${PACK_PREFIX}${packId}/record.json`;

const newestFirst = (a: EvidencePackRecord, b: EvidencePackRecord): number => (a.createdAtUtc === b.createdAtUtc ? (a.packId === b.packId ? 0 : a.packId < b.packId ? -1 : 1) : a.createdAtUtc < b.createdAtUtc ? 1 : -1);

const holdsHash = (bytes: Uint8Array, expected: string): boolean => {
  try {
    return readPack(bytes).sha256 === expected;
  } catch {
    return false;
  }
};

/** An evidence pack store written from the interface and a bucket only, to show that the conformance suite holds an implementation that has no path. */
export function createObjectStoreOver(bucket: ObjectBucket, options: { readonly unavailable?: EvidenceUnavailableReason } = {}): EvidencePackStore {
  const cursorKey = randomBytes(32);
  const sign = (payload: string): string => createHmac('sha256', cursorKey).update(payload).digest('hex').slice(0, 16);
  const encode = (record: EvidencePackRecord): string => Buffer.from(`${sign(`${record.createdAtUtc}|${record.packId}`)}|${record.createdAtUtc}|${record.packId}`).toString('base64url');
  const decode = (cursor: string): EvidencePackRecord => {
    const [signature, createdAtUtc, packId, ...rest] = Buffer.from(cursor, 'base64url').toString().split('|');
    if (signature === undefined || createdAtUtc === undefined || packId === undefined || rest.length > 0 || signature !== sign(`${createdAtUtc}|${packId}`)) throw new EvidencePackError('invalid-cursor');
    return { packId, createdAtUtc } as EvidencePackRecord;
  };
  const guard = (): void => {
    if (options.unavailable !== undefined) throw new EvidenceUnavailableError(options.unavailable);
  };
  const recordOf = async (packId: string): Promise<EvidencePackRecord | undefined> => {
    const stored = await bucket.get(recordKey(packId));
    return stored === undefined ? undefined : evidencePackRecordSchema.parse(JSON.parse(Buffer.from(stored).toString('utf8')));
  };
  return {
    availability: (): EvidencePackStatus => (options.unavailable === undefined ? { available: true } : { available: false, reason: options.unavailable }),
    async append(input: EvidencePackInput, chunks, inTransaction) {
      guard();
      if (!isSafePackId(input.packId)) throw new EvidencePackError('invalid-id');
      if (!isValidPackInput(input)) throw new EvidencePackError('invalid-input');
      const parts: Uint8Array[] = [];
      for await (const chunk of chunks) parts.push(chunk.slice());
      const bytes = Buffer.concat(parts);
      if (!holdsHash(bytes, input.sha256)) throw new EvidencePackError('invalid-input');
      const record: EvidencePackRecord = { ...input, sizeBytes: bytes.byteLength, zipSha256: createHash('sha256').update(bytes).digest('hex') };
      await inTransaction?.({ ...record }, undefined);
      if (!(await bucket.putIfAbsent(bodyKey(input.packId), bytes))) throw new EvidencePackError('duplicate');
      await bucket.putIfAbsent(recordKey(input.packId), Buffer.from(JSON.stringify(record)));
      return { ...record };
    },
    async readRecord(packId) {
      guard();
      if (!isSafePackId(packId)) throw new EvidencePackError('invalid-id');
      return recordOf(packId);
    },
    async read(packId) {
      guard();
      if (!isSafePackId(packId)) throw new EvidencePackError('invalid-id');
      const record = await recordOf(packId);
      const bytes = await bucket.get(bodyKey(packId));
      if (record === undefined || bytes === undefined) return undefined;
      if (bytes.byteLength !== record.sizeBytes || createHash('sha256').update(bytes).digest('hex') !== record.zipSha256 || !holdsHash(bytes, record.sha256)) throw new EvidencePackError('integrity');
      return { record, bytes };
    },
    async recordFinding(packId) {
      guard();
      if (!isSafePackId(packId)) throw new EvidencePackError('invalid-id');
      await bucket.putIfAbsent(findingKey(packId), Buffer.from('1'));
    },
    async findings(packIds) {
      guard();
      if (packIds.length > EVIDENCE_PACK_FINDINGS_MAX) throw new EvidencePackError('invalid-input');
      const found = new Set<string>();
      for (const packId of packIds) if (isSafePackId(packId) && (await bucket.get(findingKey(packId))) !== undefined && (await bucket.get(recordKey(packId))) !== undefined) found.add(packId);
      return found;
    },
    async list(query): Promise<EvidencePackPage> {
      guard();
      const after = query.cursor === undefined ? undefined : decode(query.cursor);
      const records: EvidencePackRecord[] = [];
      for (const key of await bucket.keys(PACK_PREFIX)) {
        if (!key.endsWith('/record.json')) continue;
        const record = await recordOf(key.slice(PACK_PREFIX.length, -'/record.json'.length));
        if (record !== undefined && (query.investigationId === undefined || record.investigationId === query.investigationId) && (query.createdBy === undefined || record.createdBy === query.createdBy)) records.push(record);
      }
      const ordered = records.sort(newestFirst);
      const rest = after === undefined ? ordered : ordered.filter((record) => newestFirst(record, after) > 0);
      const page = rest.slice(0, query.limit);
      const last = page.at(-1);
      return { packs: page, ...(rest.length > page.length && last !== undefined ? { nextCursor: encode(last) } : {}) };
    },
  };
}
