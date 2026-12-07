import { agentRunAuditDetailSchema, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEAVY_READS, heavyRig, refusalOf, RIG_SCOPE, routeRequest, SELECTED, SELECTED_ID } from '../agent/heavy-test-rig.js';
import { createAgentRunDecisionRoute, RUN_DECISION_ACTION, RUN_DECISION_REFUSED_ACTION } from './continuation.js';
import { createAgentRuns, RUN_CLOSED_ACTION, type ScopeResolution } from './lifecycle.js';
import { HEARTBEAT_MS, LEASE_MS, type RunRow } from './model.js';
import { createMemoryAgentRunStore } from './run-store.js';

const UNAVAILABLE = { code: 'CONTINUATION_UNAVAILABLE', reason: undefined, message: '' };
const DATA = [SELECTED_ID, SELECTED, 'Zr582047391626'];

/**
 * Two copies of the product behind one store: the heavy rig's lifecycle owns the run, and the decision route is mounted on a second copy that does not. One scope value stands for the host's resolution on both; the durable sink keeps every
 * event either copy writes, in order.
 */
async function copies() {
  const now = { scope: { status: 'ok', scope: RIG_SCOPE } as ScopeResolution };
  const events: AuditEvent[] = [];
  const sink = () => ({ record: async (event: AuditEvent) => void events.push(event) }) as unknown as AuditSink;
  // a final write that takes a few turns, as one over a network does: a run reported settled before its row holds the final state shows here
  const store = createMemoryAgentRunStore();
  const finalize = store.finalize.bind(store);
  store.finalize = async (...args) => {
    for (let turn = 0; turn < 5; turn += 1) await new Promise((resolve) => setImmediate(resolve));
    return finalize(...args);
  };
  const r = await heavyRig({ limits: { reads: HEAVY_READS }, waitExpiryMs: 60_000, durable: sink, scope: () => now.scope }, store);
  const other = createAgentRuns({ ...r.deps, ownerId: 'owner-2' });
  const third = createAgentRuns({ ...r.deps, ownerId: 'owner-3' });
  const decide = vi.fn(other.decide);
  const accessLost = vi.fn(other.accessLost);
  const route = createAgentRunDecisionRoute({ store: r.store, resolveScope: () => Promise.resolve(now.scope), decide, accessLost, durable: sink });
  const post = (waitId: string | undefined, decision: 'confirm' | 'decline' = 'confirm') => route.handler(routeRequest(r.runId, { waitId, decision }));
  return { ...r, now, events, other, third, decide, accessLost, post };
}

async function pass(r: { readonly store: { advance(ms: number): void } }, ms: number): Promise<void> {
  for (let spent = 0; spent < ms; spent += HEARTBEAT_MS) {
    r.store.advance(Math.min(HEARTBEAT_MS, ms - spent));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  }
}
/** The owner's process dies: its timers stop and nothing of it runs again. */
const die = () => vi.clearAllTimers();

