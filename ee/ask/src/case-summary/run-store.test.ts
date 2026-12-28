import { IDLE_IN_TRANSACTION_TIMEOUT_MS } from '@neburyx/contracts';
import type { StoreContext } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createMemorySummaryRunStore, createPgSummaryRunStore, SummaryRunStoreError, type SummaryPool } from './run-store.js';

const NEW_ID = '01939999-0000-7000-8000-000000000001';
const ACTOR = '01939999-0000-7000-8000-0000000000aa';
const INVESTIGATION = '01939999-0000-7000-8000-0000000000bb';
const AT = new Date('2026-11-15T10:00:00Z');

const CONTEXT: StoreContext = {
  databaseUrl: 'postgres://app.example.test/neburyx',
  poolSize: 5,
  connectionTimeoutMs: 1111,
  statementTimeoutMs: 2222,
  queryTimeoutMs: 3333,
  newId: () => NEW_ID,
  onConnectionError: () => undefined,
};

/** `waits` stands for the wait for a connection, which a statement sent to the pool makes too. */
function rig(failure?: Error, rowCount = 1, waits: () => void = () => undefined) {
  let held = 0;
  const calls: { text: string; values: readonly unknown[] }[] = [];
  const configs: Record<string, unknown>[] = [];
  const errors: (() => void)[] = [];
  let ended = 0;
  const send = (text: string, values: readonly unknown[]) => (failure === undefined ? (calls.push({ text, values }), Promise.resolve({ rowCount })) : Promise.reject(failure));
  const pool: SummaryPool = {
    query: (text, values) => (waits(), send(text, values)),
    connect: () => (waits(), (held += 1), Promise.resolve({ query: send, release: () => void (held -= 1) })),
    end: () => (ended += 1, Promise.resolve()),
    on: (_event, listener) => void errors.push(listener),
  };
  const store = createPgSummaryRunStore(CONTEXT, { createPool: (config) => (configs.push({ ...config }), pool) });
  return { store, calls, configs, errors, ended: () => ended, held: () => held };
}

