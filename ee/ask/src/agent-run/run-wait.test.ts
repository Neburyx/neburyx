import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { DEFAULT_RUN_LIMITS, LEASE_MS, type RunWait } from './model.js';
import { createMemoryAgentRunStore, DecisionNotRecordedError, type MemoryAgentRunStore } from './run-store.js';

const SUMMARY = [{ key: 'look', producesLeads: false, state: 'not run' as const }];
const USAGE = { reads: 2, steps: 1, rows: 5, refusedSteps: 0, modelCalls: 0, completedCalls: 1 };
const waitOf = (over: Partial<RunWait> = {}): RunWait => ({ id: randomUUID(), stepKey: 'look', tool: 'pack_pattern_0', position: 0, maxReads: 4, readsLeft: 30, ...over });

async function held(store: MemoryAgentRunStore, userId = 'person-1'): Promise<string> {
  const id = randomUUID();
  await store.insert({ id, userId, investigationId: randomUUID(), sourceId: 'alpha', mask: false, policyVersion: 'p1', mappingVersion: 'm1', planVersion: 'plan.1', limits: DEFAULT_RUN_LIMITS, ownerId: 'owner-a', summary: SUMMARY });
  await store.release(id, 'owner-a');
  return id;
}
const waitOn = (store: MemoryAgentRunStore, id: string) => store.rows.get(id)?.wait;

