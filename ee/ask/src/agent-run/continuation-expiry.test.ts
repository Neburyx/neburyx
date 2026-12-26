import { agentRunAuditDetailSchema, ExtensionRefusal, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEAVY_READS, heavyRig, INVESTIGATION, PERSON, refusalOf, RIG_SCOPE, routeRequest, SELECTED, SELECTED_ID, type Script } from '../testing/heavy-rig.js';
import { createAgentRunContinuationRoute, createAgentRunDecisionRoute, RUN_DECISION_ACTION, RUN_DECISION_REFUSED_ACTION } from './continuation.js';
import { createAgentRuns, RUN_CLOSED_ACTION, type ScopeResolution } from './lifecycle.js';
import { HEARTBEAT_MS, LEASE_MS, STATUS_WINDOW_MS, type RunRow } from './model.js';

const WINDOW_MS = 60_000;
const UNAVAILABLE = { code: 'CONTINUATION_UNAVAILABLE', reason: undefined, message: '' };
const NOT_FOUND = { code: 'NOT_FOUND', reason: undefined, message: '' };
const SCOPE: ScopeResolution = { status: 'ok', scope: RIG_SCOPE };

/** The heavy-call rig with both continuation routes over it and a durable sink that keeps every event; `decider` is the copy whose `decide` the route calls. */
async function rigWith(script: Script = {}) {
  const events: AuditEvent[] = [];
  const sink = () => ({ record: async (event: AuditEvent) => void events.push(event) }) as unknown as AuditSink;
  const r = await heavyRig({ limits: { reads: HEAVY_READS }, waitExpiryMs: WINDOW_MS, ...script, durable: sink });
  const resolveScope = () => Promise.resolve(SCOPE);
  const routesOn = (copy: ReturnType<typeof createAgentRuns>) => ({
    decision: createAgentRunDecisionRoute({ store: r.store, resolveScope, decide: copy.decide, accessLost: copy.accessLost, durable: sink }),
    description: createAgentRunContinuationRoute({ store: r.store, resolveScope }),
  });
  const routes = routesOn(r.agent);
  const other = createAgentRuns({ ...r.deps, ownerId: 'owner-2' });
  const decideBy = (waitId: string | undefined, decision: 'confirm' | 'decline' = 'confirm', on = routes) => on.decision.handler(routeRequest(r.runId, { waitId, decision }));
  const describeBy = (on = routes) => on.description.handler(routeRequest(r.runId, undefined));
  return { ...r, events, routes, other, otherRoutes: routesOn(other), decideBy, describeBy };
}



/** Time passes on the store's clock and the process's timers together, one heartbeat at a time. */
async function pass(r: { readonly store: { advance(ms: number): void } }, ms: number): Promise<void> {
  for (let spent = 0; spent < ms; spent += HEARTBEAT_MS) {
    r.store.advance(Math.min(HEARTBEAT_MS, ms - spent));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  }
}
/** The process dies: its timers stop and nothing of it runs again. */
const die = () => vi.clearAllTimers();

