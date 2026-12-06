import { describe, expect, it } from 'vitest';
import { errorResponseSchema } from './error-response.js';
import { lookupSendResponseSchema } from './lookup-destinations.js';
import { ERROR_TABLE } from './error-table.js';

const base = { destination: { id: 'd', label: 'L', host: 'h.example.test' }, retrievedAt: '2026-12-05T22:21:00.000Z', sizeBytes: 0, dispatched: 'yes', parameterNames: ['name'] };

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

  it('ties each outcome to what the host knows of the dispatch', () => {
    const answer = (outcome: string, dispatched: string, extra: object = {}) => lookupSendResponseSchema.safeParse({ ...base, outcome, dispatched, ...extra }).success;
    const timed = { timeoutSeconds: 1, timeoutMs: 1000 };
    const large = { maxResultKiB: 1, maxResultBytes: 1024 };
    expect(answer('not-found', 'yes')).toBe(true);
    expect(answer('not-found', 'unknown')).toBe(false);
    expect(answer('not-found', 'no')).toBe(false);
    expect(answer('timed-out', 'yes', timed)).toBe(true);
    expect(answer('timed-out', 'unknown', timed)).toBe(true);
    expect(answer('timed-out', 'no', timed)).toBe(false);
    expect(answer('too-large', 'no', large)).toBe(false);
    expect(answer('too-large', 'unknown', large)).toBe(true);
    for (const state of ['no', 'unknown', 'yes']) expect(answer('cancelled', state)).toBe(true);
    expect(answer('unavailable', 'no', { code: 'connect-failed' })).toBe(true);
    expect(answer('cancelled', 'true')).toBe(false);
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
    for (const ok of [{ sent: false }, { sent: false, dispatched: 'no' }, { sent: true, dispatched: 'yes' }, { sent: true, dispatched: 'unknown' }, { sent: true, dispatched: 'no' }]) expect(errorResponseSchema.safeParse(body(ok)).success, JSON.stringify(ok)).toBe(true);
    for (const bad of [{ sent: false, dispatched: 'yes' }, { sent: false, dispatched: 'unknown' }, { sent: true }, { sent: true, dispatched: true }]) expect(errorResponseSchema.safeParse(body(bad)).success, JSON.stringify(bad)).toBe(false);
  });
});
