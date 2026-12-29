import { AGENT_PATTERN_LABEL_MAX, ExtensionRefusal, agentRunContinuationResponseSchema, type AuditEvent, type AuditSink, type ExtensionRequest, type PackPatternList } from '@neburyx/contracts';
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveRecordScope } from '../compose-agent.js';
import { createAgentRunContinuationRoute, createAgentRunDecisionRoute } from './continuation.js';
import { createAgentRuns, type AgentRunDeps, type ScopeResolution, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, HEARTBEAT_MS, LEASE_MS, type PlanDescriptor, type RunRow } from './model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const ELSEWHERE = '0192f000-0000-7000-8000-0000000000a2';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'run-patterns', producesLeads: false }, { key: 'rank', producesLeads: true }] };
const SCOPE = { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: 'list-1' };
const LABELS = ['Shared address', 'Shared phone'];
const MAX_READS = 4;
const WAIT_EXPIRY_MS = 10_000;

interface RigData {
  /** The values the rig's source holds: its entity ID and the references its reads return. */
  readonly entityId: string;
  readonly reference: string;
}
const FIRST_DATA: RigData = { entityId: 'Qv840193726651', reference: 'ref-Qv840193726651' };
const SECOND_DATA: RigData = { entityId: 'Hn205938471162', reference: 'ref-Hn205938471162' };

interface Rig {
  readonly store: MemoryAgentRunStore;
  readonly deps: AgentRunDeps;
  readonly gateCalls: () => number;
  readonly events: AuditEvent[];
  scope: ScopeResolution;
}

function rig(data: RigData = FIRST_DATA, mask = false): Rig {
  const store = createMemoryAgentRunStore();
  let calls = 0;
  const events: AuditEvent[] = [];
  const sink = { record: async (event: AuditEvent) => void events.push(event) } as unknown as AuditSink;
  const r: Rig = {
    store,
    events,
    gateCalls: () => calls,
    scope: { status: 'ok', scope: { ...SCOPE, mask } },
    deps: undefined as unknown as AgentRunDeps,
  };
  (r as { deps: AgentRunDeps }).deps = {
    store,
    runEvents: rowEvidence(store),
    durable: () => sink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { ...SCOPE, mask } }),
    createDispatch: () => ({
      run: async () => {
        calls += 1;
        return { text: 'ok', stepId: `step-${calls}`, outcome: 'ok' as const, entry: { tool: 'get_elements', kind: 'read' as const, coverage: ['exact' as const], cost: { reads: 1, pages: 1, rows: 1, timeMs: 1 }, references: [data.reference] } };
      },
      counts: () => ({ steps: calls, rows: calls, reads: calls, reached: undefined }),
      takeFailedStep: () => undefined,
    }),
    limits: DEFAULT_RUN_LIMITS,
    ownerId: 'owner-1',
    waitExpiryMs: WAIT_EXPIRY_MS,
  };
  return r;
}

const startRequest: StartRequest = { principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never };
const list = (version = SCOPE.patternListVersion): PackPatternList => ({ version, patterns: LABELS.map((label, at) => ({ id: `p${at}`, label })) }) as unknown as PackPatternList;
const readRequest = (runId: string, over: { principalId?: string; investigationId?: string | null; patterns?: PackPatternList } = {}): ExtensionRequest =>
  ({
    principalId: over.principalId ?? PERSON,
    principalRole: 'investigator',
    traceId: 'trace-1',
    policyMasks: async () => false,
    sourceGranted: async () => true,
    params: { id: over.investigationId ?? INVESTIGATION, runId },
    ...(over.investigationId === null ? {} : { investigation: { id: over.investigationId ?? INVESTIGATION, sourceId: SCOPE.sourceId } }),
    packPatterns: () => over.patterns ?? list(),
  }) as unknown as ExtensionRequest;

