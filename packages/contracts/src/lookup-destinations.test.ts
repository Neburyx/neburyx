import { describe, expect, it } from 'vitest';
import { errorResponseSchema } from './error-response.js';
import { lookupSendResponseSchema } from './lookup-destinations.js';
import { ERROR_TABLE } from './error-table.js';

const base = { destination: { id: 'd', label: 'L', host: 'h.example.test' }, retrievedAt: '2026-12-05T22:21:00.000Z', sizeBytes: 0, dispatched: true, parameterNames: ['name'] };

describe('the exact limits of a send answer', () => {
  it('carries the exact timeout only with timed-out and the exact cap only with too-large', () => {
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'timed-out', timeoutSeconds: 3, timeoutMs: 2500 }).success).toBe(true);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'too-large', maxResultKiB: 17, maxResultBytes: 16_385 }).success).toBe(true);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'timed-out', timeoutSeconds: 3 }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'too-large', maxResultKiB: 17 }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'not-found', timeoutMs: 2500 }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'not-found', maxResultBytes: 1 }).success).toBe(false);
  });

  it('keeps each deprecated rounded field in agreement with its exact field', () => {
    for (const [ms, seconds] of [[1000, 1], [2500, 3], [499, 1], [10_000, 10], [10_001, 10]] as const) {
      expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'timed-out', timeoutSeconds: seconds, timeoutMs: ms }).success).toBe(true);
    }
    for (const [bytes, kib] of [[1, 1], [1024, 1], [1025, 2], [16_384, 16], [16_385, 17]] as const) {
      expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'too-large', maxResultKiB: kib, maxResultBytes: bytes }).success).toBe(true);
    }
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'timed-out', timeoutSeconds: 3, timeoutMs: 10_000 }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'too-large', maxResultKiB: 16, maxResultBytes: 16_385 }).success).toBe(false);
  });

  it('lets an answer, a timeout and a too-large answer come only after dispatch, and a cancel or an unavailable lookup before it', () => {
    for (const outcome of ['not-found'] as const) expect(lookupSendResponseSchema.safeParse({ ...base, outcome, dispatched: false }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'timed-out', timeoutSeconds: 1, timeoutMs: 1000, dispatched: false }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'too-large', maxResultKiB: 1, maxResultBytes: 1024, dispatched: false }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'cancelled', dispatched: false }).success).toBe(true);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'cancelled', dispatched: true }).success).toBe(true);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'unavailable', code: 'connect-failed', dispatched: false }).success).toBe(true);
    const { dispatched: _left, ...without } = base;
    expect(lookupSendResponseSchema.safeParse({ ...without, outcome: 'cancelled' }).success).toBe(false);
  });

  it('keeps the deprecated flat lines in agreement with the rows', () => {
    const item = { number: 1, of: 1, origin: 'external', provenance: { provider: 'p', retrievedAt: 't' }, truncated: [] };
    const answer = { ...base, outcome: 'found' };
    const good = { ...item, lines: [{ indent: 0, text: 'Registry: status: open' }, { indent: 1, text: 'tags:' }], rows: [{ indent: 0, label: 'Registry: status', value: 'open' }, { indent: 1, label: 'tags', value: '' }] };
    expect(lookupSendResponseSchema.safeParse({ ...answer, items: [good] }).success).toBe(true);
    expect(lookupSendResponseSchema.safeParse({ ...answer, items: [{ ...good, lines: [{ indent: 0, text: 'Registry: status: shut' }, good.lines[1]] }] }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...answer, items: [{ ...good, rows: good.rows.slice(0, 1) }] }).success).toBe(false);
  });

  it('accepts an unrecorded send only with a consistent pair of sent and dispatched', () => {
    const body = (details: object) => ({ error: { code: 'AUDIT_UNAVAILABLE', message: ERROR_TABLE.AUDIT_UNAVAILABLE.message, retryable: false, traceId: 't', details } });
    for (const ok of [{ sent: false }, { sent: false, dispatched: false }, { sent: true, dispatched: true }, { sent: true, dispatched: false }]) expect(errorResponseSchema.safeParse(body(ok)).success, JSON.stringify(ok)).toBe(true);
    for (const bad of [{ sent: false, dispatched: true }, { sent: true }]) expect(errorResponseSchema.safeParse(body(bad)).success, JSON.stringify(bad)).toBe(false);
  });
});
