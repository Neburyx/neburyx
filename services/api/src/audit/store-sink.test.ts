import { recordsGroups, type AuditEvent, type AuditSinkContext } from '@neburyx/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VALUE_BYTES_DEFAULT } from '../mapping/budgets.js';
import { createAuditStore, StoreProbeError, StoreSinkError, type StorePool } from './store-sink.js';

const EVENT: AuditEvent = { actorId: '0190c1a0-0000-7000-8000-000000000001', actorRole: 'investigator', action: 'entity.load', result: 'success', sourceId: 'demo', traceId: 'tr-1' };

interface Call {
  readonly via: 'pool' | 'client';
  readonly text: string;
  readonly values?: readonly unknown[];
}

function rig(options: { readonly query?: (text: string) => Promise<unknown>; readonly connect?: () => Promise<void>; readonly batch?: { readonly waitMs: number; readonly maxRows: number } } = {}) {
  const calls: Call[] = [];
  const refusals: Readonly<Record<string, string>>[] = [];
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
    on: (event: string, listener: unknown) => {
      if (event === 'error') errorListener = listener as () => void;
    },
  };
  const context: AuditSinkContext = { databaseUrl: 'postgres://app@db.example.test/neburyx', poolSize: 4, connectionTimeoutMs: 100, statementTimeoutMs: 200, queryTimeoutMs: 300, newId: () => 'id-1', onConnectionError: () => undefined, onWriteRefused: (fields) => void refusals.push(fields), batchWaitMs: options.batch?.waitMs ?? 0, batchMaxRows: options.batch?.maxRows ?? 1 };
  const configs: unknown[] = [];
  const store = createAuditStore(context, { createPool: (config) => (configs.push(config), pool) });
  return { store, calls, refusals, released, configs, ended: () => ended, errorListener: () => errorListener, onConnect: () => (configs[0] as { onConnect: (client: { query(text: string): Promise<unknown> }) => Promise<void> }).onConnect };
}

const driverError = (code: string): Error => Object.assign(new Error('INSERT INTO audit_events failed for W-1'), { code });

/** A write that ends when the test says so. */
function held() {
  const pending: { resolve(): void; reject(error: Error): void }[] = [];
  const query = (): Promise<unknown> => new Promise<void>((resolve, reject) => void pending.push({ resolve, reject }));
  return { pending, query };
}

