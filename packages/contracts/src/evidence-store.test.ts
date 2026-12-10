import { describe, expect, it } from 'vitest';
import { errorResponseSchema } from './error-response.js';
import { EVIDENCE_UNAVAILABLE_ENTRIES, ERROR_TABLE } from './error-table.js';
import { EVIDENCE_UNAVAILABLE_REASONS } from './error-codes.js';
import { evidencePackRecordSchema, evidencePackStatusSchema, EvidenceUnavailableError, isSafePackId } from './evidence-store.js';

const record = { packId: 'pack-1', investigationId: 'inv-1', sourceId: 'alpha', createdBy: 'person-1', createdAtUtc: '2026-12-10T10:00:00.000Z', sizeBytes: 1200, sha256: 'a'.repeat(64) };

describe('a pack record', () => {
  it('accepts a whole record and refuses an unknown field, a bad hash, a negative size and an unsafe id', () => {
    expect(evidencePackRecordSchema.safeParse(record).success).toBe(true);
    for (const bad of [{ ...record, path: '/x' }, { ...record, sha256: 'A'.repeat(64) }, { ...record, sizeBytes: -1 }, { ...record, packId: 'a/b' }, { ...record, packId: '' }]) {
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
    for (const bad of [{ available: false }, { available: false, reason: 'because' }, { available: true, reason: 'not-configured' }, { available: 'yes' }]) expect(evidencePackStatusSchema.safeParse(bad).success).toBe(false);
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
