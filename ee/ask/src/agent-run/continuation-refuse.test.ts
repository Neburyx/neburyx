import { agentRunAuditDetailSchema, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HEAVY_READS, heavyRig, INVESTIGATION, PERSON, refusalOf, RIG_SCOPE, routeRequest, SELECTED, SELECTED_ID, type Script } from '../testing/heavy-rig.js';
import { createAgentRunDecisionRoute, RUN_DECISION_ACTION, RUN_DECISION_REFUSED_ACTION } from './continuation.js';
import { createAgentRuns, RUN_CLOSED_ACTION, type ScopeResolution } from './lifecycle.js';
import { HEARTBEAT_MS } from './model.js';

const OTHER = '0192f000-0000-7000-8000-000000000002';
const ELSEWHERE = '0192f000-0000-7000-8000-0000000000a2';
const PATTERN_LABEL = 'Zr582047391626';

/** The bindings a run is bound to, each changed alone. */
const CHANGED: readonly [string, ScopeResolution][] = [
  ['policy version', { status: 'ok', scope: { ...RIG_SCOPE, policyVersion: 'p2' } }],
  ['mapping version', { status: 'ok', scope: { ...RIG_SCOPE, mappingVersion: 'm2' } }],
  ['pattern-list version', { status: 'ok', scope: { ...RIG_SCOPE, patternListVersion: 'list.2' } }],
  ['mask', { status: 'ok', scope: { ...RIG_SCOPE, mask: true } }],
  ['source', { status: 'ok', scope: { ...RIG_SCOPE, sourceId: 'other-source' } }],
];

/**
 * The heavy-call rig with the decision route over it. The scope is one value both the route and the owner's own bindings check read, as the host's one resolution would give them; `owner: false` gives the route a copy that does not own
 * the run, so the run ends only through the owner's check at its heartbeat.
 */
async function rigWith(script: Script = {}, options: { readonly owner?: boolean; readonly scope?: ScopeResolution } = {}) {
  const now = { scope: options.scope ?? ({ status: 'ok', scope: RIG_SCOPE } as ScopeResolution) };
  const events: AuditEvent[] = [];
  const failing = new Set<string>();
  const sink = () => ({ record: async (event: AuditEvent) => (failing.has(event.action) ? Promise.reject(new Error('refused')) : void events.push(event)) }) as unknown as AuditSink;
  const r = await heavyRig({ limits: { reads: HEAVY_READS }, waitExpiryMs: 60_000, ...script, durable: sink, scope: () => now.scope });
  const copy = options.owner === false ? createAgentRuns({ ...r.deps, ownerId: 'owner-2' }) : r.agent;
  const decide = vi.fn(copy.decide);
  const accessLost = vi.fn(copy.accessLost);
  const route = createAgentRunDecisionRoute({ store: r.store, resolveScope: () => Promise.resolve(now.scope), decide, accessLost, durable: sink });
  return { ...r, now, events, failing, decide, accessLost, route };
}



const refusedCauses = (events: readonly AuditEvent[]) => events.filter((event) => event.action === RUN_DECISION_REFUSED_ACTION).map((event) => agentRunAuditDetailSchema.parse((event.detail as { run: unknown }).run));
const DATA = [SELECTED_ID, SELECTED, PATTERN_LABEL];

afterEach(() => {
  vi.useRealTimers();
});