describe('the wait a run is in, on its row in the memory store', () => {
  it('loses a decision past the wait\'s expiry on the store\'s clock, for another wait, a second one, after the wait and after the run, each with its reason, and keeps no decision', async () => {
    const store = createMemoryAgentRunStore();
    const id = await held(store);
    const wait = waitOf();
    await store.enterWait(id, 'owner-a', 10_000, wait);
    store.advance(10_000);
    expect(await store.requestDecision(id, wait.id, 'confirm')).toEqual({ won: false, reason: 'lapsed' });
    expect(store.rows.get(id)?.waitDecision).toBeUndefined();
    const other = await held(store, 'person-2');
    const next = waitOf();
    await store.enterWait(other, 'owner-a', 10_000, next);
    store.advance(9_999);
    expect(await store.requestDecision(other, randomUUID(), 'confirm')).toEqual({ won: false, reason: 'other-wait' });
    expect(store.rows.get(other)?.waitDecision).toBeUndefined();
    expect(await store.requestDecision(other, next.id, 'decline')).toEqual({ won: true });
    expect(await store.requestDecision(other, next.id, 'confirm')).toEqual({ won: false, reason: 'decided' });
    expect(store.rows.get(other)?.waitDecision).toBe('decline');
    expect(await store.leaveWait(other, 'owner-a', 'decline')).toBe(true);
    expect(await store.requestDecision(other, next.id, 'confirm')).toEqual({ won: false, reason: 'not-waiting' });
    await store.claimEnd(other, 'owner-a', 'finished', undefined);
    expect(await store.requestDecision(other, next.id, 'confirm')).toEqual({ won: false, reason: 'ended' });
    await store.finalize(other, 'owner-a', { state: 'finished', cause: undefined, clearRecord: false, expiresInMs: 600_000, summary: SUMMARY, usage: USAGE });
    expect(await store.requestDecision(other, next.id, 'confirm')).toEqual({ won: false, reason: 'ended' });
    expect(await store.requestDecision(randomUUID(), next.id, 'confirm')).toEqual({ won: false, reason: 'ended' });
  });

  it('holds a decision whose event is being written out of sight and out of reach: a leave, a Cancel and a second decision wait for it, and see it only once it is committed', async () => {
    for (const outcome of ['fails', 'commits'] as const) {
      const store = createMemoryAgentRunStore();
      const id = await held(store);
      const wait = waitOf();
      await store.enterWait(id, 'owner-a', 10_000, wait);
      let finish: (ok: boolean) => void = () => undefined;
      const written = new Promise<boolean>((resolve) => (finish = resolve));
      const decision = store.requestDecision(id, wait.id, 'confirm', async () => {
        if (!(await written)) throw new Error('the audit store refused the write');
      });
      const settle = <T>(promise: Promise<T>) => promise.then((value) => ({ value }), (error: unknown) => ({ error }));
      const leave = settle(store.leaveWait(id, 'owner-a', 'confirm'));
      const cancel = settle(store.requestCancel(id));
      const second = settle(store.requestDecision(id, wait.id, 'decline'));
      await new Promise((resolve) => setImmediate(resolve));
      // while the event is written the row shows nothing decided, and nothing else on it has moved
      expect((await store.get(id))?.waitDecision, outcome).toBeUndefined();
      expect((await store.get(id))?.state, outcome).toBe('waiting');
      finish(outcome === 'commits');
      if (outcome === 'fails') await expect(decision).rejects.toBeInstanceOf(DecisionNotRecordedError);
      else expect(await decision).toEqual({ won: true });
      expect(await leave, outcome).toEqual({ value: outcome === 'commits' });
      expect(await cancel, outcome).toEqual({ value: true });
      // the confirm that committed and was applied leaves the run running; the one that failed leaves the wait to Cancel
      expect(await second, outcome).toEqual({ value: { won: false, reason: outcome === 'commits' ? 'not-waiting' : 'ended' } });
      expect(store.rows.get(id), outcome).toMatchObject(outcome === 'commits' ? { state: 'running', cancelRequested: true } : { state: 'waiting', waitDecision: 'cancel', cancelRequested: true });
    }
  });

  it('answers a decision in a wait that Cancel decided as ended', async () => {
    const store = createMemoryAgentRunStore();
    const id = await held(store);
    const wait = waitOf();
    await store.enterWait(id, 'owner-a', 10_000, wait);
    expect(await store.requestCancel(id)).toBe(true);
    expect(await store.requestDecision(id, wait.id, 'confirm')).toEqual({ won: false, reason: 'ended' });
  });

  it('holds which wait it is from the call that enters it until the one that leaves it, ends the run or takes it over, with a new ID for each wait under the same key', async () => {
    const store = createMemoryAgentRunStore();
    const id = await held(store);
    expect(waitOn(store, id)).toBeUndefined();
    const first = waitOf();
    expect(await store.enterWait(id, 'owner-a', 10_000, first)).toBe(true);
    expect(waitOn(store, id)).toEqual(first);
    store.advance(10_000);
    expect(await store.leaveWait(id, 'owner-a', 'lapse')).toBe(true);
    expect(waitOn(store, id)).toBeUndefined();
    const second = waitOf({ tool: 'pack_pattern_1', position: 1, readsLeft: 26 });
    await store.enterWait(id, 'owner-a', 10_000, second);
    expect(second.id).not.toBe(first.id);
    expect(waitOn(store, id)).toEqual(second);
    expect(await store.requestDecision(id, first.id, 'confirm')).toEqual({ won: false, reason: 'other-wait' });
    expect(await store.requestDecision(id, second.id, 'confirm')).toEqual({ won: true });
    expect(await store.leaveWait(id, 'owner-a', 'confirm')).toBe(true);
    expect(waitOn(store, id)).toBeUndefined();
    await store.enterWait(id, 'owner-a', 10_000, waitOf());
    await store.claimEnd(id, 'owner-a', 'cancelled', 'cancelled-by-user');
    await store.finalize(id, 'owner-a', { state: 'cancelled', cause: 'cancelled-by-user', clearRecord: false, expiresInMs: 600_000, summary: SUMMARY, usage: USAGE });
    expect(waitOn(store, id)).toBeUndefined();

    const lapsed = await held(store, 'person-2');
    await store.enterWait(lapsed, 'owner-a', 600_000, waitOf({ tool: undefined, position: undefined, maxReads: undefined }));
    expect(waitOn(store, lapsed)).toMatchObject({ stepKey: 'look', tool: undefined, position: undefined, maxReads: undefined });
    store.advance(LEASE_MS + 1);
    expect(await store.takeOver(lapsed, 'owner-b')).toBeDefined();
    expect(waitOn(store, lapsed)).toBeUndefined();
  });
});
