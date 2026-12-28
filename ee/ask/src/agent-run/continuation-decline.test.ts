import { agentRunAuditDetailSchema, agentRunStatusResponseSchema, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HEAVY_READS, heavyRig, KEYS_PER_PAGE, preset, refusalOf, RIG_SCOPE, routeRequest, SELECTED, SELECTED_ID, type Script } from '../testing/heavy-rig.js';
import { packPatternToolName } from '../agent/plan.js';
import { createAgentRunDecisionRoute, RUN_DECISION_ACTION, RUN_DECISION_REFUSED_ACTION } from './continuation.js';
import { createAgentRuns, RUN_CLOSED_ACTION, type ScopeResolution } from './lifecycle.js';
import { HEARTBEAT_MS, LEASE_MS } from './model.js';
import { resultOf } from './result.js';
import { createAgentRunStatusRoute } from './status.js';

const WINDOW_MS = 60_000;
const UNAVAILABLE = { code: 'CONTINUATION_UNAVAILABLE', reason: undefined, message: '' };
const DATA = [SELECTED_ID, SELECTED, 'Zr582047391626'];
const BOUNDS = { hops: 2, windowsDays: [90, 365] };

/** The heavy-call rig with the decision and status routes over it; the durable sink keeps every event and fails the actions a test names. */
async function rigWith(script: Script = {}) {
  const now = { scope: { status: 'ok', scope: RIG_SCOPE } as ScopeResolution };
  const events: AuditEvent[] = [];
  const failing = new Set<string>();
  /** A write of the named action that waits until the test lets it go on. */
  const slow = new Map<string, Promise<void>>();
  const sink = () =>
    ({
      record: async (event: AuditEvent) => {
        await slow.get(event.action);
        if (failing.has(event.action)) throw new Error('refused');
        events.push(event);
      },
    }) as unknown as AuditSink;
  const r = await heavyRig({ limits: { reads: HEAVY_READS }, waitExpiryMs: WINDOW_MS, ...script, durable: sink, scope: () => now.scope });
  const decide = vi.fn(r.agent.decide);
  const route = createAgentRunDecisionRoute({ store: r.store, resolveScope: () => Promise.resolve(now.scope), decide, accessLost: r.agent.accessLost, durable: sink });
  const status = createAgentRunStatusRoute({ store: r.store, reap: (userId) => r.agent.reap(userId), currentBinding: () => ({ policyVersion: 'p1', mappingVersion: 'm1', mask: false }) });
  /** The host's order: the body is parsed by the route's strict schema before the handler runs. */
  const post = (body: unknown) => route.handler(routeRequest(r.runId, route.requestSchema?.parse(body)));
  const decline = (waitId: string | undefined = r.row().wait?.id) => post({ waitId, decision: 'decline' });
  const unchanged = async () => ({ restricted: false, sourceChanged: false, copies: [] });
  const statusOf = async () => agentRunStatusResponseSchema.parse(await status.handler({ ...routeRequest(r.runId, undefined), checkStored: unchanged }));
  const other = createAgentRuns({ ...r.deps, ownerId: 'owner-2' });
  return { ...r, now, events, failing, slow, decide, route, post, decline, statusOf, other };
}

