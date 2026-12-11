import { z } from 'zod';
import type { AuditTransaction } from './audit.js';
import { EVIDENCE_UNAVAILABLE_REASONS, type EvidenceUnavailableReason } from './error-codes.js';

/** The names of the two settings that turn evidence packs on; the start reads them to decide whether the evidence code is wanted. */
export const EVIDENCE_SETTING_NAMES = {
  signingKeyFile: 'NEBURYX_EVIDENCE_SIGNING_KEY_FILE',
  storeDirectory: 'NEBURYX_EVIDENCE_STORE_DIR',
} as const;

const MAX_PACK_ID_CHARACTERS = 100;
/** The path of the route that says whether packs are available; no pack can have this name. */
const RESERVED_PACK_ID = 'status';
const SAFE_PACK_ID = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

/** A pack id is safe to use as a file name and as a path segment: 1 to 100 letters, digits, dots, hyphens and underscores, starting with a letter or digit, and not the name of the status route. */
export const isSafePackId = (value: string): boolean => value.length <= MAX_PACK_ID_CHARACTERS && SAFE_PACK_ID.test(value) && value !== RESERVED_PACK_ID;

const text = z.string().min(1);

/** What the store keeps of a pack besides its bytes. `sha256` is the hash of the pack's `SHA256SUMS` in hex, the pack hash, kept outside the pack. */
export const evidencePackRecordSchema = z.strictObject({
  packId: text.refine(isSafePackId),
  investigationId: text,
  sourceId: text,
  createdBy: text,
  /** UTC, ISO 8601 with milliseconds (as `Date.toISOString` writes it): a store returns it as it was given. */
  createdAtUtc: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
  sizeBytes: z.number().int().nonnegative(),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** The identity of the investigation's source and the policy version text the pack was captured under, and the SHA-256 of the whole stored file: `null` only on a row made before they were recorded, which is never delivered. */
  sourceIdentityHash: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
  policyVersion: text.nullable(),
  zipSha256: z.string().regex(/^[0-9a-f]{64}$/).nullable(),
});

export type EvidencePackRecord = z.infer<typeof evidencePackRecordSchema>;

/** The answer of the route that says whether evidence packs are available. An available answer names the signing key by its public fingerprint, the id a pack's signature file names; never the key. */
export const evidencePackStatusSchema = z.union([z.strictObject({ available: z.literal(true), keyId: z.string().regex(/^[0-9a-f]{64}$/).optional() }), z.strictObject({ available: z.literal(false), reason: z.enum(EVIDENCE_UNAVAILABLE_REASONS) })]);

export type EvidencePackStatus = z.infer<typeof evidencePackStatusSchema>;

/** A store that cannot work says why; the routes of later features answer it as the error code `EVIDENCE_UNAVAILABLE`. */
export class EvidenceUnavailableError extends Error {
  constructor(readonly reason: EvidenceUnavailableReason) {
    super(`evidence packs are unavailable: ${reason}`);
    this.name = 'EvidenceUnavailableError';
  }
}

export const EVIDENCE_PACK_ERROR_CODES = ['duplicate', 'invalid-id', 'invalid-input', 'invalid-cursor', 'integrity'] as const;

/** A store refuses a call that it cannot honour: an id already stored, an id or a record field that is not valid, a cursor it did not issue, or a stored pack that no longer matches its record. The message holds no value of the pack. */
export class EvidencePackError extends Error {
  constructor(readonly code: (typeof EVIDENCE_PACK_ERROR_CODES)[number]) {
    super(`evidence pack refused: ${code}`);
    this.name = 'EvidencePackError';
  }
}

/**
 * Runs after the record is inserted and before it is committed, with the transaction the insert is in and the record: a write it makes commits with the record or not at all, and a rejection rolls the record back and removes the pack file.
 * A store that has no transaction of its own (a stub) calls it with no transaction, after its own write.
 */
export type EvidencePackTransactionStep = (record: EvidencePackRecord, transaction: AuditTransaction | undefined) => Promise<void>;

/** What a caller states when it appends a pack; the store adds the size and the hash of the whole file, and the two recorded values are never null. */
export type EvidencePackInput = Omit<EvidencePackRecord, 'sizeBytes' | 'zipSha256' | 'sourceIdentityHash' | 'policyVersion'> & { readonly sourceIdentityHash: string; readonly policyVersion: string };

/** Whether the fields a caller states fit the record: a store refuses an input that does not, as `invalid-input`, before anything is written. */
export const isValidPackInput = (input: EvidencePackInput): boolean => evidencePackRecordSchema.safeParse({ ...input, sizeBytes: 0, zipSha256: null }).success && input.sourceIdentityHash !== null && input.policyVersion !== null;

export interface EvidencePackListQuery {
  /** Only the packs of this investigation; absent, every pack the store holds (the route that lists narrows it to what the caller may see). */
  readonly investigationId?: string;
  /** Only the packs made by this person (the `createdBy` of the record). */
  readonly createdBy?: string;
  readonly limit: number;
  readonly cursor?: string;
}

export interface EvidencePackPage {
  readonly packs: readonly EvidencePackRecord[];
  /** Absent on the last page. */
  readonly nextCursor?: string;
}

/**
 * Where evidence packs are kept: written once and read back byte for byte. There is no member that changes a stored pack and none that removes one; the one removal, the retention purge, is added with its own member.
 * Every member but `availability` rejects with `EvidenceUnavailableError` when the store is not available.
 */
export interface EvidencePackStore {
  availability(): EvidencePackStatus;
  /** Stores a pack and returns its record; rejects with `EvidencePackError` `duplicate` when the id is already stored, leaving the stored pack as it was. */
  append(input: EvidencePackInput, chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>, inTransaction?: EvidencePackTransactionStep): Promise<EvidencePackRecord>;
  /** The record of a stored pack, or undefined when there is none; reads no pack file. */
  readRecord(packId: string): Promise<EvidencePackRecord | undefined>;
  /** The record and the bytes of a stored pack, or undefined when there is none; rejects with `EvidencePackError` `integrity` when the stored bytes no longer match the record. */
  read(packId: string): Promise<{ readonly record: EvidencePackRecord; readonly bytes: Uint8Array } | undefined>;
  /** Newest first, ties by id. */
  list(query: EvidencePackListQuery): Promise<EvidencePackPage>;
  /** Records, once, that the stored copy of a pack was found changed; a second call for the same pack changes nothing. Nothing removes a finding. */
  recordFinding(packId: string): Promise<void>;
  /** Of the given pack ids (at most `EVIDENCE_PACK_FINDINGS_MAX`), those that have a finding; reads no pack file. */
  findings(packIds: readonly string[]): Promise<ReadonlySet<string>>;
}

/** The most pack ids one `findings` read takes: a page of the list is never longer. */
export const EVIDENCE_PACK_FINDINGS_MAX = 100;