describe('the grouped write', () => {
  afterEach(() => vi.useRealTimers());

  it('asks every connection of its pool to wait for the log before a commit is acknowledged', () => {
    const { configs } = rig();
    expect(configs).toMatchObject([{ options: '-c synchronous_commit=on' }]);
  });

  it('does not take a system error that has five characters for a report of the database: the outcome of the write stays unknown', async () => {
    vi.useFakeTimers();
    const writes = held();
    const { store } = rig({ query: writes.query });
    const refused = store.sink.record(EVENT).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    await refused;
    writes.pending[0]?.reject(Object.assign(new Error('write failed'), { code: 'EPIPE' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.counters()).toMatchObject({ unknownCommit: 1 });
  });

  it('leaves the figures of the reads alone when an ordinary event times out', async () => {
    vi.useFakeTimers();
    const { store } = rig({ query: () => new Promise<void>(() => undefined) });
    const refused = store.ordinary.record(EVENT).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(300);
    expect(await refused).toBeInstanceOf(StoreSinkError);
    expect(store.counters()).toMatchObject({ timedOut: 0, unknownCommit: 0, written: 0, refused: 0 });
  });

  it('writes an ordinary event alone, outside the group and the figures of the reads, so its failure cannot refuse a read', async () => {
    const writes = held();
    const { store, calls } = rig({ query: writes.query, batch: { waitMs: 5, maxRows: 64 } });
    const read = store.sink.record(EVENT).catch((error: unknown) => error);
    const ordinary = store.ordinary.record(EVENT).catch((error: unknown) => error);
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(calls.map((call) => call.text.includes('unnest'))).toEqual([false, true]);
    writes.pending[0]?.reject(driverError('23514'));
    writes.pending[1]?.resolve();
    expect(await ordinary).toBeInstanceOf(StoreSinkError);
    expect(await read).toBeUndefined();
    expect(store.counters()).toMatchObject({ written: 1, refused: 0, outstanding: 0 });
  });

  it('refuses the reads that wait for their group when the admission is closed, sends nothing of them, and still takes ordinary events until it closes', async () => {
    const { store, calls } = rig({ batch: { waitMs: 50, maxRows: 64 } });
    const read = store.sink.record(EVENT).catch((error: unknown) => error);
    store.closeAdmission();
    expect(await read).toBeInstanceOf(StoreSinkError);
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(calls).toEqual([]);
    await store.ordinary.record(EVENT);
    expect(calls).toHaveLength(1);
  });

  it('writes the events of concurrent reads as one statement and releases each only when it has committed', async () => {
    const writes = held();
    const { store, calls } = rig({ query: writes.query, batch: { waitMs: 5, maxRows: 64 } });
    const released: number[] = [];
    const reads = [1, 2, 3].map((n) => store.sink.record({ ...EVENT, traceId: `tr-${String(n)}` }).then(() => released.push(n)));
    await vi.waitFor(() => expect(calls).toHaveLength(1));
    // one fixed statement with an array for each column, whatever the size of the group
    expect(calls[0]?.text).toContain('unnest(');
    expect(calls[0]?.values).toHaveLength(11);
    expect(calls[0]?.values?.every((column) => Array.isArray(column) && column.length === 3)).toBe(true);
    expect((calls[0]?.values as readonly unknown[][] | undefined)?.[9]).toEqual(['tr-1', 'tr-2', 'tr-3']);
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(released).toEqual([]);
    writes.pending[0]?.resolve();
    await Promise.all(reads);
    expect(released).toEqual([1, 2, 3]);
    expect(store.counters()).toMatchObject({ written: 3, batches: 1, outstanding: 0 });
  });

  it('refuses every read of a group whose statement fails, and none of them is answered', async () => {
    const writes = held();
    const { store } = rig({ query: writes.query, batch: { waitMs: 5, maxRows: 64 } });
    const reads = [1, 2, 3].map(() => store.sink.record(EVENT).then(() => 'answered', (error: unknown) => (error as { code?: string }).code));
    await vi.waitFor(() => expect(writes.pending).toHaveLength(1));
    writes.pending[0]?.reject(driverError('57P01'));
    expect(await Promise.all(reads)).toEqual(['AUDIT_WRITE_FAILED', 'AUDIT_WRITE_FAILED', 'AUDIT_WRITE_FAILED']);
    expect(store.counters()).toMatchObject({ written: 0, refused: 3, batches: 1, outstanding: 0 });
  });

  it('sends a full group at once and the rest in the next', async () => {
    const { store, calls } = rig({ batch: { waitMs: 50, maxRows: 2 } });
    await Promise.all([1, 2, 3, 4, 5].map(() => store.sink.record(EVENT)));
    expect(calls.map((call) => (call.values?.[0] as unknown[] | undefined)?.length)).toEqual([2, 2, 1]);
    expect(new Set(calls.map((call) => call.text)).size).toBe(1);
  });

  it('does not write the event of a read whose caller has gone, and sends the rest', async () => {
    const { store, calls } = rig({ batch: { waitMs: 5, maxRows: 64 } });
    const leaving = new AbortController();
    const gone = store.sink.record(EVENT, { signal: leaving.signal }).catch((error: unknown) => error);
    const stays = store.sink.record(EVENT);
    leaving.abort();
    expect(await gone).toBeInstanceOf(StoreSinkError);
    await stays;
    expect(calls).toHaveLength(1);
    expect((calls[0]?.values?.[0] as unknown[] | undefined)?.length).toBe(1);
    expect(store.counters()).toMatchObject({ written: 1, refused: 1, unknownCommit: 0 });
  });

  it('sends the events it holds when it is closed, before the pool ends', async () => {
    const { store, calls, ended } = rig({ batch: { waitMs: 1000, maxRows: 64 } });
    const read = store.sink.record(EVENT);
    await store.close(100);
    await read;
    expect(calls).toHaveLength(1);
    expect(ended()).toBe(1);
  });

  it('keeps the deadline of a read that waits for its group and for the commit', async () => {
    vi.useFakeTimers();
    const { store } = rig({ query: () => new Promise<void>(() => undefined), batch: { waitMs: 5, maxRows: 64 } });
    const refused = store.sink.record(EVENT).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(300);
    expect(await refused).toBeInstanceOf(StoreSinkError);
    expect(store.counters()).toMatchObject({ timedOut: 1 });
  });
});

describe('the audit store', () => {
  it('writes an event as one insert on its own pool with the limits it is given', async () => {
    const { store, calls, configs } = rig();
    await store.sink.record(EVENT);
    expect(configs).toMatchObject([{ max: 4, connectionTimeoutMillis: 100, statement_timeout: 200, query_timeout: 300 }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]?.values).toEqual([['id-1'], [EVENT.actorId], ['investigator'], ['entity.load'], ['success'], ['demo'], [null], [null], [null], ['tr-1'], [null]]);
  });

  it('writes through the transaction a caller hands it, and not through its own pool', async () => {
    const { store, calls } = rig();
    const inTransaction: string[] = [];
    await store.sink.record(EVENT, { transaction: { query: (text: string) => (inTransaction.push(text), Promise.resolve()) } as never });
    expect(calls).toEqual([]);
    // the commit of the caller's transaction waits for the log, whatever the login's default says
    expect(inTransaction).toHaveLength(2);
    expect(inTransaction[0]).toBe('SET LOCAL synchronous_commit = on');
    expect(inTransaction[1]).toContain('audit_append');
  });

  it('sets synchronous commit on every session before the pool hands it out, and rejects a session that cannot be set', async () => {
    const { onConnect } = rig();
    const sent: string[] = [];
    await onConnect()({ query: (text) => (sent.push(text), Promise.resolve()) });
    expect(sent).toEqual(['SET synchronous_commit = on']);
    await expect(onConnect()({ query: () => Promise.reject(new Error('no')) })).rejects.toThrow('no');
  });

  it('refuses a client address under any action but the break-glass sign-in', async () => {
    const { store, calls } = rig();
    await expect(store.sink.record({ ...EVENT, action: 'auth.signin', detail: { clientAddress: '192.0.2.1' } })).rejects.toMatchObject({ code: 'AUDIT_DETAIL_REFUSED' });
    expect(calls).toEqual([]);
  });

  it('refuses a detail that is not a known shape, and writes nothing', async () => {
    const { store, calls } = rig();
    await expect(store.sink.record({ ...EVENT, detail: { notKnown: 'x' } as never })).rejects.toMatchObject({ code: 'AUDIT_DETAIL_REFUSED' });
    expect(calls).toEqual([]);
  });

  it('stores the detail of a read that cut values at the bound, alone and inside the detail of a file query, and refuses one with a value', async () => {
    const { store, calls } = rig();
    const cut = { values: 3, limit: VALUE_BYTES_DEFAULT };
    await store.sink.record({ ...EVENT, detail: { cut } });
    await store.sink.record({ ...EVENT, detail: { fileQuery: { intent: 'who-knows', queryHash: 'a'.repeat(64), cut } } });
    const written = calls.filter((call) => call.text.includes('audit_append')).map((call) => (call.values ?? []).flat());
    expect(written.map((values) => values.includes(JSON.stringify({ cut })))).toEqual([true, false]);
    expect(written.map((values) => values.includes(JSON.stringify({ fileQuery: { intent: 'who-knows', queryHash: 'a'.repeat(64), cut } })))).toEqual([false, true]);
    await expect(store.sink.record({ ...EVENT, detail: { cut: { values: 3, limit: VALUE_BYTES_DEFAULT, note: 'x' } } as never })).rejects.toMatchObject({ code: 'AUDIT_DETAIL_REFUSED' });
    expect(calls.filter((call) => call.text.includes('audit_append'))).toHaveLength(2);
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
    expect(calls.map((call) => [call.via, call.text.split(/\s+/)[0]])).toEqual([['client', 'BEGIN'], ['client', 'SHOW'], ['client', 'SELECT'], ['client', 'ROLLBACK']]);
    expect(released).toEqual([false]);
  });

  it('fails for a database that acknowledges a commit before its log is flushed, because an answered read could lose its event', async () => {
    const { store, released } = rig({ query: (text) => (text === 'SHOW synchronous_commit' ? Promise.resolve({ rows: [{ synchronous_commit: 'off' }] }) : Promise.resolve()) });
    const failure = await store.probe().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(StoreProbeError);
    expect((failure as StoreProbeError).cause_).toBe('commit-not-durable');
    expect(released).toEqual([true]);
  });

  it('takes a database whose commits wait for the log', async () => {
    const { store } = rig({ query: (text) => (text === 'SHOW synchronous_commit' ? Promise.resolve({ rows: [{ synchronous_commit: 'on' }] }) : Promise.resolve()) });
    await expect(store.probe()).resolves.toBeUndefined();
  });

  it.each([
    ['a clock behind the last seal', 'AU001'],
    ['a lock that was not free in time', '55P03'],
    ['a month with no partition', '23514'],
  ])('passes when the store refuses the append for %s, because that state is reported by the readiness check, and still rolls back', async (_name, code) => {
    const { store, calls, released } = rig({ query: (text) => (text.startsWith('SELECT public.audit_append') ? Promise.reject(driverError(code)) : Promise.resolve()) });
    await expect(store.probe()).resolves.toBeUndefined();
    expect(calls.at(-1)?.text).toBe('ROLLBACK');
    expect(released).toEqual([false]);
  });

  it('fails when the check violation names a constraint of the table, which is a broken store and not a month with no partition', async () => {
    const violation = Object.assign(driverError('23514'), { constraint: 'audit_events_result_known' });
    const { store, calls, released } = rig({ query: (text) => (text.startsWith('SELECT public.audit_append') ? Promise.reject(violation) : Promise.resolve()) });
    await expect(store.probe()).rejects.toBeInstanceOf(StoreProbeError);
    expect(calls.at(-1)?.text).toBe('ROLLBACK');
    expect(released).toEqual([true]);
  });

  it.each([
    ['a table that is not there', '42P01', 'missing-table'],
    ['a function that is not there', '42883', 'missing-function'],
    ['a login that may not run the function', '42501', 'no-execute-right'],
    ['a write that outlives its time limit', '57014', 'timeout'],
    ['a connection that is lost', '08006', 'unreachable'],
  ])('fails for %s with its cause, rolls back and drops the connection', async (_name, code, cause) => {
    const { store, calls, released } = rig({ query: (text) => (text.startsWith('SELECT public.audit_append') ? Promise.reject(driverError(code)) : Promise.resolve()) });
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

describe('the events of one change, written together in its transaction', () => {
  afterEach(() => vi.useRealTimers());

  const grouped = (store: ReturnType<typeof rig>['store']) => {
    const { sink } = store;
    if (!recordsGroups(sink)) throw new Error('the store writes groups');
    return sink;
  };
  const inTransaction = (query: (text: string) => Promise<unknown>) => {
    const sent: string[] = [];
    return { sent, transaction: { query: (text: string) => (sent.push(text), query(text)) } };
  };

  it('sends nothing where one detail of the group is refused', async () => {
    const { store } = rig();
    const { sent, transaction } = inTransaction(() => Promise.resolve());
    const refused = { ...EVENT, detail: { unknownShape: 'W-1' } } as unknown as AuditEvent;

    await expect(grouped(store).recordAll([EVENT, refused], { transaction })).rejects.toThrow();

    expect(sent).toEqual([]);
  });

  it('refuses the whole group at the deadline, counts each event and reports the refusal once', async () => {
    vi.useFakeTimers();
    const { store, refusals } = rig();
    const { transaction } = inTransaction((text) => (text.startsWith('SET') ? Promise.resolve() : new Promise<void>(() => undefined)));
    const refused = grouped(store).recordAll([EVENT, EVENT, EVENT], { transaction }).catch((error: unknown) => error);

    await vi.advanceTimersByTimeAsync(300);

    expect(await refused).toBeInstanceOf(StoreSinkError);
    expect(store.counters()).toMatchObject({ written: 0, refused: 3, timedOut: 1, unknownCommit: 1 });
    expect(refusals).toHaveLength(1);
  });

  it('refuses the group of a store that has been closed, without sending it', async () => {
    const { store } = rig();
    const { sent, transaction } = inTransaction(() => Promise.resolve());
    await store.close();

    await expect(grouped(store).recordAll([EVENT], { transaction })).rejects.toThrow(StoreSinkError);

    expect(sent).toEqual([]);
    expect(store.counters()).toMatchObject({ written: 0, refused: 1 });
  });
});

describe('the deadline and the bound of the writes', () => {
  afterEach(() => vi.useRealTimers());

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
    writes.pending[0]?.reject(driverError('57P01'));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.counters()).toMatchObject({ unknownCommit: 0, lateAcknowledged: 0, outstanding: 0 });
  });

  it('keeps the outcome of a write unknown when it fails late for a reason the database did not report, such as a dropped connection', async () => {
    vi.useFakeTimers();
    const writes = held();
    const { store } = rig({ query: writes.query });
    const refused = store.sink.record(EVENT).catch(() => undefined);
    await vi.advanceTimersByTimeAsync(300);
    await refused;
    writes.pending[0]?.reject(Object.assign(new Error('socket closed'), { code: 'ECONNRESET' }));
    await vi.advanceTimersByTimeAsync(0);
    expect(store.counters()).toMatchObject({ unknownCommit: 1, outstanding: 0 });
  });

  it('does not send a group whose members have all run out of time, and keeps the writer for the ones that have not', async () => {
    vi.useFakeTimers();
    const { store, calls } = rig({ batch: { waitMs: 60, maxRows: 64 } });
    const early = store.sink.record(EVENT).catch((error: unknown) => error);
    await vi.advanceTimersByTimeAsync(40);
    const late = store.sink.record(EVENT);
    await vi.advanceTimersByTimeAsync(40);
    await late;
    expect(await early).toBeUndefined();
    expect(calls).toHaveLength(1);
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

  it('refuses every write once the admission is closed, the reads of a statement already sent included: the statement may commit, but nothing is answered after the cut-off', async () => {
    const writes = held();
    const { store } = rig({ query: writes.query });
    const inFlight = store.sink.record(EVENT);
    store.closeAdmission();
    await expect(store.sink.record(EVENT)).rejects.toMatchObject({ code: 'AUDIT_WRITE_FAILED' });
    await expect(inFlight).rejects.toMatchObject({ code: 'AUDIT_WRITE_FAILED' });
    writes.pending[0]?.resolve();
    await vi.waitFor(() => expect(store.counters()).toMatchObject({ written: 0, refused: 2, outstanding: 0 }));
  });

  it('refuses a read whose statement commits after the cut-off, and counts that commit once: late, and no longer unknown', async () => {
    const writes = held();
    const { store } = rig({ query: writes.query });
    const read = store.sink.record(EVENT).catch((error: unknown) => error);
    store.closeAdmission();
    expect(await read).toBeInstanceOf(StoreSinkError);
    expect(store.counters()).toMatchObject({ unknownCommit: 1, lateAcknowledged: 0 });
    writes.pending[0]?.resolve();
    await vi.waitFor(() => expect(store.counters()).toMatchObject({ lateAcknowledged: 1, unknownCommit: 0, written: 0, refused: 1 }));
  });

  it('releases a read whose statement committed before the cut-off, and counts it as written', async () => {
    const writes = held();
    const { store } = rig({ query: writes.query });
    const read = store.sink.record(EVENT);
    writes.pending[0]?.resolve();
    await read;
    store.closeAdmission();
    expect(store.counters()).toMatchObject({ written: 1, refused: 0, lateAcknowledged: 0, unknownCommit: 0 });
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

describe('a refused write is reported once, by its ids and code', () => {
  const CANARY = 'CANARY-DETAIL-VALUE';

  it('hands the hook one entry for each read of a group whose statement fails, with ids and the code, never the detail or the driver text', async () => {
    const writes = held();
    const { store, refusals } = rig({ query: writes.query, batch: { waitMs: 5, maxRows: 64 } });
    const event: AuditEvent = { ...EVENT, detail: { target: 'entity', type: CANARY } };
    const reads = [1, 2].map(() => store.sink.record(event).catch(() => undefined));
    await vi.waitFor(() => expect(writes.pending).toHaveLength(1));
    writes.pending[0]?.reject(driverError('57P01'));
    await Promise.all(reads);
    expect(refusals).toEqual([
      { action: 'entity.load', result: 'success', traceId: 'tr-1', actorId: EVENT.actorId, sourceId: 'demo', code: 'AUDIT_WRITE_FAILED' },
      { action: 'entity.load', result: 'success', traceId: 'tr-1', actorId: EVENT.actorId, sourceId: 'demo', code: 'AUDIT_WRITE_FAILED' },
    ]);
    expect(JSON.stringify(refusals)).not.toContain(CANARY);
    expect(JSON.stringify(refusals)).not.toContain('W-1');
    expect(store.counts()).toMatchObject({ failed: 2 });
  });

  it('reports a write refused before it is sent, once the store has stopped taking writes', async () => {
    const { store, refusals } = rig();
    store.closeAdmission();
    await expect(store.sink.record(EVENT)).rejects.toBeInstanceOf(StoreSinkError);
    expect(refusals).toEqual([expect.objectContaining({ traceId: 'tr-1', code: 'AUDIT_WRITE_FAILED' })]);
  });

  it('reports a detail that is not a known shape with its own code', async () => {
    const { store, refusals } = rig();
    await expect(store.sink.record({ ...EVENT, detail: { [CANARY]: CANARY } } as unknown as AuditEvent)).rejects.toMatchObject({ code: 'AUDIT_DETAIL_REFUSED' });
    expect(refusals).toEqual([expect.objectContaining({ code: 'AUDIT_DETAIL_REFUSED' })]);
    expect(JSON.stringify(refusals)).not.toContain(CANARY);
  });

  it('reports nothing for a write the store took', async () => {
    const { store, refusals } = rig();
    await store.sink.record(EVENT);
    expect(refusals).toEqual([]);
  });
});