const routeOf = (r: Rig) => createAgentRunContinuationRoute({ store: r.store, resolveScope: () => Promise.resolve(r.scope) });
const describeOn = (r: Rig, runId: string, over: Parameters<typeof readRequest>[1] = {}) => routeOf(r).handler(readRequest(runId, over)) as Promise<unknown>;

async function refusalOf(promise: Promise<unknown>): Promise<{ code: string; reason: unknown; message: string }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExtensionRefusal) return { code: error.code, reason: error.reason, message: error.message };
    throw error;
  }
  return assert.fail('the route did not refuse');
}

/** Starts a run whose plan reads once and then waits on a heavy pattern call at position 1, and holds there until the test ends it. */
async function startWaiting(r: Rig, data: RigData = FIRST_DATA, agent = createAgentRuns(r.deps)) {
  const started = await agent.start({
    request: startRequest,
    investigationId: INVESTIGATION,
    descriptor: DESCRIPTOR,
    plan: async (run) => {
      await run.step('look', { callId: 'c1', name: 'get_elements', args: { entity: data.entityId } });
      await run.wait('run-patterns', { call: { callId: 'c2', name: 'pack_pattern_1', args: { entity: data.entityId } }, tag: { position: 1 }, fits: () => true, description: { reads: 'pack_pattern_1', maxReads: MAX_READS } });
      return 'finished';
    },
  });
  if (!started.ok) throw new Error('start');
  await vi.waitFor(() => expect(r.store.rows.get(started.runId)?.state).toBe('waiting'));
  return { runId: started.runId, agent, settled: started.settled };
}

