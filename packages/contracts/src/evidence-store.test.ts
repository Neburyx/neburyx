import { describe, expect, it } from 'vitest';
import { errorResponseSchema } from './error-response.js';
import { EVIDENCE_UNAVAILABLE_ENTRIES, ERROR_TABLE } from './error-table.js';
import { EVIDENCE_UNAVAILABLE_REASONS } from './error-codes.js';
import { evidencePackRecordSchema, evidencePackStatusSchema, EvidenceUnavailableError, isSafePackId } from './evidence-store.js';

const record = { packId: 'pack-1', investigationId: 'inv-1', sourceId: 'alpha', createdBy: 'person-1', createdAtUtc: '2026-12-10T10:00:00.000Z', sizeBytes: 1200, sha256: 'a'.repeat(64), zipSha256: 'b'.repeat(64), sourceIdentityHash: 'c'.repeat(64), policyVersion: '7' };

describe('a pack record', () => {
  it('accepts a whole record and refuses an unknown field, a bad hash, a negative size and an unsafe id', () => {
    expect(evidencePackRecordSchema.safeParse(record).success).toBe(true);
    // a record from before the three columns holds nulls and is still a record
    expect(evidencePackRecordSchema.safeParse({ ...record, zipSha256: null, sourceIdentityHash: null, policyVersion: null }).success).toBe(true);
    for (const bad of [{ ...record, path: '/x' }, { ...record, sha256: 'A'.repeat(64) }, { ...record, sizeBytes: -1 }, { ...record, packId: 'a/b' }, { ...record, packId: '' }, { ...record, zipSha256: 'B'.repeat(64) }, { ...record, sourceIdentityHash: 'c'.repeat(63) }, { ...record, policyVersion: undefined }]) {
      expect(evidencePackRecordSchema.safeParse(bad).success).toBe(false);
    }
  });
});

describe('a pack id', () => {
  it.each(['pack-1', 'a', 'A.b_c-9', 'x'.repeat(100)])('is safe: %s', (id) => expect(isSafePackId(id)).toBe(true));
  it.each(['', 'status', '../x', 'a/b', 'a b', '-x', '.x', 'x'.repeat(101), 'é'])('is not safe: %j', (id) => expect(isSafePackId(id)).toBe(false));
});

describe('the status answer', () => {
  it('is available alone or unavailable with one reason of the closed set, and nothing else', () => {
    expect(evidencePackStatusSchema.safeParse({ available: true }).success).toBe(true);
    for (const reason of EVIDENCE_UNAVAILABLE_REASONS) expect(evidencePackStatusSchema.safeParse({ available: false, reason }).success).toBe(true);
    const keyId = 'f'.repeat(64);
    expect(evidencePackStatusSchema.safeParse({ available: true, keyId }).success).toBe(true);
    for (const bad of [{ available: false }, { available: false, reason: 'because' }, { available: true, reason: 'not-configured' }, { available: 'yes' }, { available: true, keyId: 'abc' }, { available: true, keyId, key: 'x' }, { available: false, reason: 'not-configured', keyId }]) expect(evidencePackStatusSchema.safeParse(bad).success).toBe(false);
  });
});

describe('the error EVIDENCE_UNAVAILABLE', () => {
  it('is a 503 that cannot be retried, with a sentence for each reason, and carries the reason of its error class', () => {
    expect(ERROR_TABLE.EVIDENCE_UNAVAILABLE).toMatchObject({ status: 503, retryable: false });
    for (const reason of EVIDENCE_UNAVAILABLE_REASONS) {
      const entry = EVIDENCE_UNAVAILABLE_ENTRIES[reason];
      const body = { error: { code: 'EVIDENCE_UNAVAILABLE', message: entry.message, retryable: entry.retryable, traceId: 't-1', details: { reason } } };
      expect(errorResponseSchema.safeParse(body).success).toBe(true);
      expect(new EvidenceUnavailableError(reason).reason).toBe(reason);
    }
    expect(errorResponseSchema.safeParse({ error: { code: 'EVIDENCE_UNAVAILABLE', message: 'x', retryable: false, traceId: 't-1', details: { reason: 'not-configured' } } }).success).toBe(false);
  });
});

describe('the error EVIDENCE_PACK_DAMAGED', () => {
  const body = (details?: unknown) => ({ error: { code: 'EVIDENCE_PACK_DAMAGED', message: ERROR_TABLE.EVIDENCE_PACK_DAMAGED.message, retryable: false, traceId: 't-1', ...(details === undefined ? {} : { details }) } });

  it('is a 500 that is not retryable, with one fixed sentence', () => {
    expect(ERROR_TABLE.EVIDENCE_PACK_DAMAGED).toMatchObject({ status: 500, retryable: false });
    expect(errorResponseSchema.safeParse(body()).success).toBe(true);
  });

  it('refuses a response with any details, an empty object and every recognised field included', () => {
    for (const details of [{}, { reason: 'integrity' }, { sent: true }, { retryAfterMs: 1 }]) expect(errorResponseSchema.safeParse(body(details)).success).toBe(false);
  });
});
