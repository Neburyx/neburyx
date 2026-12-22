import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { DEFAULT_SEAL_PAGE_SIZE, verifyAuditRange, type VerifyOptions, type VerifyPool } from './verify-audit.js';
import { AuditVerifyError } from './verify-findings.js';

interface Script {
  readonly failOn?: string;
  readonly failWith?: unknown;
  readonly failRollback?: boolean;
}

function fakePool(script: Script = {}) {
  const seen: string[] = [];
  const released: (boolean | undefined)[] = [];
  const listeners = { added: 0, removed: 0 };
  let connected = 0;
  const client = Object.assign(new EventEmitter(), {
    on(event: string, listener: () => void) {
      if (event === 'error') listeners.added += 1;
      return EventEmitter.prototype.on.call(this, event, listener);
    },
    removeListener(event: string, listener: () => void) {
      if (event === 'error') listeners.removed += 1;
      return EventEmitter.prototype.removeListener.call(this, event, listener);
    },
    query: (text: string) => {
      seen.push(text);
      if (text === 'ROLLBACK' && script.failRollback === true) return Promise.reject(new Error('the connection is gone'));
      if (script.failOn !== undefined && text.includes(script.failOn)) return Promise.reject(script.failWith ?? new Error('the connection is gone'));
      if (text.includes('clock_timestamp')) return Promise.resolve({ rows: [{ instant: '1800000000000000' }] });
      if (text.includes('EXISTS')) return Promise.resolve({ rows: [{ held: false }] });
      return Promise.resolve({ rows: [] });
    },
    release: (discard?: boolean) => void released.push(discard),
  });
  const pool: VerifyPool = {
    connect: () => {
      connected += 1;
      // the fake answers only the statements the check sends, and has none of the driver's other members
      return Promise.resolve(client as never);
    },
  };
  return { pool, seen, released, listeners, client, connected: () => connected };
}

const sqlState = (code: string): Error => Object.assign(new Error('a database error with SECRET text'), { code });

describe('the options of a check', () => {
  it.each<[string, VerifyOptions]>([
    ['a page size of 0', { sealPageSize: 0 }],
    ['a page size above the limit', { sealPageSize: DEFAULT_SEAL_PAGE_SIZE + 1 }],
    ['a page size that is not a whole number', { sealPageSize: 1.5 }],
    ['a page size that is not a number', { sealPageSize: Number.NaN }],
    ['a start before the year 0001', { fromMicros: -62_135_596_800_000_001n }],
    ['an end before the year 0001', { toMicros: -62_135_596_900_000_000n }],
    ['a start that is not a date', { fromMicros: 253_402_300_800_000_000n }],
    ['an end that is not a date', { toMicros: 9_000_000_000_000_000_000n }],
  ])('are refused with a fixed error, before a connection is made, for %s', async (_name, options) => {
    const { pool, connected } = fakePool();
    const error = await verifyAuditRange(pool, options).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AuditVerifyError);
    expect(error).toMatchObject({ code: 'OPTIONS_INVALID' });
    expect(connected()).toBe(0);
  });

  it('are refused for a public key that is not an Ed25519 public key, before a connection is made', async () => {
    const { pool, connected } = fakePool();
    await expect(verifyAuditRange(pool, { publicKeys: ['-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----'] })).rejects.toMatchObject({ code: 'KEY_INVALID' });
    expect(connected()).toBe(0);
  });
});

describe('the connection of a check', () => {
  it('is rolled back and given back whole after a clean run, with an error listener for the whole checkout', async () => {
    const { pool, seen, released, listeners } = fakePool();
    expect(await verifyAuditRange(pool)).toEqual({ outcome: 'nothing-to-check', trailHoldsEvents: false });
    expect(seen.at(0)).toBe('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    expect(seen.at(1)).toContain('LOCK TABLE public.audit_events IN ACCESS SHARE MODE');
    expect(seen.at(2)).toContain('clock_timestamp');
    expect(seen.at(2)).toContain(`set_config('TimeZone', 'UTC', true)`);
    expect(seen.at(2)).toContain(`set_config('DateStyle', 'ISO, YMD', true)`);
    expect(seen.at(-1)).toBe('ROLLBACK');
    expect(released).toEqual([false]);
    expect(listeners).toEqual({ added: 1, removed: 1 });
  });

  it('is dropped, not given back, when the error has no SQLSTATE, as when the backend ended', async () => {
    const { pool, released, listeners } = fakePool({ failOn: 'LOCK TABLE' });
    await expect(verifyAuditRange(pool)).rejects.toMatchObject({ code: 'VERIFY_FAILED' });
    expect(released).toEqual([true]);
    expect(listeners).toEqual({ added: 1, removed: 1 });
  });

  it('is rolled back and given back when the database refused a statement with a SQLSTATE, as a timeout does', async () => {
    const { pool, seen, released } = fakePool({ failOn: 'audit_seals', failWith: sqlState('57014') });
    const error = await verifyAuditRange(pool).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'VERIFY_FAILED' });
    expect(String(error)).not.toContain('SECRET');
    expect(seen.at(-1)).toBe('ROLLBACK');
    expect(released).toEqual([false]);
  });

  it('is dropped when the rollback itself fails', async () => {
    const { pool, released } = fakePool({ failOn: 'audit_seals', failWith: sqlState('57014'), failRollback: true });
    await expect(verifyAuditRange(pool)).rejects.toMatchObject({ code: 'VERIFY_FAILED' });
    expect(released).toEqual([true]);
  });

  it('is dropped, and the run is a fixed error, when an error event came from it during the run, which is not an uncaught error', async () => {
    const fake = fakePool();
    // the same fake, whose answers are replaced for this test
    fake.client.query = ((text: string) => {
      if (text.includes('clock_timestamp')) fake.client.emit('error', new Error('terminating connection'));
      if (text.includes('clock_timestamp')) return Promise.resolve({ rows: [{ instant: '1' }] });
      return Promise.resolve({ rows: text.includes('EXISTS') ? [{ held: false }] : [] });
    }) as never;
    await expect(verifyAuditRange(fake.pool)).rejects.toMatchObject({ code: 'VERIFY_FAILED' });
    expect(fake.released).toEqual([true]);
  });

  it('is a fixed error, without the message of the pool, when no connection can be made', async () => {
    const pool: VerifyPool = { connect: () => Promise.reject(new Error('connect ECONNREFUSED postgres://login:SECRET@host/db')) };
    const error = await verifyAuditRange(pool).catch((caught: unknown) => caught);
    expect(error).toMatchObject({ code: 'VERIFY_FAILED' });
    expect(String(error)).not.toContain('SECRET');
  });
});
