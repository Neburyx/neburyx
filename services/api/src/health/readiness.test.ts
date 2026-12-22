import type { ReadyChecks } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { AuditStoreState } from '../db/readiness-repository.js';
import { auditStoreStateOf } from '../db/readiness-repository.js';
import { readinessReport } from '../testing/readiness.js';
import { parseReadinessLimit, probeStepMs, readinessResponse, runReadiness } from './readiness.js';

const NO_SOURCES = { reachable: 0, unreachable: 0, unknown: 0 };
const NO_AUDIT = { written: 0, failed: 0, dropped: 0, queued: 0 };
const PARTITIONS = { usable: 3, status: 'ok' } as const;
const NO_PARTITIONS = { usable: null, status: 'unknown' } as const;
const NO_RETENTION = { status: 'unknown', blockedMonths: null } as const;
const OFF = { status: 'off', blockedMonths: null } as const;
const TAKING: AuditStoreState = { append: 'ok', partitions: PARTITIONS };
const KEPT = { status: 'ok', blockedMonths: 0 } as const;

describe('readinessResponse', () => {
  it('is ready with 200 only when every check is ok', () => {
    expect(readinessResponse(readinessReport({ database: 'ok', migrations: 'ok' }), NO_SOURCES, NO_AUDIT, false)).toEqual({
      statusCode: 200,
      body: { status: 'ready', checks: { database: 'ok', migrations: 'ok', auditAppend: 'ok' }, sources: NO_SOURCES, audit: NO_AUDIT, auditPartitions: PARTITIONS, auditRetention: OFF },
    });
    expect(readinessResponse(readinessReport({ database: 'ok', migrations: 'pending' }), NO_SOURCES, NO_AUDIT, false)).toEqual({
      statusCode: 503,
      body: { status: 'not_ready', checks: { database: 'ok', migrations: 'pending', auditAppend: 'ok' }, sources: NO_SOURCES, audit: NO_AUDIT, auditPartitions: PARTITIONS, auditRetention: OFF },
    });
  });

  it('is not ready when the audit store rejects appends or cannot say, and is ready with few partitions left', () => {
    expect(readinessResponse(readinessReport({ database: 'ok', migrations: 'ok' }, 'rejecting'), NO_SOURCES, NO_AUDIT, false).statusCode).toBe(503);
    expect(readinessResponse(readinessReport({ database: 'ok', migrations: 'ok' }, 'unknown'), NO_SOURCES, NO_AUDIT, false).statusCode).toBe(503);
    const low = { checks: { database: 'ok', migrations: 'ok', auditAppend: 'ok' } satisfies ReadyChecks, auditPartitions: { usable: 1, status: 'low' } as const, auditRetention: NO_RETENTION };
    expect(readinessResponse(low, NO_SOURCES, NO_AUDIT, false)).toMatchObject({ statusCode: 200, body: { status: 'ready', auditPartitions: { usable: 1, status: 'low' } } });
  });

  it('does not let the sources change the status', () => {
    const down = { reachable: 0, unreachable: 3, unknown: 0 };
    expect(readinessResponse(readinessReport({ database: 'ok', migrations: 'ok' }), down, NO_AUDIT, false)).toMatchObject({ statusCode: 200, body: { status: 'ready', sources: down } });
    expect(readinessResponse(readinessReport({ database: 'unreachable', migrations: 'unknown' }, 'unknown'), down, NO_AUDIT, false).statusCode).toBe(503);
  });
});

describe('the audit counts of readinessResponse', () => {
  it('report the counters beside the checks and never change the status, however many events failed or were dropped', () => {
    const lossy = { written: 5, failed: 40, dropped: 900, queued: 1000 };
    expect(readinessResponse(readinessReport({ database: 'ok', migrations: 'ok' }), NO_SOURCES, lossy, false)).toMatchObject({ statusCode: 200, body: { status: 'ready', audit: lossy } });
    expect(readinessResponse(readinessReport({ database: 'unreachable', migrations: 'unknown' }, 'unknown'), NO_SOURCES, lossy, false).statusCode).toBe(503);
  });
});