describe('a decision on a waiting step refused (failure cases first)', () => {
  it('refuses a confirm or a decline when one binding changed, without deciding or reading, records the refusal and ends the run access-lost on the copy that owns it', async () => {
    for (const [name, scope] of CHANGED) {
      for (const decision of ['confirm', 'decline'] as const) {
        const r = await rigWith();
        await r.waiting();
        r.now.scope = scope;
        const answer = await refusalOf(r.route.handler(routeRequest(r.runId, { waitId: r.row().wait?.id, decision })));
        expect(answer, `${name} ${decision}`).toEqual({ code: 'CONTINUATION_UNAVAILABLE', reason: undefined, message: '' });
        expect(r.decide).not.toHaveBeenCalled();
        expect(refusedCauses(r.events)).toEqual([{ phase: 'decision-refused', runId: r.runId, cause: 'binding' }]);
        expect(r.events.find((event) => event.action === RUN_DECISION_REFUSED_ACTION)?.result).toBe('denied');
        expect(r.events.map((event) => event.action).indexOf(RUN_DECISION_REFUSED_ACTION)).toBeLessThan(r.events.map((event) => event.action).indexOf(RUN_CLOSED_ACTION));
        await r.settled;
        expect(r.row()).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
        expect(r.patternCalls()).toEqual([]);
        expect(r.events.map((event) => event.action)).not.toContain(RUN_DECISION_ACTION);
      }
    }
  });

  it('records a decision whose access could not be checked as failed, and ends nothing for it', async () => {
    const faults: readonly ScopeResolution[] = [{ status: 'not-available', fault: true }];
    for (const scope of faults) {
      const r = await rigWith();
      await r.waiting();
      r.now.scope = scope;
      const answer = await refusalOf(r.route.handler(routeRequest(r.runId, { waitId: r.row().wait?.id, decision: 'confirm' })));
      expect(answer).toEqual({ code: 'SOURCE_UNAVAILABLE', reason: 'run-source-unavailable', message: '' });
      expect(r.events.find((event) => event.action === RUN_DECISION_REFUSED_ACTION)?.result).toBe('failed');
      expect(r.decide).not.toHaveBeenCalled();
      expect(r.accessLost).not.toHaveBeenCalled();
    }
  });

  it('records a refusal for a source that is not available as denied, and ends the run', async () => {
    const r = await rigWith();
    await r.waiting();
    r.now.scope = { status: 'not-available' };
    await refusalOf(r.route.handler(routeRequest(r.runId, { waitId: r.row().wait?.id, decision: 'confirm' })));
    expect(r.events.find((event) => event.action === RUN_DECISION_REFUSED_ACTION)?.result).toBe('denied');
    expect(r.accessLost).toHaveBeenCalledOnce();
  });

  it('ends the run through the owner\'s own bindings check at its heartbeat when the route\'s copy does not own it', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const r = await rigWith({}, { owner: false });
    await r.waiting();
    r.now.scope = CHANGED[0]?.[1] ?? { status: 'not-available' };
    expect((await refusalOf(r.route.handler(routeRequest(r.runId, { waitId: r.row().wait?.id, decision: 'confirm' })))).code).toBe('CONTINUATION_UNAVAILABLE');
    expect(r.accessLost).toHaveBeenCalledWith(r.runId);
    expect(r.row().state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    await r.settled;
    expect(r.row()).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
    expect(r.patternCalls()).toEqual([]);
  });

  it('decides a masked run whose bindings are unchanged', async () => {
    const masked = { status: 'ok', scope: { ...RIG_SCOPE, mask: true } } as const;
    const r = await rigWith({}, { scope: masked });
    await r.waiting();
    expect(r.row().mask).toBe(true);
    expect(await r.route.handler(routeRequest(r.runId, { waitId: r.row().wait?.id, decision: 'decline' }))).toEqual({ accepted: true });
    await r.settled;
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'declined' });
  });

  it('answers a source that cannot be served now as unavailable, records nothing and leaves the run to its own check, which ends it failed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const r = await rigWith();
    await r.waiting();
    r.now.scope = { status: 'unavailable' };
    expect(await refusalOf(r.route.handler(routeRequest(r.runId, { waitId: r.row().wait?.id, decision: 'confirm' })))).toEqual({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable', message: '' });
    expect(r.decide).not.toHaveBeenCalled();
    expect(r.accessLost).not.toHaveBeenCalled();
    expect(refusedCauses(r.events)).toEqual([]);
    expect(r.row().state).toBe('waiting');
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    await r.settled;
    expect(r.row()).toMatchObject({ state: 'failed', cause: 'dispatch-error' });
    expect(r.patternCalls()).toEqual([]);
  });

  it('answers SOURCE_UNAVAILABLE to a person who may no longer read the source, before anything about the wait, records the refusal and ends the run access-lost', async () => {
    const r = await rigWith();
    await r.waiting();
    r.now.scope = { status: 'not-available' };
    // a wait ID that is not the run's: the answer is the same, so it says nothing about the wait
    for (const waitId of [r.row().wait?.id, '0192f000-0000-7000-8000-00000000dddd']) {
      expect(await refusalOf(r.route.handler(routeRequest(r.runId, { waitId, decision: 'confirm' })))).toEqual({ code: 'SOURCE_UNAVAILABLE', reason: 'run-source-unavailable', message: '' });
      if (r.row().state !== 'waiting') break;
    }
    expect(r.decide).not.toHaveBeenCalled();
    expect(refusedCauses(r.events)[0]).toEqual({ phase: 'decision-refused', runId: r.runId, cause: 'access' });
    expect(r.events.find((event) => event.action === RUN_DECISION_REFUSED_ACTION)?.result).toBe('denied');
    await r.settled;
    expect(r.row()).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
    expect(r.patternCalls()).toEqual([]);
  });

  it('answers NOT_FOUND to a person who no longer holds the grant of the source, records the refusal and ends the run access-lost, deciding and reading nothing', async () => {
    const r = await rigWith();
    await r.waiting();
    const asked = { ...routeRequest(r.runId, { waitId: r.row().wait?.id, decision: 'confirm' }), sourceGranted: async () => false };
    expect(await refusalOf(r.route.handler(asked))).toEqual({ code: 'NOT_FOUND', reason: undefined, message: '' });
    expect(refusedCauses(r.events)).toEqual([{ phase: 'decision-refused', runId: r.runId, cause: 'access' }]);
    expect(r.events.find((event) => event.action === RUN_DECISION_REFUSED_ACTION)?.result).toBe('denied');
    expect(r.decide).not.toHaveBeenCalled();
    await r.settled;
    expect(r.row()).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
    expect(r.patternCalls()).toEqual([]);
  });

  it('answers the host\'s NOT_FOUND to a person who lost the investigation, whose run ends access-lost by the owner\'s check with its closing event, and to a decision on a run the close of its investigation removed', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const lost = await rigWith();
    await lost.waiting();
    const waitId = lost.row().wait?.id;
    lost.now.scope = { status: 'not-available' };
    // the host resolved no investigation for the person: the route answers before it reads the run
    expect(await refusalOf(lost.route.handler(routeRequest(lost.runId, { waitId, decision: 'confirm' }, { investigationId: null })))).toEqual({ code: 'NOT_FOUND', reason: undefined, message: '' });
    expect(lost.events.map((event) => event.action)).not.toContain(RUN_DECISION_REFUSED_ACTION);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    await lost.settled;
    expect(lost.row()).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
    expect(lost.events.filter((event) => event.action === RUN_CLOSED_ACTION)).toHaveLength(1);
    expect(lost.patternCalls()).toEqual([]);

    const closed = await rigWith();
    await closed.waiting();
    const closedWait = closed.row().wait?.id;
    // the close trigger of the investigation removes its runs; the store's drop is the same removal
    closed.store.drop(closed.runId);
    expect(await refusalOf(closed.route.handler(routeRequest(closed.runId, { waitId: closedWait, decision: 'confirm' })))).toEqual({ code: 'NOT_FOUND', reason: undefined, message: '' });
    expect(closed.events.map((event) => event.action)).not.toContain(RUN_DECISION_REFUSED_ACTION);
    expect(closed.patternCalls()).toEqual([]);
    await closed.agent.shutdown();
  });

  it('answers AUDIT_UNAVAILABLE when the refusal cannot be recorded, reads nothing, and the run still ends through the owner\'s bindings check', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    for (const scope of [CHANGED[0]?.[1], { status: 'not-available' } as const]) {
      const r = await rigWith();
      await r.waiting();
      r.failing.add(RUN_DECISION_REFUSED_ACTION);
      r.now.scope = scope ?? { status: 'not-available' };
      expect(await refusalOf(r.route.handler(routeRequest(r.runId, { waitId: r.row().wait?.id, decision: 'confirm' })))).toEqual({ code: 'AUDIT_UNAVAILABLE', reason: undefined, message: '' });
      expect(r.accessLost).not.toHaveBeenCalled();
      expect(r.row()).toMatchObject({ state: 'waiting', waitDecision: undefined });
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
      await r.settled;
      expect(r.row()).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
      expect(r.patternCalls()).toEqual([]);
    }
  });

  it('answers another person, another investigation and an unknown run with the one NOT_FOUND, writes no event and leaves the run as it was', async () => {
    const r = await rigWith();
    await r.waiting();
    const body = { waitId: r.row().wait?.id, decision: 'confirm' };
    const before = { row: JSON.stringify(r.row()), events: r.events.length };
    const answers = await Promise.all([
      refusalOf(r.route.handler(routeRequest(r.runId, body, { principalId: OTHER }))),
      refusalOf(r.route.handler(routeRequest(r.runId, body, { investigationId: ELSEWHERE }))),
      refusalOf(r.route.handler(routeRequest('0192f000-0000-7000-8000-00000000ffff', body))),
    ]);
    for (const answer of answers) expect(answer).toEqual({ code: 'NOT_FOUND', reason: undefined, message: '' });
    expect(JSON.stringify(r.row())).toBe(before.row);
    expect(r.events).toHaveLength(before.events);
    expect(r.decide).not.toHaveBeenCalled();
    expect(r.accessLost).not.toHaveBeenCalled();
    await r.agent.cancel(r.runId);
  });
});