const actions = (events: readonly AuditEvent[]) => events.map((event) => event.action);
const closings = (events: readonly AuditEvent[]) => events.filter((event) => event.action === RUN_CLOSED_ACTION);
const DATA = [SELECTED_ID, SELECTED, 'Zr582047391626'];
/** The events and what the row says of the run and its wait; the run's kept record of references is its result, not a value of the wait. */
const valueFree = (r: { readonly events: readonly AuditEvent[]; readonly row: () => RunRow }) => {
  const { entries: _entries, leads: _leads, ...row } = r.row();
  const text = JSON.stringify([r.events, row]);
  for (const value of DATA) expect(text).not.toContain(value);
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a wait ended by its window, its run or its process (failure cases first)', () => {
  it('outlives the run\'s time limit, which it pauses, and is decided through the route until its window; at the window the owner lapses it, the plan goes on and a later decision is refused', async () => {
    const decided = await rigWith({ limits: { reads: HEAVY_READS, timeMs: 10_000 } });
    await decided.waiting();
    await pass(decided, 30_000);
    expect(decided.row().state).toBe('waiting');
    expect(await decided.describeBy()).toMatchObject({ decideTimeLeftMs: WINDOW_MS - 30_000, decided: false });
    expect(await decided.decideBy(decided.row().wait?.id)).toEqual({ accepted: true });
    await pass(decided, HEARTBEAT_MS);
    await decided.settled;
    expect(decided.patternCalls()).toHaveLength(1);
    expect(decided.stepOf('run-patterns')?.state).not.toBe('not run');

    const lapsing = await rigWith({ limits: { reads: HEAVY_READS, timeMs: 10_000 } });
    await lapsing.waiting();
    const waitId = lapsing.row().wait?.id;
    await pass(lapsing, WINDOW_MS - HEARTBEAT_MS);
    expect(lapsing.row().state).toBe('waiting');
    await pass(lapsing, HEARTBEAT_MS);
    await lapsing.settled;
    expect(lapsing.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'confirmation-expired' });
    expect(lapsing.row().state).not.toBe('waiting');
    expect(lapsing.row().wait).toBeUndefined();
    expect(await refusalOf(lapsing.decideBy(waitId))).toEqual(UNAVAILABLE);
    expect(await refusalOf(lapsing.describeBy())).toEqual(UNAVAILABLE);
    expect(lapsing.patternCalls()).toEqual([]);
  });

  it('cannot be decided once the process died and the reaper ended the run failed with cause restart: the step stopped, or declined if a decline had won; a graceful shutdown the same', async () => {
    for (const how of ['crash', 'declined-then-crash', 'shutdown'] as const) {
      const r = await rigWith();
      await r.waiting();
      const waitId = r.row().wait?.id;
      if (how === 'declined-then-crash') {
        die();
        expect(await r.other.decide(r.runId, waitId ?? 'none', 'decline')).toEqual({ won: true });
      } else if (how === 'crash') die();
      if (how === 'shutdown') await r.agent.shutdown();
      else {
        r.store.advance(LEASE_MS + 1_000);
        // a dead owner's wait is not decided through the route, before the reaper ran and after
        expect(await refusalOf(r.decideBy(waitId, 'confirm', r.otherRoutes)), how).toEqual(UNAVAILABLE);
        await r.other.reap();
      }
      expect(r.row(), how).toMatchObject({ state: 'failed', cause: 'restart', wait: undefined });
      expect(r.stepOf('run-patterns'), how).toMatchObject(how === 'declined-then-crash' ? { state: 'not run', reason: 'declined' } : { state: 'stopped' });
      expect(await refusalOf(r.decideBy(waitId, 'confirm', r.otherRoutes)), how).toEqual(UNAVAILABLE);
      expect(await refusalOf(r.describeBy(r.otherRoutes)), how).toEqual(UNAVAILABLE);
      expect(r.patternCalls(), how).toEqual([]);
      expect(closings(r.events), how).toHaveLength(1);
      valueFree(r);
    }
  });

  it('settles a decision through the route racing Cancel, the window\'s end and the reaper with one winner: the step runs once or not at all, one closing event, and an ended run never runs again', async () => {
    for (const first of ['decision', 'end'] as const) {
      // Cancel
      const cancelled = await rigWith();
      await cancelled.waiting();
      const cancelWait = cancelled.row().wait?.id;
      const decision = () => refusalOf(cancelled.decideBy(cancelWait)).catch(() => 'accepted' as const);
      const cancel = () => cancelled.agent.cancel(cancelled.runId);
      const [answer] = first === 'decision' ? await Promise.all([decision(), cancel()]) : (await Promise.all([cancel(), decision()])).reverse();
      await pass(cancelled, HEARTBEAT_MS);
      await cancelled.settled;
      if (answer !== 'accepted') {
        expect(answer, first).toEqual(UNAVAILABLE);
        expect(cancelled.patternCalls(), first).toEqual([]);
      }
      expect(cancelled.patternCalls().length, first).toBeLessThanOrEqual(1);
      expect(cancelled.row().state, first).toBe('cancelled');
      expect(closings(cancelled.events), first).toHaveLength(1);
      expect(actions(cancelled.events).filter((action) => action === RUN_DECISION_ACTION).length, first).toBe(answer === 'accepted' ? 1 : 0);

      // the window's end, on the same tick
      const lapsing = await rigWith();
      await lapsing.waiting();
      const lapseWait = lapsing.row().wait?.id;
      // the owner's heartbeats keep its lease until one heartbeat before the window's end; the end then comes with no heartbeat in between
      await pass(lapsing, WINDOW_MS - HEARTBEAT_MS);
      lapsing.store.advance(HEARTBEAT_MS);
      const decide = () => refusalOf(lapsing.decideBy(lapseWait));
      const lapse = () => lapsing.agent.lapse(lapsing.runId);
      const [refused, lapsed] = first === 'decision' ? await Promise.all([decide(), lapse()]) : ((await Promise.all([lapse(), decide()])).reverse() as [Awaited<ReturnType<typeof decide>>, boolean]);
      expect(refused, first).toEqual(UNAVAILABLE);
      expect(lapsed, first).toBe(true);
      await lapsing.settled;
      expect(lapsing.stepOf('run-patterns'), first).toMatchObject({ state: 'not run', reason: 'confirmation-expired' });
      expect(lapsing.patternCalls(), first).toEqual([]);
      expect(closings(lapsing.events), first).toHaveLength(1);

      // the reaper, once the owner died
      const reaped = await rigWith();
      await reaped.waiting();
      const reapWait = reaped.row().wait?.id;
      die();
      reaped.store.advance(LEASE_MS + 1_000);
      const late = () => refusalOf(reaped.decideBy(reapWait, 'confirm', reaped.otherRoutes));
      const reap = () => reaped.other.reap();
      const [lateAnswer] = first === 'decision' ? await Promise.all([late(), reap()]) : ((await Promise.all([reap(), late()])).reverse() as [Awaited<ReturnType<typeof late>>, number]);
      expect(lateAnswer, first).toEqual(UNAVAILABLE);
      expect(reaped.row(), first).toMatchObject({ state: 'failed', cause: 'restart' });
      expect(reaped.patternCalls(), first).toEqual([]);
      expect(closings(reaped.events), first).toHaveLength(1);

      // an ended run is never running again, whatever arrives after its end
      for (const ended of [cancelled, reaped]) {
        const state = ended.row().state;
        await refusalOf(ended.decideBy(cancelWait, 'decline', ended.otherRoutes)).catch(() => undefined);
        await ended.other.reap();
        await pass(ended, HEARTBEAT_MS * 3);
        expect(ended.row().state, first).toBe(state);
        expect(closings(ended.events), first).toHaveLength(1);
      }
    }
  });

  it('answers NOT_FOUND and reads nothing once the close of its investigation removed the run', async () => {
    const r = await rigWith();
    await r.waiting();
    const waitId = r.row().wait?.id;
    // the close trigger and the delete cascade remove the run's row; the store's drop is the same removal
    r.store.drop(r.runId);
    expect(await refusalOf(r.decideBy(waitId))).toEqual(NOT_FOUND);
    expect(await refusalOf(r.decideBy(waitId, 'decline'))).toEqual(NOT_FOUND);
    expect(await refusalOf(r.describeBy())).toEqual(NOT_FOUND);
    expect(actions(r.events)).not.toContain(RUN_DECISION_REFUSED_ACTION);
    await pass(r, HEARTBEAT_MS);
    expect(r.patternCalls()).toEqual([]);
    await r.agent.shutdown();
  });
});

