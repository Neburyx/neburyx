import type { AuditEvent, AuditSinkContext } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAuditStore, StoreProbeError, StoreSinkError, type StorePool } from './store-sink.js';

const EVENT: AuditEvent = { actorId: '0190c1a0-0000-7000-8000-000000000001', actorRole: 'investigator', action: 'entity.load', result: 'success', sourceId: 'demo', traceId: 'tr-1' };

interface Call {
  readonly via: 'pool' | 'client';
  readonly text: string;
  readonly values?: readonly unknown[];
}

function rig(options: { readonly query?: (text: string) => Promise<unknown>; readonly connect?: () => Promise<void> } = {}) {
  const calls: Call[] = [];
  const released: boolean[] = [];
  let ended = 0;
  let errorListener: (() => void) | undefined;
  const pool: StorePool = {
    query: (text, values) => (calls.push({ via: 'pool', text, values }), options.query?.(text) ?? Promise.resolve()),
    connect: async () => {
      await options.connect?.();
      return {
        query: (text, values) => (calls.push({ via: 'client', text, ...(values === undefined ? {} : { values }) }), options.query?.(text) ?? Promise.resolve()),
        release: (broken) => void released.push(broken === true),
      };
    },
    end: () => (ended += 1, Promise.resolve()),
    on: (_event, listener) => void (errorListener = listener),
  };
  const context: AuditSinkContext = { databaseUrl: 'postgres://app@db.example.test/neburyx', poolSize: 4, connectionTimeoutMs: 100, statementTimeoutMs: 200, queryTimeoutMs: 300, newId: () => 'id-1', onConnectionError: () => undefined };
  const configs: unknown[] = [];
  const store = createAuditStore(context, { createPool: (config) => (configs.push(config), pool) });
  return { store, calls, released, configs, ended: () => ended, errorListener: () => errorListener };
}

const driverError = (code: string): Error => Object.assign(new Error('INSERT INTO audit_events failed for W-1'), { code });

describe('the audit store', () => {
  it('writes an event as one insert on its own pool with the limits it is given', async () => {
    const { store, calls, configs } = rig();
    await store.sink.record(EVENT);
    expect(configs).toMatchObject([{ max: 4, connectionTimeoutMillis: 100, statement_timeout: 200, query_timeout: 300 }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.values).toEqual(['id-1', EVENT.actorId, 'investigator', 'entity.load', 'success', 'demo', null, null, null, 'tr-1', null]);
  });

  it('writes through the transaction a caller hands it, and not through its own pool', async () => {
    const { store, calls } = rig();
    const inTransaction: string[] = [];
    await store.sink.record(EVENT, { transaction: { query: (text: string) => (inTransaction.push(text), Promise.resolve()) } as never });
    expect(calls).toEqual([]);
    expect(inTransaction).toHaveLength(1);
  });

  it('refuses a detail that is not a known shape, and writes nothing', async () => {
    const { store, calls } = rig();
    await expect(store.sink.record({ ...EVENT, detail: { notKnown: 'x' } as never })).rejects.toMatchObject({ code: 'AUDIT_DETAIL_REFUSED' });
    expect(calls).toEqual([]);
  });

  it('says only a fixed code when the driver fails, never the driver\'s text, the row or a value', async () => {
    const { store } = rig({ query: () => Promise.reject(driverError('08006')) });
    const failure = await store.sink.record(EVENT).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StoreSinkError);
    expect(JSON.stringify([(failure as Error).message, (failure as StoreSinkError).code])).not.toMatch(/W-1|INSERT|08006/);
  });

  it('closes its pool once however many times it is closed', async () => {
    const { store, ended } = rig();
    await Promise.all([store.close(), store.close()]);
    expect(ended()).toBe(1);
  });
});

describe('the start-up probe', () => {
  it('inserts a row in a transaction and rolls it back, so nothing stays, and gives the connection back whole', async () => {
    const { store, calls, released } = rig();
    await store.probe();
    expect(calls.map((call) => [call.via, call.text.split(/\s+/)[0]])).toEqual([['client', 'BEGIN'], ['client', 'INSERT'], ['client', 'ROLLBACK']]);
    expect(released).toEqual([false]);
  });

  it.each([
    ['a table that is not there', '42P01', 'missing-table'],
    ['a login that may not insert', '42501', 'no-insert-right'],
    ['a write that outlives its time limit', '57014', 'timeout'],
    ['a connection that is lost', '08006', 'unreachable'],
  ])('fails for %s with its cause, rolls back and drops the connection', async (_name, code, cause) => {
    const { store, calls, released } = rig({ query: (text) => (text.startsWith('INSERT') ? Promise.reject(driverError(code)) : Promise.resolve()) });
    const failure = await store.probe().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StoreProbeError);
    expect((failure as StoreProbeError).cause_).toBe(cause);
    expect((failure as Error).message).not.toMatch(/W-1|INSERT/);
    expect(calls.at(-1)?.text).toBe('ROLLBACK');
    expect(released).toEqual([true]);
  });

  it('fails as unreachable when no connection can be made, and as a timeout when the connection takes too long', async () => {
    const down = rig({ connect: () => Promise.reject(new Error('connect ECONNREFUSED')) });
    await expect(down.store.probe()).rejects.toMatchObject({ cause_: 'unreachable' });
    const slow = rig({ connect: () => Promise.reject(new Error('timeout exceeded when trying to connect')) });
    await expect(slow.store.probe()).rejects.toMatchObject({ cause_: 'timeout' });
  });

  it('drops the connection when the rollback itself fails', async () => {
    const { store, released } = rig({ query: (text) => (text === 'ROLLBACK' ? Promise.reject(new Error('gone')) : Promise.resolve()) });
    await store.probe();
    expect(released).toEqual([true]);
  });
});