describe('the pg summary run store', () => {
  it('keeps a pool of two with the timeouts of the context, and reports a connection error through it', () => {
    const { configs, errors } = rig();
    expect(configs).toEqual([{ connectionString: CONTEXT.databaseUrl, max: 2, connectionTimeoutMillis: 1111, idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS, statement_timeout: 2222, query_timeout: 3333 }]);
    expect(errors).toEqual([CONTEXT.onConnectionError]);
  });

  it('writes the run row with the id it carries, and none for an id it already holds', async () => {
    const { store, calls } = rig();
    await store.begin({ id: NEW_ID, actorId: ACTOR, investigationId: INVESTIGATION, sourceId: 'demo', traceId: 't1', startedAt: AT, settings: { model: 'm', maxCalls: 5 } });
    expect(calls).toEqual([
      {
        text: 'INSERT INTO summary_runs (id, actor_id, investigation_id, source_id, trace_id, started_at, settings) VALUES ($1, $2, $3, $4, $5, $6, $7) ON CONFLICT (id) DO NOTHING',
        values: [NEW_ID, ACTOR, INVESTIGATION, 'demo', 't1', AT, '{"model":"m","maxCalls":5}'],
      },
    ]);
  });

  it('writes a null investigation where the request names none', async () => {
    const { store, calls } = rig();
    await store.begin({ id: NEW_ID, actorId: ACTOR, sourceId: 'demo', traceId: 't1', startedAt: AT, settings: {} });
    expect(calls[0]?.values[2]).toBeNull();
  });

  it('writes a call before it is made, then its end, then the end of the run', async () => {
    const { store, calls } = rig();
    await store.beginCall({ runId: NEW_ID, number: 1, startedAt: AT, instructionsSha256: 'abc', instructionsText: 'INSTR', valuesText: 'VALUES' });
    await store.endCall({ runId: NEW_ID, number: 1, status: 'answered', replyText: 'REPLY', tokensIn: 10, tokensOut: 4, durationMs: 120 });
    await store.endCall({ runId: NEW_ID, number: 2, status: 'failed', failureKind: 'timeout', durationMs: 5 });
    await store.finish(NEW_ID, 'ok', 1, AT);
    expect(calls.map((call) => call.text.split(' ').slice(0, 3).join(' '))).toEqual(['INSERT INTO summary_run_calls', 'UPDATE summary_run_calls SET', 'UPDATE summary_run_calls SET', 'UPDATE summary_runs SET']);
    expect(calls[0]?.values).toEqual([NEW_ID, 1, AT, 'abc', 'INSTR', 'VALUES']);
    expect(calls[1]?.values).toEqual([NEW_ID, 1, 'answered', null, 'REPLY', 10, 4, 120, false]);
    expect(calls[2]?.values).toEqual([NEW_ID, 2, 'failed', 'timeout', null, null, null, 5, false]);
    expect(calls[3]?.values).toEqual([NEW_ID, 'ok', 1, AT]);
  });

  it('leaves out a reply text and removed sentences that may no longer be kept when the write is made, and blanks the values of a call never sent', async () => {
    const { store, calls } = rig();
    const mayKeepText = () => Promise.resolve(false);
    await store.endCall({ runId: NEW_ID, number: 1, status: 'answered', replyText: 'REPLY', durationMs: 1, mayKeepText });
    await store.recordRemovals({ runId: NEW_ID, number: 1, rejected: [{ text: 'Removed.', reason: 'name' }], mayKeepText });
    await store.endCall({ runId: NEW_ID, number: 2, status: 'cancelled', durationMs: 1, unsent: true });
    expect(calls.map((call) => call.values)).toEqual([
      [NEW_ID, 1, 'answered', null, null, null, null, 1, false],
      [NEW_ID, 2, 'cancelled', null, null, null, null, 1, true],
    ]);
  });

  it('asks whether a text may be kept once it holds its connection, so a change while it waited for one keeps none', async () => {
    let changed = false;
    const { store, calls, held } = rig(undefined, 1, () => void (changed = true));
    const mayKeepText = () => Promise.resolve(!changed);
    await store.endCall({ runId: NEW_ID, number: 1, status: 'answered', replyText: 'REPLY', durationMs: 1, mayKeepText });
    changed = false;
    await store.recordRemovals({ runId: NEW_ID, number: 1, rejected: [{ text: 'Removed.', reason: 'name' }], mayKeepText });
    expect(calls.map((call) => call.values)).toEqual([[NEW_ID, 1, 'answered', null, null, null, null, 1, false]]);
    expect(held()).toBe(0);
  });

  it('writes the sentences a reply lost, each with its reason, in one statement, and nothing for a reply that lost none', async () => {
    const { store, calls } = rig(undefined, 2);
    await store.recordRemovals({ runId: NEW_ID, number: 2, rejected: [{ text: 'First removed.', reason: 'citation' }, { text: 'Second removed.', reason: 'number' }] });
    await store.recordRemovals({ runId: NEW_ID, number: 3, rejected: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.text).toContain('INSERT INTO summary_run_removals');
    expect(calls[0]?.text).toContain('VALUES ($1, $2, $3, $4, $5), ($6, $7, $8, $9, $10) ON CONFLICT');
    expect(calls[0]?.values).toEqual([NEW_ID, 2, 0, 'First removed.', 'citation', NEW_ID, 2, 1, 'Second removed.', 'number']);
  });

  it('fails with the fixed error when the removals cannot be written, never with the text of the driver', async () => {
    const { store } = rig(new Error('duplicate key value violates constraint with First removed.'));
    const failure = await store.recordRemovals({ runId: NEW_ID, number: 1, rejected: [{ text: 'First removed.', reason: 'name' }] }).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SummaryRunStoreError);
    expect(failure).toMatchObject({ code: 'SUMMARY_RUN_WRITE_FAILED', message: 'the record of the case summary could not be written' });
  });

  it('removes the runs that started before the moment and answers how many', async () => {
    const { store, calls } = rig(undefined, 3);
    expect(await store.removeStartedBefore(AT)).toBe(3);
    expect(calls).toEqual([{ text: 'DELETE FROM summary_runs WHERE started_at < $1', values: [AT] }]);
  });

  it.each([
    ['begin', (store: ReturnType<typeof rig>['store']) => store.begin({ id: NEW_ID, actorId: ACTOR, sourceId: 's', traceId: 't', startedAt: AT, settings: {} })],
    ['beginCall', (store: ReturnType<typeof rig>['store']) => store.beginCall({ runId: NEW_ID, number: 1, startedAt: AT, instructionsSha256: 'a', instructionsText: 'i', valuesText: 'v' })],
    ['endCall', (store: ReturnType<typeof rig>['store']) => store.endCall({ runId: NEW_ID, number: 1, status: 'answered', durationMs: 1 })],
    ['finish', (store: ReturnType<typeof rig>['store']) => store.finish(NEW_ID, 'ok', 1, AT)],
    ['removeStartedBefore', (store: ReturnType<typeof rig>['store']) => store.removeStartedBefore(AT)],
  ])('throws a fixed error that holds nothing of the driver or the row when %s fails', async (_name, run) => {
    const { store } = rig(new Error(`insert into summary_run_calls failed for ${ACTOR}: password authentication failed; values_text=SECRET VALUES`));
    const failure: unknown = await run(store).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SummaryRunStoreError);
    expect(failure).toMatchObject({ code: 'SUMMARY_RUN_WRITE_FAILED', message: 'the record of the case summary could not be written' });
    expect(String((failure as Error).message)).not.toMatch(/password|summary_run|SECRET|actor/);
  });

  it.each([
    ['endCall', (store: ReturnType<typeof rig>['store']) => store.endCall({ runId: NEW_ID, number: 1, status: 'answered', durationMs: 1 })],
    ['finish', (store: ReturnType<typeof rig>['store']) => store.finish(NEW_ID, 'ok', 1, AT)],
  ])('throws the fixed error when %s changed no row', async (_name, run) => {
    const { store } = rig(undefined, 0);
    await expect(run(store)).rejects.toBeInstanceOf(SummaryRunStoreError);
  });

  it('ends the pool once, however often it is closed', async () => {
    const { store, ended } = rig();
    await store.close();
    await store.close();
    expect(ended()).toBe(1);
  });
});

