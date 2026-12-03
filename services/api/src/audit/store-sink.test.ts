import type { AuditEvent, AuditSinkContext } from '@neburyx/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

describe('the deadline and the bound of the writes', () => {
  afterEach(() => vi.useRealTimers());

  /** A write that ends when the test says so. */
  function held() {
    const pending: { resolve(): void; reject(error: Error): void }[] = [];
    const query = (): Promise<unknown> => new Promise<void>((resolve, reject) => void pending.push({ resolve, reject }));
    return { pending, query };
  }

  it('refuses a write that is not acknowledged within the deadline, counts it as timed out with an outcome not yet known, and counts the late acknowledgement when it comes', async () => {
    vi.useFakeTimers();
    const writes = held();
    const { store } = rig({ query: writes.query });
    const refused = store.sink.record(EVENT).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(300);
    expect(await refused).toBeInstanceOf(StoreSinkError);
    expect(store.counters()).toMatchObject({ written: 0, refused: 1, timedOut: 1, unknownCommit: 1, lateAcknowledged: 0, outstanding: 1 });
    writes.pending[0]?.resolve();
    await vi.advanceTimersByTimeAsync(0);
    expect(store.counters()).toMatchObject({ refused: 1, unknownCommit: 0, lateAcknowledged: 1, outstanding: 0 });
    expect(store.counts()).toEqual({ written: 0, failed: 1, dropped: 0, queued: 0 });
  });

  it('counts the late failure of a write whose caller was already refused as no unknown outcome', async () => {
    vi.useFakeTimers();
    const writes = held();
    const { store } = rig({ query: writes.query });
    const refused = store.sink.record(EVENT).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    await refused;
    writes.pending[0]?.reject(new Error('gone'));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.counters()).toMatchObject({ unknownCommit: 0, lateAcknowledged: 0, outstanding: 0 });
  });

  it('counts the wait for a connection inside the deadline: a write that is queued behind the pool for the whole of it is refused at the deadline', async () => {
    vi.useFakeTimers();
    const { store } = rig({ query: () => new Promise<void>(() => undefined) });
    const refused = store.sink.record(EVENT).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(299);
    expect(store.counters().timedOut).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(await refused).toBeInstanceOf(StoreSinkError);
  });

  it('keeps the writes in flight and waiting at sixteen times the pool, refuses the next at once as saturated, and takes writes again when one ends', async () => {
    const writes = held();
    const { store } = rig({ query: writes.query });
    const taken = Array.from({ length: 64 }, () => store.sink.record(EVENT).catch(() => undefined));
    expect(store.counters().outstanding).toBe(64);
    await expect(store.sink.record(EVENT)).rejects.toMatchObject({ code: 'AUDIT_WRITE_FAILED' });
    expect(store.counters()).toMatchObject({ saturated: 1, refused: 1, outstanding: 64 });
    writes.pending[0]?.resolve();
    await taken[0];
    expect(store.counters()).toMatchObject({ outstanding: 63, written: 1 });
    const again = store.sink.record(EVENT).catch(() => undefined);
    expect(store.counters().outstanding).toBe(64);
    for (const pending of writes.pending) pending.resolve();
    await Promise.all([...taken, again]);
  });

  it('refuses a write when the caller has given up, and one whose caller gives up while it waits, without losing sight of the write', async () => {
    const writes = held();
    const { store } = rig({ query: writes.query });
    const gone = new AbortController();
    gone.abort();
    await expect(store.sink.record(EVENT, { signal: gone.signal })).rejects.toMatchObject({ code: 'AUDIT_WRITE_FAILED' });
    expect(writes.pending).toHaveLength(0);
    const leaving = new AbortController();
    const waiting = store.sink.record(EVENT, { signal: leaving.signal }).catch((error: unknown) => error);
    leaving.abort();
    expect(await waiting).toBeInstanceOf(StoreSinkError);
    expect(store.counters()).toMatchObject({ unknownCommit: 1, outstanding: 1 });
    writes.pending[0]?.resolve();
    await vi.waitFor(() => expect(store.counters()).toMatchObject({ unknownCommit: 0, lateAcknowledged: 1, outstanding: 0 }));
  });

  it('puts the deadline on a write in the caller’s transaction too, and does not count it against the bound of the pool', async () => {
    vi.useFakeTimers();
    const { store } = rig();
    const stuck = { query: () => new Promise<void>(() => undefined) } as never;
    const refused = store.sink.record(EVENT, { transaction: stuck }).catch((error: unknown) => error);
    expect(store.counters().outstanding).toBe(0);
    await vi.advanceTimersByTimeAsync(300);
    expect(await refused).toBeInstanceOf(StoreSinkError);
  });

  it('refuses every write once the admission is closed, and answers the writes already in flight as they end', async () => {
    const writes = held();
    const { store } = rig({ query: writes.query });
    const inFlight = store.sink.record(EVENT);
    store.closeAdmission();
    await expect(store.sink.record(EVENT)).rejects.toMatchObject({ code: 'AUDIT_WRITE_FAILED' });
    writes.pending[0]?.resolve();
    await expect(inFlight).resolves.toBeUndefined();
    expect(store.counters()).toMatchObject({ written: 1, refused: 1 });
  });

  it('ends the pool within the limit it is given when a write in flight never ends', async () => {
    vi.useFakeTimers();
    const pool: StorePool = { query: () => new Promise<void>(() => undefined), connect: () => Promise.reject(new Error('x')), end: () => new Promise<void>(() => undefined), on: () => undefined };
    const store = createAuditStore({ databaseUrl: 'postgres://app@db.example.test/neburyx', poolSize: 1, connectionTimeoutMs: 100, statementTimeoutMs: 200, queryTimeoutMs: 300, newId: () => 'id', onConnectionError: () => undefined }, { createPool: () => pool });
    let closed = false;
    const closing = store.close(1500).then(() => (closed = true));
    await vi.advanceTimersByTimeAsync(1499);
    expect(closed).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    await closing;
    expect(closed).toBe(true);
  });
});
