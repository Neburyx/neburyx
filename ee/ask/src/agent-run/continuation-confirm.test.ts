import { ExtensionRefusal, agentRunAuditDetailSchema, type AuditEvent, type AuditSink, type ExtensionRequest } from '@neburyx/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { HEAVY_READS, heavyRig, INVESTIGATION, PATTERN_READS, PERSON, preset, SELECTED_ID, SOURCE, type Script } from '../agent/heavy-test-rig.js';
import { packPatternToolName } from '../agent/plan.js';
import { createAgentRunDecisionRoute, RUN_DECISION_ACTION, RUN_DECISION_REFUSED_ACTION } from './continuation.js';
import { createAgentRuns, type RunPlan } from './lifecycle.js';
import { HEARTBEAT_MS } from './model.js';
import { createAgentRunStatusRoute } from './status.js';

const SCOPE = { sourceId: SOURCE, mask: false, policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: 'list.1' };

interface Audit {
  readonly events: AuditEvent[];
  /** Actions whose write is refused, as a store that cannot take them would. */
  readonly failing: Set<string>;
  readonly sink: () => AuditSink;
}

function audit(timeline?: () => string[]): Audit {
  const events: AuditEvent[] = [];
  const failing = new Set<string>();
  return {
    events,
    failing,
    sink: () =>
      ({
        record: async (event: AuditEvent) => {
          if (failing.has(event.action)) throw new Error('the audit store refused the write');
          events.push(event);
          timeline?.().push(`event:${event.action}`);
        },
      }) as unknown as AuditSink,
  };
}

async function rigWith(script: Script = {}) {
  let gate: string[] = [];
  const log = audit(() => gate);
  const r = await heavyRig({ ...script, durable: log.sink });
  gate = r.gate;
  const decide = vi.fn(r.agent.decide);
  const accessLost = vi.fn(r.agent.accessLost);
  const route = createAgentRunDecisionRoute({ store: r.store, resolveScope: () => Promise.resolve({ status: 'ok', scope: SCOPE }), decide, accessLost, durable: log.sink });
  return { ...r, log, decide, accessLost, route };
}

const request = (runId: string, body: unknown): ExtensionRequest => ({ principalId: PERSON, principalRole: 'investigator', params: { id: INVESTIGATION, runId }, investigation: { id: INVESTIGATION }, body }) as unknown as ExtensionRequest;

/** The host's order: the body is parsed by the route's strict schema before the handler runs. */
async function post(route: ReturnType<typeof createAgentRunDecisionRoute>, runId: string, body: unknown): Promise<unknown> {
  return route.handler(request(runId, route.requestSchema?.parse(body)));
}

async function refusalOf(promise: Promise<unknown>): Promise<{ code: string; reason: unknown }> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExtensionRefusal) return { code: error.code, reason: error.reason };
    throw error;
  }
  throw new Error('the route did not refuse');
}

const actions = (log: Audit) => log.events.map((event) => event.action);
const runDetail = (event: AuditEvent | undefined) => agentRunAuditDetailSchema.parse((event?.detail as { run: unknown } | undefined)?.run);

afterEach(() => {
  vi.useRealTimers();
});

