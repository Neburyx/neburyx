import { createHash } from 'node:crypto';
import { isIntact } from '../local-store.js';
import { EvidencePackError, EVIDENCE_PACK_FINDINGS_MAX, EvidenceUnavailableError, isSafePackId, isValidPackInput, type EvidencePackInput, type EvidencePackListQuery, type EvidencePackPage, type EvidencePackRecord, type EvidencePackStatus, type EvidencePackStore, type EvidenceUnavailableReason } from '@neburyx/contracts';

const check = (payload: string): string => createHash('sha256').update(payload).digest('hex').slice(0, 8);
const encodeCursor = (record: EvidencePackRecord): string => {
  const payload = `${record.createdAtUtc}|${record.packId}`;
  return Buffer.from(`${check(payload)}|${payload}`).toString('base64url');
};
const decodeCursor = (cursor: string): { createdAtUtc: string; packId: string } => {
  const text = Buffer.from(cursor, 'base64url').toString();
  const [sum, createdAtUtc, packId, ...rest] = text.split('|');
  if (sum === undefined || createdAtUtc === undefined || packId === undefined || rest.length > 0 || sum !== check(`${createdAtUtc}|${packId}`)) throw new EvidencePackError('invalid-cursor');
  return { createdAtUtc, packId };
};
const newestFirst = (a: EvidencePackRecord, b: EvidencePackRecord): number => (a.createdAtUtc === b.createdAtUtc ? (a.packId === b.packId ? 0 : a.packId < b.packId ? -1 : 1) : a.createdAtUtc < b.createdAtUtc ? 1 : -1);

/** An in-memory store that keeps the rules of the interface; for tests of routes and of the suite itself. With `unavailable` it says so and rejects every call but `availability`. */
export function createStubEvidencePackStore(options: { readonly unavailable?: EvidenceUnavailableReason } = {}): EvidencePackStore {
  const packs = new Map<string, { record: EvidencePackRecord; bytes: Uint8Array }>();
  const damaged = new Set<string>();
  const guard = (): void => {
    if (options.unavailable !== undefined) throw new EvidenceUnavailableError(options.unavailable);
  };
  return {
    availability: (): EvidencePackStatus => (options.unavailable === undefined ? { available: true } : { available: false, reason: options.unavailable }),
    async append(input: EvidencePackInput, chunks, inTransaction) {
      guard();
      if (!isSafePackId(input.packId)) throw new EvidencePackError('invalid-id');
      if (!isValidPackInput(input)) throw new EvidencePackError('invalid-input');
      if (packs.has(input.packId)) throw new EvidencePackError('duplicate');
      const parts: Uint8Array[] = [];
      for await (const chunk of chunks) parts.push(chunk.slice());
      const bytes = Buffer.concat(parts);
      if (!isIntact(bytes, input.sha256)) throw new EvidencePackError('invalid-input');
      const record: EvidencePackRecord = { ...input, sizeBytes: bytes.byteLength, zipSha256: createHash('sha256').update(bytes).digest('hex') };
      // the step runs before the pack is kept, so a rejection leaves nothing, as a rolled-back transaction does
      await inTransaction?.({ ...record }, undefined);
      packs.set(input.packId, { record, bytes });
      return { ...record };
    },
    async readRecord(packId) {
      guard();
      if (!isSafePackId(packId)) throw new EvidencePackError('invalid-id');
      const held = packs.get(packId);
      return held === undefined ? undefined : { ...held.record };
    },
    async read(packId) {
      guard();
      if (!isSafePackId(packId)) throw new EvidencePackError('invalid-id');
      const held = packs.get(packId);
      return held === undefined ? undefined : { record: { ...held.record }, bytes: held.bytes.slice() };
    },
    async recordFinding(packId) {
      guard();
      if (!isSafePackId(packId)) throw new EvidencePackError('invalid-id');
      damaged.add(packId);
    },
    async findings(packIds) {
      guard();
      if (packIds.length > EVIDENCE_PACK_FINDINGS_MAX) throw new EvidencePackError('invalid-input');
      return new Set(packIds.filter((id) => damaged.has(id) && packs.has(id)));
    },
    async list(query: EvidencePackListQuery): Promise<EvidencePackPage> {
      guard();
      const after = query.cursor === undefined ? undefined : decodeCursor(query.cursor);
      const all = [...packs.values()].map((held) => held.record).filter((record) => (query.investigationId === undefined || record.investigationId === query.investigationId) && (query.createdBy === undefined || record.createdBy === query.createdBy)).sort(newestFirst);
      const rest = after === undefined ? all : all.filter((record) => newestFirst({ ...record }, { ...record, createdAtUtc: after.createdAtUtc, packId: after.packId }) > 0);
      const page = rest.slice(0, query.limit);
      const last = page.at(-1);
      return { packs: page.map((record) => ({ ...record })), ...(rest.length > page.length && last !== undefined ? { nextCursor: encodeCursor(last) } : {}) };
    },
  };
}