async function pass(r: { readonly store: { advance(ms: number): void } }, ms: number): Promise<void> {
  for (let spent = 0; spent < ms; spent += HEARTBEAT_MS) {
    r.store.advance(Math.min(HEARTBEAT_MS, ms - spent));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  }
}
const die = () => vi.clearAllTimers();
const count = (events: readonly AuditEvent[], action: string) => events.filter((event) => event.action === action).length;
const decisions = (events: readonly AuditEvent[]) => events.filter((event) => event.action === RUN_DECISION_ACTION).map((event) => agentRunAuditDetailSchema.parse((event.detail as { run: unknown }).run));
const settle = (promise: Promise<unknown>) => promise.then(() => 'accepted' as const, () => 'refused' as const);

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a decline of a waiting step refused or contended (failure cases first)', () => {
  it('takes exactly one of two decisions at once, a confirm and a decline or two of one kind; the other is refused, and nothing is read or skipped twice', async () => {
    for (const pair of [['confirm', 'decline'], ['decline', 'confirm'], ['decline', 'decline'], ['confirm', 'confirm']] as const) {
      const r = await rigWith();
      await r.waiting();
      const waitId = r.row().wait?.id;
      const answers = await Promise.all(pair.map((decision) => settle(r.post({ waitId, decision }))));
      expect(answers.filter((answer) => answer === 'accepted'), pair.join('+')).toHaveLength(1);
      const won = pair[answers.indexOf('accepted')];
      await r.settled;
      expect(decisions(r.events).map((detail) => detail.phase === 'decision' && detail.decision), pair.join('+')).toEqual([won]);
      expect(count(r.events, RUN_DECISION_REFUSED_ACTION), pair.join('+')).toBe(1);
      expect(r.patternCalls(), pair.join('+')).toEqual(won === 'confirm' ? [packPatternToolName(0)] : []);
      expect(r.stepOf('run-patterns')?.outcomes?.filter((outcome) => outcome.code === 'declined'), pair.join('+')).toHaveLength(won === 'decline' ? 1 : 0);
    }
  });

  it('is refused exactly as any decision on a failing check: lost access, a stale binding, an ended run and a lapsed wait', async () => {
    const cases: readonly [string, (r: Awaited<ReturnType<typeof rigWith>>) => Promise<void>, string][] = [
      ['lost access', async (r) => void (r.now.scope = { status: 'not-available' }), 'SOURCE_UNAVAILABLE'],
      ['stale binding', async (r) => void (r.now.scope = { status: 'ok', scope: { ...RIG_SCOPE, policyVersion: 'p2' } }), 'CONTINUATION_UNAVAILABLE'],
      ['ended run', async (r) => void (await r.agent.cancel(r.runId)), 'CONTINUATION_UNAVAILABLE'],
      ['lapsed wait', async (r) => {
        await pass(r, WINDOW_MS - HEARTBEAT_MS);
        r.store.advance(HEARTBEAT_MS);
      }, 'CONTINUATION_UNAVAILABLE'],
    ];
    for (const [name, fail, code] of cases) {
      const r = await rigWith();
      await r.waiting();
      const waitId = r.row().wait?.id;
      await fail(r);
      expect((await refusalOf(r.decline(waitId))).code, name).toBe(code);
      expect(r.decide, name).not.toHaveBeenCalled();
      expect(count(r.events, RUN_DECISION_ACTION), name).toBe(0);
      expect(count(r.events, RUN_DECISION_REFUSED_ACTION), name).toBe(1);
      expect(r.row().waitDecision === 'decline', name).toBe(false);
      await pass(r, HEARTBEAT_MS);
      expect(r.stepOf('run-patterns')?.outcomes?.some((outcome) => outcome.code === 'declined') ?? false, name).toBe(false);
      expect(r.patternCalls(), name).toEqual([]);
      if (r.row().state === 'running' || r.row().state === 'waiting') await r.agent.cancel(r.runId);
    }
  });

  it('answers AUDIT_UNAVAILABLE when its event cannot be written: the transaction rolls back, no decision is on the row and the run still waits', async () => {
    const r = await rigWith();
    await r.waiting();
    r.failing.add(RUN_DECISION_ACTION);
    expect(await refusalOf(r.decline())).toEqual({ code: 'AUDIT_UNAVAILABLE', reason: undefined, message: '' });
    expect(r.row()).toMatchObject({ state: 'waiting', waitDecision: undefined });
    expect(r.patternCalls()).toEqual([]);
    r.failing.clear();
    expect(await r.decline()).toEqual({ accepted: true });
    await r.settled;
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'declined' });
  });

  it('leaves the wait to a Cancel that lands while its event is being written and then fails: AUDIT_UNAVAILABLE, nothing declined, the run cancelled, no read', async () => {
    const r = await rigWith();
    await r.waiting();
    let release: () => void = () => undefined;
    r.slow.set(RUN_DECISION_ACTION, new Promise<void>((resolve) => (release = resolve)));
    r.failing.add(RUN_DECISION_ACTION);
    const declined = refusalOf(r.decline());
    await new Promise((resolve) => setImmediate(resolve));
    const cancelled = r.agent.cancel(r.runId);
    await new Promise((resolve) => setImmediate(resolve));
    expect(r.row()).toMatchObject({ state: 'waiting', waitDecision: undefined });
    release();
    expect(await declined).toEqual({ code: 'AUDIT_UNAVAILABLE', reason: undefined, message: '' });
    expect(await cancelled).toBe('cancelled');
    await r.settled;
    expect(r.row()).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'stopped' });
    expect(count(r.events, RUN_DECISION_ACTION)).toBe(0);
    expect(r.patternCalls()).toEqual([]);
  });

  it('refuses another decision, another field or a missing wait ID by the strict schema, and nothing is written', async () => {
    const r = await rigWith();
    await r.waiting();
    const waitId = r.row().wait?.id;
    const before = { row: JSON.stringify(r.row()), events: r.events.length };
    for (const body of [{ waitId, decision: 'skip' }, { waitId, decision: 'decline', reads: 1 }, { waitId, decision: 'decline', position: 0 }, { decision: 'decline' }, { waitId: 'not-a-uuid', decision: 'decline' }]) {
      expect(() => r.post(body), JSON.stringify(body)).toThrow();
    }
    expect(JSON.stringify(r.row())).toBe(before.row);
    expect(r.events).toHaveLength(before.events);
    expect(r.decide).not.toHaveBeenCalled();
    await r.agent.cancel(r.runId);
  });

  it('settles a decline racing Cancel, the window\'s end and the reaper with one winner: taken and the plan goes on, or the end wins; no read, one closing event', async () => {
    for (const order of ['decline lands first', 'end lands first', 'together'] as const) {
      // Cancel
      const cancelled = await rigWith();
      await cancelled.waiting();
      const waitId = cancelled.row().wait?.id;
      const decline = () => settle(cancelled.decline(waitId));
      const cancel = () => cancelled.agent.cancel(cancelled.runId);
      let answer: 'accepted' | 'refused';
      if (order === 'decline lands first') {
        answer = await decline();
        await cancel();
      } else if (order === 'end lands first') {
        await cancel();
        answer = await decline();
      } else [answer] = await Promise.all([decline(), cancel()]);
      if (order !== 'together') expect(answer, order).toBe(order === 'decline lands first' ? 'accepted' : 'refused');
      await pass(cancelled, HEARTBEAT_MS);
      await cancelled.settled;
      expect(cancelled.row().state, order).toBe('cancelled');
      expect(count(cancelled.events, RUN_DECISION_ACTION), order).toBe(answer === 'accepted' ? 1 : 0);
      expect(cancelled.patternCalls(), order).toEqual([]);
      expect(count(cancelled.events, RUN_CLOSED_ACTION), order).toBe(1);

      // the window's end: a decline before it is taken and the plan goes on; at it the lapse wins
      const lapsing = await rigWith();
      await lapsing.waiting();
      const lapseWait = lapsing.row().wait?.id;
      await pass(lapsing, WINDOW_MS - HEARTBEAT_MS);
      if (order === 'decline lands first') {
        expect(await lapsing.decline(lapseWait), order).toEqual({ accepted: true });
        lapsing.store.advance(HEARTBEAT_MS);
        expect(await lapsing.agent.lapse(lapsing.runId), order).toBe(false);
      } else {
        lapsing.store.advance(HEARTBEAT_MS);
        const [refused, lapsed] = order === 'together' ? await Promise.all([refusalOf(lapsing.decline(lapseWait)), lapsing.agent.lapse(lapsing.runId)]) : [undefined, await lapsing.agent.lapse(lapsing.runId)];
        if (order === 'end lands first') expect(await refusalOf(lapsing.decline(lapseWait)), order).toEqual(UNAVAILABLE);
        else expect(refused, order).toEqual(UNAVAILABLE);
        expect(lapsed, order).toBe(true);
      }
      await pass(lapsing, HEARTBEAT_MS);
      await lapsing.settled;
      expect(lapsing.stepOf('run-patterns'), order).toMatchObject({ state: 'not run', reason: order === 'decline lands first' ? 'declined' : 'confirmation-expired' });
      expect(lapsing.patternCalls(), order).toEqual([]);
      expect(count(lapsing.events, RUN_CLOSED_ACTION), order).toBe(1);

      // the reaper, once the owner died: the route sees the lapsed lease and refuses, whichever lands first
      const reaped = await rigWith();
      await reaped.waiting();
      const reapWait = reaped.row().wait?.id;
      die();
      reaped.store.advance(LEASE_MS + 1_000);
      const late = () => refusalOf(reaped.decline(reapWait));
      const reap = () => reaped.other.reap();
      const lateAnswer = order === 'decline lands first' ? await late().then(async (refused) => (await reap(), refused)) : order === 'end lands first' ? await reap().then(late) : (await Promise.all([late(), reap()]))[0];
      expect(lateAnswer, order).toEqual(UNAVAILABLE);
      expect(reaped.row(), order).toMatchObject({ state: 'failed', cause: 'restart' });
      expect(reaped.patternCalls(), order).toEqual([]);
      expect(count(reaped.events, RUN_CLOSED_ACTION), order).toBe(1);
    }
  });
});