describe('a confirm of a waiting step (failure cases first)', () => {
  it('refuses any other field or decision by its strict schema before any write, and never calls the decision entry', async () => {
    const r = await rigWith({ limits: { reads: HEAVY_READS } });
    await r.waiting();
    const waitId = r.row().wait?.id;
    for (const body of [{ waitId, decision: 'skip' }, { waitId, decision: 'confirm', limit: 5 }, { waitId, decision: 'confirm', tool: 'pack_pattern_0' }, { waitId, decision: 'confirm', value: SELECTED_ID }, { decision: 'confirm' }, { waitId: 'w-1', decision: 'confirm' }, {}]) {
      expect(r.route.requestSchema?.safeParse(body).success, JSON.stringify(body)).toBe(false);
      await expect(post(r.route, r.runId, body)).rejects.toThrow();
    }
    expect(r.decide).not.toHaveBeenCalled();
    expect(actions(r.log).filter((action) => action === RUN_DECISION_ACTION || action === RUN_DECISION_REFUSED_ACTION)).toEqual([]);
    expect(r.row()).toMatchObject({ state: 'waiting', waitDecision: undefined });
    expect(r.patternCalls()).toEqual([]);
    await r.agent.cancel(r.runId);
  });

  it('lets exactly one of two confirms at once win: the step runs once, the other is CONTINUATION_UNAVAILABLE and recorded, and one decision event exists', async () => {
    const r = await rigWith({ limits: { reads: HEAVY_READS } });
    await r.waiting();
    const waitId = r.row().wait?.id;
    const answers = await Promise.allSettled([post(r.route, r.runId, { waitId, decision: 'confirm' }), post(r.route, r.runId, { waitId, decision: 'confirm' })]);
    expect(answers.filter((answer) => answer.status === 'fulfilled').map((answer) => answer.value)).toEqual([{ accepted: true }]);
    const lost = answers.find((answer) => answer.status === 'rejected');
    expect(lost?.status === 'rejected' && lost.reason instanceof ExtensionRefusal ? lost.reason.code : undefined).toBe('CONTINUATION_UNAVAILABLE');
    await r.settled;
    expect(actions(r.log).filter((action) => action === RUN_DECISION_ACTION)).toHaveLength(1);
    const refused = r.log.events.filter((event) => event.action === RUN_DECISION_REFUSED_ACTION);
    expect(refused.map(runDetail)).toEqual([{ phase: 'decision-refused', runId: r.runId, cause: 'unavailable' }]);
    expect(r.patternCalls()).toEqual([packPatternToolName(0)]);
  });

  it('answers AUDIT_UNAVAILABLE when the decision event cannot be written: nothing decided, no read, the run still waits and lapses at its window', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval', 'setTimeout', 'clearTimeout'] });
    const r = await rigWith({ limits: { reads: HEAVY_READS }, waitExpiryMs: 5_000 });
    await r.waiting();
    r.log.failing.add(RUN_DECISION_ACTION);
    const waitId = r.row().wait?.id;
    expect(await refusalOf(post(r.route, r.runId, { waitId, decision: 'confirm' }))).toEqual({ code: 'AUDIT_UNAVAILABLE', reason: undefined });
    expect(r.row()).toMatchObject({ state: 'waiting', waitDecision: undefined, wait: { id: waitId } });
    expect(r.patternCalls()).toEqual([]);
    expect(actions(r.log)).not.toContain(RUN_DECISION_ACTION);
    r.store.advance(5_000);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    await r.settled;
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'confirmation-expired' });
    expect(r.patternCalls()).toEqual([]);
  });

  it('refuses a confirm naming another wait than the one waiting, and one after a decision was written, recorded and with nothing written to the run', async () => {
    // two heavy patterns under one step key: the first wait declined, the second confirmed with the first wait's ID
    const r = await rigWith({ patterns: [preset('p0'), preset('p1')], boundOf: () => ({ reads: 12, keysPerPage: 1 }) });
    await r.waiting();
    const first = r.row().wait?.id;
    expect(await post(r.route, r.runId, { waitId: first, decision: 'decline' })).toEqual({ accepted: true });
    await vi.waitFor(() => expect(r.row().wait?.position).toBe(1));
    const second = r.row().wait?.id;
    expect(await refusalOf(post(r.route, r.runId, { waitId: first, decision: 'confirm' }))).toEqual({ code: 'CONTINUATION_UNAVAILABLE', reason: undefined });
    expect(r.row()).toMatchObject({ state: 'waiting', waitDecision: undefined, wait: { id: second } });
    // a decision already written by another copy, not yet applied by the owner
    expect(await createAgentRuns({ ...r.deps, ownerId: 'owner-2' }).decide(r.runId, second ?? 'none', 'decline')).toEqual({ won: true });
    expect(await refusalOf(post(r.route, r.runId, { waitId: second, decision: 'confirm' }))).toEqual({ code: 'CONTINUATION_UNAVAILABLE', reason: undefined });
    expect(r.row().waitDecision).toBe('decline');
    expect(r.log.events.filter((event) => event.action === RUN_DECISION_REFUSED_ACTION).map(runDetail)).toEqual([
      { phase: 'decision-refused', runId: r.runId, cause: 'unavailable' },
      { phase: 'decision-refused', runId: r.runId, cause: 'unavailable' },
    ]);
    expect(r.accessLost).not.toHaveBeenCalled();
    expect(r.patternCalls()).toEqual([]);
    await r.agent.cancel(r.runId);
  });
});