describe('runReadiness', () => {
  const never = (): Promise<never> => new Promise(() => undefined);
  const steps = (over: Partial<Parameters<typeof runReadiness>[0]> = {}): Parameters<typeof runReadiness>[0] => ({ ping: () => Promise.resolve(), migrations: () => Promise.resolve('ok'), auditStore: () => Promise.resolve(TAKING), auditRetention: () => Promise.resolve(KEPT), ...over });

  it('reports every check from the steps when they finish in time', async () => {
    expect(await runReadiness(steps({ migrations: () => Promise.resolve('pending') }), 100)).toEqual({
      checks: { database: 'ok', migrations: 'pending', auditAppend: 'ok' },
      auditPartitions: PARTITIONS,
      auditRetention: KEPT,
    });
  });

  it('reports what the audit store said, a rejection and few partitions included', async () => {
    const rejecting: AuditStoreState = { append: 'rejecting', partitions: { usable: 1, status: 'low' } };
    expect(await runReadiness(steps({ auditStore: () => Promise.resolve(rejecting) }), 100)).toEqual({
      checks: { database: 'ok', migrations: 'ok', auditAppend: 'rejecting' },
      auditPartitions: { usable: 1, status: 'low' },
      auditRetention: KEPT,
    });
  });

  it('reports the database unreachable and the rest unknown when the ping fails', async () => {
    expect(await runReadiness(steps({ ping: () => Promise.reject(new Error('down')) }), 100)).toEqual({
      checks: { database: 'unreachable', migrations: 'unknown', auditAppend: 'unknown' },
      auditPartitions: NO_PARTITIONS,
      auditRetention: NO_RETENTION,
    });
  });

  it('keeps the database ok and reports the rest unknown when only the migration step runs out of time', async () => {
    const started = Date.now();
    const report = await runReadiness(steps({ migrations: never }), 50);
    expect(report).toEqual({ checks: { database: 'ok', migrations: 'unknown', auditAppend: 'unknown' }, auditPartitions: NO_PARTITIONS, auditRetention: NO_RETENTION });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('keeps the migrations it found and reports the audit store unknown when only that step runs out of time, inside the limit', async () => {
    const started = Date.now();
    const report = await runReadiness(steps({ auditStore: never }), 50);
    expect(report).toEqual({ checks: { database: 'ok', migrations: 'ok', auditAppend: 'unknown' }, auditPartitions: NO_PARTITIONS, auditRetention: NO_RETENTION });
    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('answers every check when only the retention is slow to answer, and says unknown of it', async () => {
    const report = await runReadiness(steps({ auditRetention: never }), 50);
    expect(report).toEqual({ checks: { database: 'ok', migrations: 'ok', auditAppend: 'ok' }, auditPartitions: PARTITIONS, auditRetention: NO_RETENTION });
    expect(readinessResponse(report, NO_SOURCES, NO_AUDIT, true).statusCode).toBe(200);
  });

  it('reports the database unreachable when the ping itself runs out of time', async () => {
    expect(await runReadiness(steps({ ping: never }), 50)).toEqual({
      checks: { database: 'unreachable', migrations: 'unknown', auditAppend: 'unknown' },
      auditPartitions: NO_PARTITIONS,
      auditRetention: NO_RETENTION,
    });
  });

  it('keeps the database ok when the migration step fails', async () => {
    expect(await runReadiness(steps({ migrations: () => Promise.reject(new Error('x')) }), 100)).toEqual({
      checks: { database: 'ok', migrations: 'unknown', auditAppend: 'unknown' },
      auditPartitions: NO_PARTITIONS,
      auditRetention: NO_RETENTION,
    });
  });
});
describe('probeStepMs', () => {
  it.each([
    [2000, 1500],
    [500, 250],
    [60_000, 59_500],
  ])('is the step of a %i ms limit: %i ms', (limit, step) => {
    expect(probeStepMs(limit)).toBe(step);
  });
});

describe('parseReadinessLimit', () => {
  it('is 2 000 ms when absent or empty', () => {
    expect(parseReadinessLimit(undefined)).toBe(2000);
    expect(parseReadinessLimit('')).toBe(2000);
  });

  it.each(['500', '2000', '60000'])('accepts %s', (value) => {
    expect(parseReadinessLimit(value)).toBe(Number(value));
  });

  it.each(['499', '60001', '1e3', 'x', ' 2000'])('refuses %j', (value) => {
    expect(parseReadinessLimit(value)).toBeUndefined();
  });
});

describe('the audit retention of readinessResponse', () => {
  const ready = readinessReport({ database: 'ok', migrations: 'ok' });
  const blocked = { ...ready, auditRetention: { status: 'blocked', blockedMonths: 2 } as const };

  it('is what the store said where a sign-in mode is set, and off where none is, without changing the status', () => {
    expect(readinessResponse(blocked, NO_SOURCES, NO_AUDIT, true)).toMatchObject({ statusCode: 200, body: { status: 'ready', auditRetention: { status: 'blocked', blockedMonths: 2 } } });
    expect(readinessResponse(blocked, NO_SOURCES, NO_AUDIT, false).body.auditRetention).toEqual(OFF);
  });
});

describe('auditStoreStateOf', () => {
  it.each([
    [{ sealed_ahead: false, current_month: 1, usable: 3 }, { append: 'ok', partitions: { usable: 3, status: 'ok' } }],
    [{ sealed_ahead: false, current_month: 1, usable: 2 }, { append: 'ok', partitions: { usable: 2, status: 'ok' } }],
    [{ sealed_ahead: false, current_month: 1, usable: 1 }, { append: 'ok', partitions: { usable: 1, status: 'low' } }],
    [{ sealed_ahead: true, current_month: 1, usable: 3 }, { append: 'rejecting', partitions: { usable: 3, status: 'ok' } }],
    [{ sealed_ahead: false, current_month: 0, usable: 2 }, { append: 'rejecting', partitions: { usable: 2, status: 'ok' } }],
    [{ sealed_ahead: false, current_month: 0, usable: 0 }, { append: 'rejecting', partitions: { usable: 0, status: 'low' } }],
  ])('turns the facts %j into %j', (facts, state) => {
    expect(auditStoreStateOf(facts)).toEqual(state);
  });
});