describe('a refusal given to the owner of the run', () => {
  it('holds none of the run\'s data in its answer, its event or the row, and two refusals that differ only in their cause have the same body', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const answers: unknown[] = [];
    // a stale binding
    const stale = await rigWith();
    await stale.waiting();
    stale.now.scope = CHANGED[1]?.[1] ?? { status: 'not-available' };
    answers.push(await refusalOf(stale.route.handler(routeRequest(stale.runId, { waitId: stale.row().wait?.id, decision: 'confirm' }))));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    await stale.settled;
    // another wait, a decided wait, a lapsed wait and an ended run, for an owner who still has access
    const live = await rigWith({ waitExpiryMs: 60_000 });
    await live.waiting();
    const waitId = live.row().wait?.id ?? 'none';
    answers.push(await refusalOf(live.route.handler(routeRequest(live.runId, { waitId: '0192f000-0000-7000-8000-00000000eeee', decision: 'confirm' }))));
    expect(await createAgentRuns({ ...live.deps, ownerId: 'owner-2' }).decide(live.runId, waitId, 'decline')).toEqual({ won: true });
    answers.push(await refusalOf(live.route.handler(routeRequest(live.runId, { waitId, decision: 'confirm' }))));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    await live.settled;
    answers.push(await refusalOf(live.route.handler(routeRequest(live.runId, { waitId, decision: 'confirm' }))));
    const lapsing = await rigWith({ waitExpiryMs: 5_000 });
    await lapsing.waiting();
    lapsing.store.advance(5_000);
    answers.push(await refusalOf(lapsing.route.handler(routeRequest(lapsing.runId, { waitId: lapsing.row().wait?.id, decision: 'confirm' }))));
    await lapsing.agent.cancel(lapsing.runId);

    expect(new Set(answers.map((answer) => JSON.stringify(answer)))).toEqual(new Set([JSON.stringify({ code: 'CONTINUATION_UNAVAILABLE', message: '' })]));
    expect(refusedCauses(stale.events).map((detail) => detail.phase === 'decision-refused' && detail.cause)).toEqual(['binding']);
    expect(refusedCauses(live.events).map((detail) => detail.phase === 'decision-refused' && detail.cause)).toEqual(['unavailable', 'unavailable', 'unavailable']);
    // what a refusal leaves: its answer, its whole event, and the wait columns of the row (a refusal writes nothing else to the run)
    const refusalEvents = [stale, live, lapsing].flatMap((each) => each.events.filter((event) => event.action === RUN_DECISION_REFUSED_ACTION));
    const text = JSON.stringify([answers, refusalEvents, [stale, live, lapsing].map((each) => ({ wait: each.row().wait, decision: each.row().waitDecision }))]);
    for (const value of DATA) expect(text).not.toContain(value);
  });
});