describe('the memory summary run store', () => {
  it('keeps the records and removes by the start, keeping a run that started at the moment', async () => {
    const store = createMemorySummaryRunStore();
    const old = '00000000-0000-7000-8000-000000000001';
    const equal = '00000000-0000-7000-8000-000000000002';
    await store.begin({ id: old, actorId: ACTOR, sourceId: 's', traceId: 't', startedAt: new Date(AT.getTime() - 1), settings: {} });
    await store.begin({ id: equal, actorId: ACTOR, sourceId: 's', traceId: 't', startedAt: AT, settings: {} });
    expect(await store.removeStartedBefore(AT)).toBe(1);
    expect(store.runs.map((run) => run.id)).toEqual([equal]);
    expect(store.runs.map((run) => run.id)).not.toContain(old);
  });

  it('keeps the removals of a reply with its run, none for a reply that lost nothing, and drops them with the run', async () => {
    const store = createMemorySummaryRunStore();
    await store.begin({ id: NEW_ID, actorId: ACTOR, sourceId: 's', traceId: 't', startedAt: AT, settings: {} });
    await store.recordRemovals({ runId: NEW_ID, number: 1, rejected: [{ text: 'Removed.', reason: 'verdict' }] });
    await store.recordRemovals({ runId: NEW_ID, number: 2, rejected: [] });
    expect(store.runs[0]?.removals).toEqual([{ runId: NEW_ID, number: 1, rejected: [{ text: 'Removed.', reason: 'verdict' }] }]);
    expect(await store.removeStartedBefore(new Date(AT.getTime() + 1))).toBe(1);
    expect(store.runs).toEqual([]);
  });

  it('fails at the step it is told to', async () => {
    const store = createMemorySummaryRunStore({ failOn: 'finish' });
    const id = '00000000-0000-7000-8000-000000000001';
    await store.begin({ id, actorId: ACTOR, sourceId: 's', traceId: 't', startedAt: AT, settings: {} });
    await expect(store.finish(id, 'ok', 1, AT)).rejects.toBeInstanceOf(SummaryRunStoreError);
  });
});