const count = (events: readonly AuditEvent[], action: string) => events.filter((event) => event.action === action).length;
const details = (events: readonly AuditEvent[], action: string) => events.filter((event) => event.action === action).map((event) => agentRunAuditDetailSchema.parse((event.detail as { run: unknown }).run));
/** The answers, the events and what the row says of the run and its wait; the run's kept record of references is its result. */
const searched = (answers: readonly unknown[], events: readonly AuditEvent[], row: RunRow) => {
  const { entries: _entries, leads: _leads, ...rest } = row;
  const text = JSON.stringify([answers, events, rest]);
  return DATA.filter((value) => text.includes(value));
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a decision on a copy that does not own the run (failure cases first)', () => {
  it('writes the refusal of a stale binding or a lost source before answering, ends nothing itself, and the owner ends the run access-lost at its heartbeat with one closing event', async () => {
    const changes: readonly [string, ScopeResolution, string][] = [
      ['stale binding', { status: 'ok', scope: { ...RIG_SCOPE, mappingVersion: 'm2' } }, 'CONTINUATION_UNAVAILABLE'],
      ['lost source', { status: 'not-available' }, 'SOURCE_UNAVAILABLE'],
    ];
    for (const [name, scope, code] of changes) {
      const r = await copies();
      await r.waiting();
      r.now.scope = scope;
      const answer = await refusalOf(r.post(r.row().wait?.id));
      expect(answer.code, name).toBe(code);
      expect(details(r.events, RUN_DECISION_REFUSED_ACTION), name).toEqual([{ phase: 'decision-refused', runId: r.runId, cause: code === 'SOURCE_UNAVAILABLE' ? 'access' : 'binding' }]);
      expect(r.decide, name).not.toHaveBeenCalled();
      expect(r.accessLost, name).toHaveBeenCalledWith(r.runId);
      expect(await r.accessLost.mock.results[0]?.value, name).toBe(false);
      expect(r.row(), name).toMatchObject({ state: 'waiting', ownerId: 'owner-1' });
      expect(count(r.events, RUN_CLOSED_ACTION), name).toBe(0);
      await pass(r, HEARTBEAT_MS);
      await r.settled;
      expect(r.row(), name).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
      expect(count(r.events, RUN_CLOSED_ACTION), name).toBe(1);
      expect(r.patternCalls(), name).toEqual([]);
      expect(searched([answer], r.events, r.row()), name).toEqual([]);
    }
  });

  it('settles a decision on a copy that does not own the run racing Cancel on a third copy with one winner on the row, no read if the end won, and one closing event', async () => {
    for (const order of ['decision lands first', 'cancel lands first', 'together'] as const) {
      const r = await copies();
      await r.waiting();
      const waitId = r.row().wait?.id;
      const decision = () => r.post(waitId).then(() => 'accepted' as const, () => 'refused' as const);
      const cancel = () => r.third.cancel(r.runId);
      let answer: 'accepted' | 'refused';
      if (order === 'decision lands first') {
        answer = await decision();
        await cancel();
      } else if (order === 'cancel lands first') {
        await cancel();
        answer = await decision();
      } else [answer] = await Promise.all([decision(), cancel()]);
      if (order !== 'together') expect(answer, order).toBe(order === 'decision lands first' ? 'accepted' : 'refused');
      // the row holds one outcome of the wait: the decision, or Cancel (a cancel in a wait is written as its decision)
      expect(r.row().waitDecision, order).toBe(answer === 'accepted' ? 'confirm' : 'cancel');
      await pass(r, HEARTBEAT_MS * 2);
      await r.settled;
      expect(r.row().state, order).toBe('cancelled');
      expect(count(r.events, RUN_DECISION_ACTION), order).toBe(answer === 'accepted' ? 1 : 0);
      if (answer === 'refused') expect(r.patternCalls(), order).toEqual([]);
      expect(r.patternCalls().length, order).toBeLessThanOrEqual(1);
      expect(count(r.events, RUN_CLOSED_ACTION), order).toBe(1);
    }
  });

  it('settles a decision on a copy that does not own the run racing the reaper on a third copy once the owner died: one winner, no read, one closing event', async () => {
    for (const first of ['decision', 'reaper'] as const) {
      const r = await copies();
      await r.waiting();
      const waitId = r.row().wait?.id;
      die();
      r.store.advance(LEASE_MS + 1_000);
      const decision = () => refusalOf(r.post(waitId));
      const reap = () => r.third.reap();
      const [answer] = first === 'decision' ? await Promise.all([decision(), reap()]) : ((await Promise.all([reap(), decision()])).reverse() as [Awaited<ReturnType<typeof decision>>, number]);
      expect(answer, first).toEqual(UNAVAILABLE);
      expect(r.decide, first).not.toHaveBeenCalled();
      expect(r.row(), first).toMatchObject({ state: 'failed', cause: 'restart', ownerId: 'owner-3' });
      expect(r.patternCalls(), first).toEqual([]);
      expect(count(r.events, RUN_CLOSED_ACTION), first).toBe(1);
      expect(count(r.events, RUN_DECISION_ACTION), first).toBe(0);
    }
  });
});

describe('a decision on a copy that does not own the run', () => {
  it('wins on the row with its event, answers the 202 the owner would, and the owner applies it within a heartbeat: the step runs once on the owner, or is declined', async () => {
    for (const decision of ['confirm', 'decline'] as const) {
      const r = await copies();
      await r.waiting();
      const waitId = r.row().wait?.id;
      const answer = await r.post(waitId, decision);
      expect(answer, decision).toEqual({ accepted: true });
      expect(r.decide, decision).toHaveBeenCalledTimes(1);
      // written on the row by the copy that took the request, applied by the owner only at its heartbeat
      expect(r.row(), decision).toMatchObject({ state: 'waiting', waitDecision: decision, ownerId: 'owner-1' });
      expect(details(r.events, RUN_DECISION_ACTION), decision).toEqual([{ phase: 'decision', runId: r.runId, waitId, stepKey: 'run-patterns', decision }]);
      expect(r.patternCalls(), decision).toEqual([]);
      await pass(r, HEARTBEAT_MS);
      await r.settled;
      expect(r.patternCalls(), decision).toEqual(decision === 'confirm' ? ['pack_pattern_0'] : []);
      expect(r.stepOf('run-patterns'), decision).toMatchObject(decision === 'confirm' ? { state: 'done' } : { state: 'not run', reason: 'declined' });
      expect(r.row().state, decision).not.toBe('waiting');
      expect(count(r.events, RUN_DECISION_ACTION), decision).toBe(1);
      expect(count(r.events, RUN_CLOSED_ACTION), decision).toBe(1);
      expect(searched([answer], r.events, r.row()), decision).toEqual([]);
    }
  });
});