describe('a wait ended by Cancel', () => {
  it('ends the run cancelled with the wait\'s columns cleared; a decision is refused while the run is answerable and the one NOT_FOUND after its status window', async () => {
    const r = await rigWith();
    await r.waiting();
    const waitId = r.row().wait?.id;
    expect(await r.agent.cancel(r.runId)).toBe('cancelled');
    await r.settled;
    expect(r.row()).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user', wait: undefined, waitDecision: undefined });
    expect(r.row().waitExpiresAtMs).toBeUndefined();
    expect(await refusalOf(r.decideBy(waitId))).toEqual(UNAVAILABLE);
    expect(await refusalOf(r.describeBy())).toEqual(UNAVAILABLE);
    r.store.advance(STATUS_WINDOW_MS + 1);
    expect(await refusalOf(r.decideBy(waitId))).toEqual(NOT_FOUND);
    expect(await refusalOf(r.describeBy())).toEqual(NOT_FOUND);
    expect(r.patternCalls()).toEqual([]);
  });
});

describe('the audit of a wait, after each end', () => {
  it('keeps the wait\'s decision, refusal and step events, and no event or row holds a value', async () => {
    const declined = await rigWith();
    await declined.waiting();
    const waitId = declined.row().wait?.id;
    expect(await declined.decideBy(waitId, 'decline')).toEqual({ accepted: true });
    expect(await refusalOf(declined.decideBy(waitId))).toEqual(UNAVAILABLE);
    await pass(declined, HEARTBEAT_MS);
    await declined.settled;
    const kept = actions(declined.events);
    expect(kept.filter((action) => action === RUN_DECISION_ACTION)).toHaveLength(1);
    expect(kept.filter((action) => action === RUN_DECISION_REFUSED_ACTION)).toHaveLength(1);
    expect(declined.events.filter((event) => event.action === RUN_DECISION_ACTION).map((event) => agentRunAuditDetailSchema.parse((event.detail as { run: unknown }).run))).toEqual([{ phase: 'decision', runId: declined.runId, waitId, stepKey: 'run-patterns', decision: 'decline' }]);
    expect(closings(declined.events)).toHaveLength(1);
    valueFree(declined);

    for (const end of ['cancel', 'lapse', 'reaper'] as const) {
      const r = await rigWith();
      await r.waiting();
      const wait = r.row().wait?.id;
      await refusalOf(r.decideBy('0192f000-0000-7000-8000-00000000eeee'));
      const before = r.events.slice();
      if (end === 'cancel') await r.agent.cancel(r.runId);
      if (end === 'lapse') await pass(r, WINDOW_MS);
      if (end === 'reaper') {
        die();
        r.store.advance(LEASE_MS + 1_000);
        await r.other.reap();
      } else await r.settled;
      await refusalOf(r.decideBy(wait, 'confirm', r.otherRoutes));
      // every event written before the end is still there, in its order, after it
      expect(r.events.slice(0, before.length), end).toEqual(before);
      expect(actions(r.events).filter((action) => action === RUN_DECISION_REFUSED_ACTION), end).toHaveLength(2);
      expect(closings(r.events), end).toHaveLength(1);
      valueFree(r);
    }
  });
});

describe('a decision of a person whose access changed while the request ran', () => {
  it('writes nothing to the run and records no decision', async () => {
    const r = await rigWith();
    await r.waiting();
    const waitId = r.row().wait?.id;
    const changed = new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
    const request = { ...routeRequest(r.runId, { waitId, decision: 'confirm' }), confirmBeforeKeeping: () => Promise.reject(changed) };
    await expect(r.routes.decision.handler(request)).rejects.toBe(changed);
    expect(r.row().waitDecision).toBeUndefined();
    expect(actions(r.events)).not.toContain(RUN_DECISION_ACTION);
    expect(await r.decideBy(waitId)).toEqual({ accepted: true });
    expect(actions(r.events)).toContain(RUN_DECISION_ACTION);
    die();
  });
});