describe('a confirm of a waiting step', () => {
  it('wins with its event in the same transaction, answers 202 accepted, and the run goes on to the step\'s outcome', async () => {
    const r = await rigWith({ limits: { reads: HEAVY_READS } });
    await r.waiting();
    const waitId = r.row().wait?.id;
    expect(r.route.successStatus).toBe(202);
    expect(await post(r.route, r.runId, { waitId, decision: 'confirm' })).toEqual({ accepted: true });
    const decided = r.log.events.filter((event) => event.action === RUN_DECISION_ACTION);
    expect(decided).toHaveLength(1);
    expect(decided[0]).toMatchObject({ actorId: PERSON, result: 'success', sourceId: SOURCE, investigationId: INVESTIGATION, traceId: `run-${r.runId}` });
    expect(runDetail(decided[0])).toEqual({ phase: 'decision', runId: r.runId, waitId, stepKey: 'run-patterns', decision: 'confirm' });
    const status = createAgentRunStatusRoute({ store: r.store, currentBinding: () => ({ policyVersion: 'p1', mappingVersion: 'm1', mask: false }) });
    expect(await status.handler(request(r.runId, undefined))).toMatchObject({ state: 'running' });
    await r.settled;
    expect(r.stepOf('run-patterns')).toMatchObject({ state: 'done', outcomes: [{ code: 'pattern-called', position: 0 }] });
    expect(await status.handler(request(r.runId, undefined))).toMatchObject({ steps: expect.arrayContaining([expect.objectContaining({ key: 'run-patterns', state: 'done' })]) });
  });

  it('runs the confirmed call of the fixed plan once, on the run\'s own remaining reads, after the decision event, through the run\'s scope, and makes no earlier read again', async () => {
    const r = await rigWith({ limits: { reads: HEAVY_READS } });
    await r.waiting();
    const before = { gate: r.gate.filter((name) => !name.startsWith('event:')), reads: r.row().usage.reads, limits: r.row().limits };
    expect(before.gate).toEqual(['get_elements']);
    expect(await post(r.route, r.runId, { waitId: r.row().wait?.id, decision: 'confirm' })).toEqual({ accepted: true });
    await r.settled;
    const after = r.gate.filter((name) => !name.startsWith('event:'));
    expect(after.filter((name) => name === 'get_elements')).toHaveLength(1);
    expect(r.patternCalls()).toEqual([packPatternToolName(0)]);
    expect(r.gate.indexOf(`event:${RUN_DECISION_ACTION}`)).toBeLessThan(r.gate.indexOf(packPatternToolName(0)));
    expect(r.gate.indexOf(`event:${RUN_DECISION_ACTION}`)).toBeGreaterThan(r.gate.indexOf('get_elements'));
    expect(r.row().limits).toEqual(before.limits);
    expect(r.row().usage.reads).toBeGreaterThanOrEqual(before.reads + PATTERN_READS);
    expect(r.row().usage.reads).toBeLessThanOrEqual(HEAVY_READS);
    expect(r.scopes.every((scope) => scope.investigationId === INVESTIGATION && scope.sourceId === SOURCE && scope.mask === false && scope.patternListVersion === 'list.1')).toBe(true);
    expect(r.scopes.length).toBeGreaterThan(0);
  });

  it('with a scripted tool that declares a wait: runs the held continuation once without repeating its probe, and leaves a call that no longer fits not run with over-allowance and no read', async () => {
    const probed = await rigWith({ probeWaits: () => true });
    await probed.waiting();
    expect(probed.patternCalls()).toEqual([packPatternToolName(0)]);
    expect(await post(probed.route, probed.runId, { waitId: probed.row().wait?.id, decision: 'confirm' })).toEqual({ accepted: true });
    await probed.settled;
    expect(probed.resumes.map((each) => each.decision)).toEqual(['confirm']);
    // the probe's own call and its continuation: the probe is not run again
    expect(probed.patternCalls()).toEqual([packPatternToolName(0), packPatternToolName(0)]);

    const pending = { call: { callId: 'pattern-0-0', name: packPatternToolName(0), args: { entity: { entityType: 'Alpha', stableId: SELECTED_ID } } }, tag: { position: 0 }, fits: () => false, description: { reads: packPatternToolName(0), maxReads: PATTERN_READS } };
    const plan: RunPlan = async (run) => {
      await run.wait('run-patterns', pending);
      return 'finished';
    };
    const unfit = await rigWith({ plan });
    await unfit.waiting();
    expect(await post(unfit.route, unfit.runId, { waitId: unfit.row().wait?.id, decision: 'confirm' })).toEqual({ accepted: true });
    await unfit.settled;
    expect(unfit.stepOf('run-patterns')).toMatchObject({ state: 'not run', reason: 'over-allowance' });
    expect(unfit.patternCalls()).toEqual([]);
  });
});
