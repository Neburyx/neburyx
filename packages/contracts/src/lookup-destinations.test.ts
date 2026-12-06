import { describe, expect, it } from 'vitest';
import { lookupSendResponseSchema } from './lookup-destinations.js';

const base = { destination: { id: 'd', label: 'L', host: 'h.example.test' }, retrievedAt: '2026-12-05T22:21:00.000Z', sizeBytes: 0, parameterNames: ['name'] };

describe('the exact limits of a send answer', () => {
  it('carries the exact timeout only with timed-out and the exact cap only with too-large', () => {
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'timed-out', timeoutSeconds: 3, timeoutMs: 2500 }).success).toBe(true);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'too-large', maxResultKiB: 17, maxResultBytes: 16_385 }).success).toBe(true);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'timed-out', timeoutSeconds: 3 }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'too-large', maxResultKiB: 17 }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'not-found', timeoutMs: 2500 }).success).toBe(false);
    expect(lookupSendResponseSchema.safeParse({ ...base, outcome: 'not-found', maxResultBytes: 1 }).success).toBe(false);
  });
});