describe('a decline of a waiting step', () => {
  it('wins with its event, reads nothing, leaves the call not run and declined with its position, and the run goes on with its next step; the status shows the step not run only when the declined call was its only call', async () => {
    const r = await rigWith();
    await r.waiting();
    const waitId = r.row().wait?.id;
    const reads = r.reads();
    expect(await r.decline(waitId)).toEqual({ accepted: true });
    expect(decisions(r.events)).toEqual([{ phase: 'decision', runId: r.runId, waitId, stepKey: 'run-patterns', decision: 'decline' }]);
    await r.settled;
    expect(r.patternCalls()).toEqual([]);
    expect(r.reads()).toBeGreaterThan(reads);
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'declined', outcomes: [{ code: 'declined', position: 0 }] });
    expect(r.stepOf('find-cycles')?.state).toBe('done');
    const shown = (await r.statusOf()).steps.find((step) => step.key === 'run-patterns');
    expect(shown).toMatchObject({ state: 'not run', reason: 'declined', notRun: [{ position: 0, reason: 'declined' }] });

    // beside a call that ran, the step is shown as that call ended, with the declined call on its own line
    const beside = await rigWith({ limits: { reads: 40 }, patterns: [preset('p0'), preset('p1')], boundOf: (position) => ({ reads: position === 0 ? 12 : 1, keysPerPage: KEYS_PER_PAGE }) });
    await beside.waiting();
    expect(await beside.decline()).toEqual({ accepted: true });
    await beside.settled;
    expect(beside.patternCalls()).toEqual([packPatternToolName(1)]);
    const step = (await beside.statusOf()).steps.find((each) => each.key === 'run-patterns');
    expect(step).toMatchObject({ state: 'done', notRun: [{ position: 0, reason: 'declined' }] });
    expect(step?.reason).toBeUndefined();
  });

  it('is never worded as checked and found nothing: a run whose other checks found an exact zero ends found-nothing and its result names the declined call among the calls not run', async () => {
    const r = await rigWith();
    await r.waiting();
    expect(await r.decline()).toEqual({ accepted: true });
    await r.settled;
    const row = r.row();
    expect(row.state).toBe('found-nothing');
    const result = resultOf(row, row.leads, new Set(), undefined, BOUNDS);
    expect(result.patterns).toEqual([expect.objectContaining({ position: 0, code: 'declined' })]);
    expect(result.patterns[0]?.call).toBeUndefined();
    const patternStep = result.steps.find((step) => step.key === 'run-patterns');
    expect(patternStep?.state).toBe('not run');
    expect(patternStep?.outcomes).toEqual([expect.objectContaining({ code: 'declined', position: 0 })]);
    expect(patternStep?.count).toBeUndefined();
  });

  it('with a scripted tool that declares a wait, discards the held continuation through the host\'s skip and never runs it later', async () => {
    const r = await rigWith({ limits: { reads: 40 }, probeWaits: () => true });
    await r.waiting();
    expect(r.patternCalls()).toEqual([packPatternToolName(0)]);
    expect(await r.decline()).toEqual({ accepted: true });
    await r.settled;
    expect(r.resumes.map((each) => each.decision)).toEqual(['skip']);
    expect(r.patternCalls()).toEqual([packPatternToolName(0)]);
    expect(r.stepOf('run-patterns')?.outcomes?.some((outcome) => outcome.code === 'declined')).toBe(true);
    const text = JSON.stringify([r.events, { ...r.row(), entries: undefined, leads: undefined }]);
    for (const value of DATA) expect(text).not.toContain(value);
  });
});

