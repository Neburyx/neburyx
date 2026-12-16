import { describe, expect, it } from 'vitest';
import { readyResponseSchema } from './ready.js';

describe('readyResponseSchema', () => {
  const audit = { written: 3, failed: 1, dropped: 0, queued: 2 };
  const auditPartitions = { usable: 3, status: 'ok' };
  it('accepts a ready and a not ready answer', () => {
    expect(readyResponseSchema.safeParse({ status: 'ready', checks: { database: 'ok', migrations: 'ok', auditAppend: 'ok' }, sources: { reachable: 1, unreachable: 0, unknown: 0 }, audit, auditPartitions }).success).toBe(true);
    expect(readyResponseSchema.safeParse({ status: 'not_ready', checks: { database: 'ok', migrations: 'pending', auditAppend: 'rejecting' }, sources: { reachable: 0, unreachable: 2, unknown: 1 }, audit, auditPartitions: { usable: 1, status: 'low' } }).success).toBe(true);
    expect(readyResponseSchema.safeParse({ status: 'not_ready', checks: { database: 'unreachable', migrations: 'unknown', auditAppend: 'unknown' }, sources: { reachable: 0, unreachable: 0, unknown: 0 }, audit, auditPartitions: { usable: null, status: 'unknown' } }).success).toBe(true);
  });

  const sources = { reachable: 1, unreachable: 0, unknown: 0 };
  const checks = { database: 'ok', migrations: 'ok', auditAppend: 'ok' };

  it.each([
    ['an unknown status', { status: 'up', checks, sources }],
    ['an unknown check state', { status: 'ready', checks: { ...checks, database: 'slow' }, sources }],
    ['an unknown audit append state', { status: 'ready', checks: { ...checks, auditAppend: 'stuck' }, sources }],
    ['no audit append check', { status: 'ready', checks: { database: 'ok', migrations: 'ok' }, sources }],
    ['a missing check', { status: 'ready', checks: { database: 'ok', auditAppend: 'ok' }, sources }],
    ['an unknown migrations state', { status: 'ready', checks: { ...checks, migrations: 'late' }, sources }],
    ['a field it does not define', { status: 'ready', checks, sources, host: 'db' }],
    ['no sources member', { status: 'ready', checks }],
    ['a source ID in the counts', { status: 'ready', checks, sources: { ...sources, alpha: 1 } }],
    ['a negative count', { status: 'ready', checks, sources: { ...sources, unknown: -1 } }],
    ['a count that is not whole', { status: 'ready', checks, sources: { ...sources, reachable: 1.5 } }],
    ['a missing count', { status: 'ready', checks, sources: { reachable: 1, unreachable: 0 } }],
    ['a source count inside the checks', { status: 'ready', checks: { ...checks, sources: 'ok' }, sources }],
  ])('rejects %s', (_name, value) => {
    expect(readyResponseSchema.safeParse({ audit, auditPartitions, ...value }).success).toBe(false);
  });

  it.each([
    ['no audit member', {}],
    ['a negative audit count', { audit: { ...audit, failed: -1 } }],
    ['an audit count that is not whole', { audit: { ...audit, dropped: 1.5 } }],
    ['a missing audit count', { audit: { written: 1, failed: 0, dropped: 0 } }],
    ['a field in the audit block it does not define', { audit: { ...audit, sink: 'stdout' } }],
  ])('rejects %s', (_name, extra) => {
    expect(readyResponseSchema.safeParse({ status: 'ready', checks, sources, auditPartitions, ...extra }).success).toBe(false);
  });
});

describe('the audit partitions of readyResponseSchema', () => {
  const body = { status: 'ready', checks: { database: 'ok', migrations: 'ok', auditAppend: 'ok' }, sources: { reachable: 0, unreachable: 0, unknown: 0 }, audit: { written: 0, failed: 0, dropped: 0, queued: 0 } };

  it.each([
    ['three usable', { usable: 3, status: 'ok' }],
    ['one usable', { usable: 1, status: 'low' }],
    ['none known', { usable: null, status: 'unknown' }],
  ])('accepts %s', (_name, auditPartitions) => {
    expect(readyResponseSchema.safeParse({ ...body, auditPartitions }).success).toBe(true);
  });

  it.each([
    ['no auditPartitions member', undefined],
    ['a negative count', { usable: -1, status: 'low' }],
    ['a count that is not whole', { usable: 1.5, status: 'low' }],
    ['a state it does not define', { usable: 3, status: 'fine' }],
    ['a missing count', { status: 'ok' }],
    ['a missing state', { usable: 3 }],
    ['a field it does not define', { usable: 3, status: 'ok', names: [] }],
  ])('rejects %s', (_name, auditPartitions) => {
    expect(readyResponseSchema.safeParse(auditPartitions === undefined ? body : { ...body, auditPartitions }).success).toBe(false);
  });
});