const rowOf = (r: Rig, id: string): RunRow => {
  const found = r.store.rows.get(id);
  if (found === undefined) throw new Error('no such run');
  return found;
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the waiting step of a run, described to its owner (failure cases first)', () => {
  it('gives no description and no count when the source is no longer readable or a binding changed: SOURCE_UNAVAILABLE or CONTINUATION_UNAVAILABLE, one case per binding', async () => {
    const cases: readonly [string, ScopeResolution, string][] = [
      ['the source no longer readable', { status: 'not-available' }, 'SOURCE_UNAVAILABLE'],
      ['another policy version', { status: 'ok', scope: { ...SCOPE, policyVersion: 'p2' } }, 'CONTINUATION_UNAVAILABLE'],
      ['another mapping version', { status: 'ok', scope: { ...SCOPE, mappingVersion: 'm2' } }, 'CONTINUATION_UNAVAILABLE'],
      ['another pattern-list version', { status: 'ok', scope: { ...SCOPE, patternListVersion: 'list-2' } }, 'CONTINUATION_UNAVAILABLE'],
      ['no pattern list now', { status: 'ok', scope: { ...SCOPE, patternListVersion: undefined } }, 'CONTINUATION_UNAVAILABLE'],
      ['another mask', { status: 'ok', scope: { ...SCOPE, mask: true } }, 'CONTINUATION_UNAVAILABLE'],
      ['another source', { status: 'ok', scope: { ...SCOPE, sourceId: 'src-2' } }, 'CONTINUATION_UNAVAILABLE'],
    ];
    const r = rig();
    const run = await startWaiting(r);
    for (const [name, scope, code] of cases) {
      r.scope = scope;
      const refusal = await refusalOf(describeOn(r, run.runId));
      expect(refusal, name).toEqual({ code, reason: code === 'SOURCE_UNAVAILABLE' ? 'run-source-unavailable' : undefined, message: '' });
    }
    expect(rowOf(r, run.runId).state).toBe('waiting');
    await run.agent.cancel(run.runId);
  });

  it.each([false, true])('answers the one NOT_FOUND with one denied event once the grant of the source is gone, for a waiting run and for an id that is none, the event writer failing: %s', async (queueFails) => {
    const r = rig();
    const run = await startWaiting(r);
    for (const runId of [run.runId, '0192f000-0000-7000-8000-00000000ffff']) {
      const queued: AuditEvent[] = [];
      const audit = { record: async (event: AuditEvent) => (queueFails ? Promise.reject(new Error('down')) : void queued.push(event)) } as AuditSink;
      const asked = { ...readRequest(runId), audit, sourceGranted: async () => false, sourceReadable: async () => false } as unknown as ExtensionRequest;
      expect(await refusalOf(routeOf(r).handler(asked) as Promise<unknown>)).toEqual({ code: 'NOT_FOUND', reason: undefined, message: '' });
      expect(queued).toEqual(queueFails ? [] : [{ actorId: PERSON, actorRole: 'investigator', action: 'agent.run.continuation.read', result: 'denied', sourceId: 'src-1', investigationId: INVESTIGATION, resourceType: 'agent-run', resourceRef: runId, traceId: 'trace-1' }]);
    }
    await run.agent.cancel(run.runId);
  });

  it('sends no cost, reads left or run time left for a person a type is hidden from under the same access, and keeps the time to decide', async () => {
    const r = rig();
    const run = await startWaiting(r);
    r.store.rows.set(run.runId, { ...rowOf(r, run.runId), hiddenTypes: { entityTypes: ['Hidden'], relationshipTypes: [] } });
    const hidden = { ...readRequest(run.runId), hiddenTypes: () => ({ entityTypes: ['Hidden'], relationshipTypes: [], names: [], shown: { entityTypes: [], relationshipTypes: [], derivedRules: [] } }) } as unknown as ExtensionRequest;
    const answer = agentRunContinuationResponseSchema.parse(await routeOf(r).handler(hidden));
    expect(answer).toEqual({ runId: run.runId, waitId: rowOf(r, run.runId).wait?.id, stepKey: 'run-patterns', position: 1, label: LABELS[1], decideTimeLeftMs: WAIT_EXPIRY_MS, decided: false });
    await run.agent.cancel(run.runId);
  });

  it.each([false, true])('writes one denied event for a step asked for after the source is lost, and answers the same with the event writer failing: %s', async (queueFails) => {
    const r = rig();
    const run = await startWaiting(r);
    r.scope = { status: 'not-available' };
    const queued: AuditEvent[] = [];
    const audit = { record: async (event: AuditEvent) => (queueFails ? Promise.reject(new Error('down')) : void queued.push(event)) } as AuditSink;
    const asked = { ...readRequest(run.runId), audit, principalRole: 'investigator', traceId: 'trace-1', sourceReadable: async () => false } as unknown as ExtensionRequest;
    expect((await refusalOf(routeOf(r).handler(asked) as Promise<unknown>)).code).toBe('SOURCE_UNAVAILABLE');
    expect(queued).toEqual(queueFails ? [] : [{ actorId: PERSON, actorRole: 'investigator', action: 'agent.run.continuation.read', result: 'denied', sourceId: 'src-1', investigationId: INVESTIGATION, resourceType: 'agent-run', resourceRef: run.runId, traceId: 'trace-1' }]);
    await run.agent.cancel(run.runId);
  });

  it('writes one failed event when the source check throws for a step that is refused, and none for a step whose bindings changed', async () => {
    const r = rig();
    const run = await startWaiting(r);
    const queued: AuditEvent[] = [];
    const audit = { record: async (event: AuditEvent) => void queued.push(event) } as AuditSink;
    const asked = { ...readRequest(run.runId), audit, principalRole: 'investigator', traceId: 'trace-1', sourceReadable: () => Promise.reject(new Error('the policy is down')) } as unknown as ExtensionRequest;
    r.scope = { status: 'ok', scope: { ...SCOPE, mappingVersion: 'other' } };
    await refusalOf(routeOf(r).handler(asked) as Promise<unknown>);
    expect(queued).toEqual([]);
    r.scope = { status: 'not-available' };
    await refusalOf(routeOf(r).handler(asked) as Promise<unknown>);
    expect(queued).toEqual([expect.objectContaining({ action: 'agent.run.continuation.read', result: 'failed' })]);
    await run.agent.cancel(run.runId);
  });

  it('gives no description of a source that cannot be served now, and records nothing of it', async () => {
    const r = rig();
    const run = await startWaiting(r);
    r.scope = { status: 'unavailable' };
    const queued: AuditEvent[] = [];
    const audit = { record: async (event: AuditEvent) => void queued.push(event) } as AuditSink;
    const asked = { ...readRequest(run.runId), audit, principalRole: 'investigator', traceId: 'trace-1', sourceReadable: async () => false } as unknown as ExtensionRequest;
    expect(await refusalOf(routeOf(r).handler(asked) as Promise<unknown>)).toEqual({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable', message: '' });
    expect(queued).toEqual([]);
    expect(rowOf(r, run.runId).state).toBe('waiting');
    await run.agent.cancel(run.runId);
  });

  it('describes a masked run whose bindings are unchanged, resolved with the run\'s bound mask', async () => {
    const r = rig(FIRST_DATA, true);
    const run = await startWaiting(r);
    r.scope = { status: 'ok', scope: { ...SCOPE, mask: true } };
    expect(rowOf(r, run.runId).mask).toBe(true);
    expect(agentRunContinuationResponseSchema.parse(await describeOn(r, run.runId))).toMatchObject({ waitId: rowOf(r, run.runId).wait?.id, stepKey: 'run-patterns' });
    await run.agent.cancel(run.runId);
  });

  it.each([
    ['refuses both for a run made without the mask', false, false],
    ['answers both for a run made with it', true, true],
  ])('for a person the policy masks, the description and the decision of a waiting call: %s', async (_case, mask, answered) => {
    const r = rig(FIRST_DATA, mask);
    const run = await startWaiting(r);
    const floored = { ...readRequest(run.runId), policyMasks: async () => true, investigation: { id: INVESTIGATION, sourceId: SCOPE.sourceId }, investigationReadable: async () => undefined, sourceReadable: async () => true, policyVersion: () => Promise.resolve(SCOPE.policyVersion), mappingVersion: () => SCOPE.mappingVersion } as unknown as ExtensionRequest;
    const options = { store: r.store, resolveScope: resolveRecordScope };
    const decision = createAgentRunDecisionRoute({ ...options, decide: async () => ({ won: true }) as never, accessLost: async () => false, durable: r.deps.durable });
    const answers = [
      createAgentRunContinuationRoute(options).handler(floored) as Promise<unknown>,
      decision.handler({ ...floored, body: { waitId: rowOf(r, run.runId).wait?.id, decision: 'confirm' } } as ExtensionRequest) as Promise<unknown>,
    ];
    const outcomes = await Promise.all(answers.map((answer) => answer.then(() => 'answered', (error: unknown) => (error instanceof ExtensionRefusal ? error.code : 'failed'))));
    expect(outcomes).toEqual(answered ? ['answered', 'answered'] : ['CONTINUATION_UNAVAILABLE', 'CONTINUATION_UNAVAILABLE']);
    await run.agent.cancel(run.runId);
  });

  it('answers every way the run is not the caller\'s with the one identical NOT_FOUND', async () => {
    const r = rig();
    const run = await startWaiting(r);
    const unreleased: RunRow = { ...rowOf(r, run.runId), id: '0192f000-0000-7000-8000-00000000eeee', released: false };
    r.store.rows.set(unreleased.id, unreleased);
    const refusals = await Promise.all([
      refusalOf(describeOn(r, '0192f000-0000-7000-8000-00000000ffff')),
      refusalOf(describeOn(r, run.runId, { principalId: OTHER })),
      refusalOf(describeOn(r, run.runId, { investigationId: ELSEWHERE })),
      refusalOf(describeOn(r, run.runId, { investigationId: null })),
      refusalOf(describeOn(r, unreleased.id)),
    ]);
    for (const refusal of refusals) expect(refusal).toEqual({ code: 'NOT_FOUND', reason: undefined, message: '' });
    // a refusal of another source binding for someone else's run is still NOT_FOUND: the run is judged before its bindings
    r.scope = { status: 'not-available' };
    expect(await refusalOf(describeOn(r, run.runId, { principalId: OTHER }))).toEqual({ code: 'NOT_FOUND', reason: undefined, message: '' });
    await run.agent.cancel(run.runId);
  });

  it('answers CONTINUATION_UNAVAILABLE, never a description, for a run that is running or ended, a wait past its expiry not yet lapsed, a wait Cancel decided and a wait whose owner is gone', async () => {
    const running = rig();
    const agent = createAgentRuns(running.deps);
    let finish: (value: 'finished') => void = () => undefined;
    const gate = { promise: new Promise<'finished'>((resolve) => (finish = resolve)), resolve: (value: 'finished') => finish(value) };
    const started = await agent.start({ request: startRequest, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: async (run) => (await run.step('look', { callId: 'c1', name: 'get_elements', args: {} }), gate.promise) });
    if (!started.ok) throw new Error('start');
    await vi.waitFor(() => expect(running.gateCalls()).toBe(1));
    expect(await refusalOf(describeOn(running, started.runId))).toEqual({ code: 'CONTINUATION_UNAVAILABLE', reason: undefined, message: '' });
    gate.resolve('finished');
    await started.settled;
    expect(rowOf(running, started.runId).state).toBe('finished');
    expect(await refusalOf(describeOn(running, started.runId))).toEqual({ code: 'CONTINUATION_UNAVAILABLE', reason: undefined, message: '' });

    const lapsing = rig();
    const late = await startWaiting(lapsing);
    // the store's clock is past the window, and the owner's heartbeat has not yet run
    lapsing.store.advance(WAIT_EXPIRY_MS);
    expect(rowOf(lapsing, late.runId).state).toBe('waiting');
    expect(await refusalOf(describeOn(lapsing, late.runId))).toEqual({ code: 'CONTINUATION_UNAVAILABLE', reason: undefined, message: '' });
    await late.agent.cancel(late.runId);

    const cancelled = rig();
    const flagged = await startWaiting(cancelled);
    expect(await cancelled.store.requestCancel(flagged.runId)).toBe(true);
    expect(await refusalOf(describeOn(cancelled, flagged.runId))).toEqual({ code: 'CONTINUATION_UNAVAILABLE', reason: undefined, message: '' });
    await flagged.agent.cancel(flagged.runId);

    const orphaned = rig();
    const left = await startWaiting(orphaned);
    vi.clearAllTimers();
    orphaned.store.advance(LEASE_MS);
    expect(rowOf(orphaned, left.runId).state).toBe('waiting');
    expect(await refusalOf(describeOn(orphaned, left.runId))).toEqual({ code: 'CONTINUATION_UNAVAILABLE', reason: undefined, message: '' });
  });

  it('makes no gate call and no source read, writes no event and calls no access-lost entry when polled, and answers the same on a copy that does not own the run', async () => {
    const r = rig();
    const run = await startWaiting(r);
    const accessLost = vi.spyOn(run.agent, 'accessLost');
    const calls = r.gateCalls();
    const events = r.events.length;
    const answers = [];
    for (let poll = 0; poll < 5; poll += 1) answers.push(await describeOn(r, run.runId));
    r.scope = { status: 'ok', scope: { ...SCOPE, policyVersion: 'p2' } };
    await refusalOf(describeOn(r, run.runId));
    r.scope = { status: 'not-available' };
    await refusalOf(describeOn(r, run.runId));
    r.scope = { status: 'ok', scope: SCOPE };
    expect(r.gateCalls()).toBe(calls);
    expect(r.events).toHaveLength(events);
    expect(accessLost).not.toHaveBeenCalled();
    expect(new Set(answers.map((answer) => JSON.stringify(answer))).size).toBe(1);
    // another copy on the same store, which does not own the run, answers from the row as the owner's does
    const copy = createAgentRuns({ ...r.deps, ownerId: 'owner-2' });
    expect(copy.waiting(run.runId)).toBeUndefined();
    const other = createAgentRunContinuationRoute({ store: r.store, resolveScope: () => Promise.resolve({ status: 'ok', scope: SCOPE }) });
    expect(await other.handler(readRequest(run.runId))).toEqual(answers[0]);
    expect(rowOf(r, run.runId)).toMatchObject({ state: 'waiting', waitDecision: undefined });
    await run.agent.cancel(run.runId);
  });
});

describe('the waiting step of a run, described to its owner', () => {
  it('holds the wait ID, the step, the pattern and its label, the cost as a maximum, the reads left, the run\'s paused time and the time left to decide, and says when a decision is written', async () => {
    const r = rig();
    const run = await startWaiting(r);
    const row = rowOf(r, run.runId);
    const first = agentRunContinuationResponseSchema.parse(await describeOn(r, run.runId));
    expect(first).toEqual({
      runId: run.runId,
      waitId: row.wait?.id,
      stepKey: 'run-patterns',
      position: 1,
      label: LABELS[1],
      cost: { quality: 'maximum', reads: MAX_READS },
      readsLeft: DEFAULT_RUN_LIMITS.reads - 1,
      runTimeLeftMs: row.deadlineAtMs - (row.waitStartedAtMs ?? 0),
      decideTimeLeftMs: WAIT_EXPIRY_MS,
      decided: false,
    });
    expect(first.waitId).toBe(run.agent.waiting(run.runId)?.waitId);

    r.store.advance(3_000);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    const later = agentRunContinuationResponseSchema.parse(await describeOn(r, run.runId));
    expect(later).toMatchObject({ runTimeLeftMs: first.runTimeLeftMs, decideTimeLeftMs: WAIT_EXPIRY_MS - 3_000, decided: false });

    // the label only while the pack's list is the version the run was bound to
    expect(await describeOn(r, run.runId, { patterns: list('list-9') })).not.toHaveProperty('label');
    // and never one past the contract's length, which would break the answer
    const long = { version: SCOPE.patternListVersion, patterns: LABELS.map((label, at) => ({ id: `p${at}`, label: at === 1 ? 'x'.repeat(AGENT_PATTERN_LABEL_MAX + 1) : label })) } as unknown as PackPatternList;
    const longAnswer = await describeOn(r, run.runId, { patterns: long });
    expect(agentRunContinuationResponseSchema.safeParse(longAnswer).success).toBe(true);
    expect(longAnswer).not.toHaveProperty('label');

    // a decision written from another copy shows as decided until the owner applies it
    const copy = createAgentRuns({ ...r.deps, ownerId: 'owner-2' });
    expect(await copy.decide(run.runId, first.waitId, 'decline')).toEqual({ won: true });
    expect(await describeOn(r, run.runId)).toMatchObject({ waitId: first.waitId, decided: true });
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    await run.settled;
    expect(await refusalOf(describeOn(r, run.runId))).toEqual({ code: 'CONTINUATION_UNAVAILABLE', reason: undefined, message: '' });
  });

  it('holds none of the source\'s data, and is the same for two runs that differ only in their data', async () => {
    const answers = [];
    for (const data of [FIRST_DATA, SECOND_DATA]) {
      const r = rig(data);
      const run = await startWaiting(r, data);
      const answer = (await describeOn(r, run.runId)) as Record<string, unknown>;
      const text = JSON.stringify(answer);
      for (const each of [FIRST_DATA, SECOND_DATA]) for (const value of Object.values(each)) expect(text).not.toContain(value);
      answers.push(JSON.stringify({ ...answer, runId: 'run', waitId: 'wait' }));
      await run.agent.cancel(run.runId);
    }
    expect(answers[0]).toBe(answers[1]);
  });
});
