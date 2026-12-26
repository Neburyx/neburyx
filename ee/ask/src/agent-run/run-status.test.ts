import { AGENT_PATTERN_LABEL_MAX, ExtensionRefusal, agentRunStatusResponseSchema, type AuditEvent, type AuditSink, type ExtensionRequest } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentRuns, type AgentRunDeps, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, HEARTBEAT_MS, type PlanDescriptor, type RunRow } from './model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { createAgentRunStatusRoute, statusOf, type CurrentBinding } from './status.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const ELSEWHERE = '0192f000-0000-7000-8000-0000000000a2';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'rank', producesLeads: true }] };
const MATCHING: CurrentBinding = { policyVersion: 'p1', mappingVersion: 'm1', mask: false };
const startRequest: StartRequest = { principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never };

interface Access {
  readonly principalId?: string;
  readonly investigationId?: string;
  /** Whether the person holds the grant of the source; they do when absent. */
  readonly granted?: boolean;
  readonly typeHidden?: boolean;
  readonly sourceChanged?: boolean;
  readonly queueFails?: boolean;
}

function accessRequest(runId: string, over: Access = {}) {
  const queued: AuditEvent[] = [];
  const unstored: AuditEvent[] = [];
  const checked: unknown[] = [];
  const investigationId = over.investigationId ?? INVESTIGATION;
  const request = {
    principalId: over.principalId ?? PERSON,
    principalRole: 'investigator',
    traceId: 'trace-1',
    policyMasks: async () => false,
    params: { id: investigationId, runId },
    investigation: { id: investigationId, sourceId: 'src-1' },
    sourceGranted: async () => over.granted !== false,
    hiddenTypes: () => (over.typeHidden === true ? { entityTypes: ['Hidden'], relationshipTypes: [], names: [], shown: { entityTypes: [], relationshipTypes: [], derivedRules: [] } } : undefined),
    checkStored: async (scope: unknown, copies: readonly unknown[]) => {
      checked.push([scope, copies]);
      return { restricted: false, sourceChanged: over.sourceChanged === true, copies: [] };
    },
    audit: {
      record: async (event: AuditEvent) => (over.queueFails === true ? Promise.reject(new Error('down')) : void queued.push(event)),
      failed: (event: AuditEvent) => void unstored.push(event),
    },
  } as unknown as ExtensionRequest;
  return { request, queued, unstored, checked };
}

const readRequest = (runId: string, over: Access = {}): ExtensionRequest => accessRequest(runId, over).request;

function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

function rig(): { deps: AgentRunDeps; store: MemoryAgentRunStore } {
  const store = createMemoryAgentRunStore();
  let steps = 0;
  const sink = { record: async (_event: AuditEvent) => undefined } as unknown as AuditSink;
  const deps: AgentRunDeps = {
    store,
    runEvents: rowEvidence(store),
    durable: () => sink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
    createDispatch: () => ({
      run: async () => {
        steps += 1;
        return { text: 'ok', stepId: `step-${steps}`, outcome: 'ok' as const, entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: { reads: 1, pages: 1, rows: 3, timeMs: 1 }, references: [`ref-${steps}`] } };
      },
      counts: () => ({ steps, rows: steps * 3, reads: steps, reached: undefined }), takeFailedStep: () => undefined,
    }),
    limits: DEFAULT_RUN_LIMITS,
    ownerId: 'owner-1',
  };
  return { deps, store };
}

const routeOf = (store: MemoryAgentRunStore, binding: CurrentBinding | undefined) => createAgentRunStatusRoute({ store, currentBinding: () => binding });

/** Moves the store's clock and the heartbeat together, as time passes for a live run. */
async function pass(store: MemoryAgentRunStore, ms: number): Promise<void> {
  for (let spent = 0; spent < ms; spent += HEARTBEAT_MS) {
    store.advance(Math.min(HEARTBEAT_MS, ms - spent));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  }
}
const rowOf = (store: MemoryAgentRunStore, id: string): RunRow => {
  const found = store.rows.get(id);
  if (found === undefined) throw new Error('no such run');
  return found;
};
const waitIdOf = (store: MemoryAgentRunStore, id: string): string => store.rows.get(id)?.wait?.id ?? 'none';
const call = { callId: 'c1', name: 'invented_tool', args: {} };

/** Starts a run whose plan takes one step and then waits for the test to let it end. */
async function startHeld(r: ReturnType<typeof rig>): Promise<{ runId: string; end: () => Promise<void>; agent: ReturnType<typeof createAgentRuns> }> {
  const agent = createAgentRuns(r.deps);
  const gate = deferred<'finished'>();
  const taken = deferred<void>();
  const started = await agent.start({
    request: startRequest,
    investigationId: INVESTIGATION,
    descriptor: DESCRIPTOR,
    plan: async (run) => {
      await run.step('look', call);
      taken.resolve();
      return gate.promise;
    },
  });
  if (!started.ok) throw new Error('start');
  await taken.promise;
  return {
    runId: started.runId,
    agent,
    end: async () => {
      gate.resolve('finished');
      await started.settled;
    },
  };
}

async function refusalOf(promise: Promise<unknown>): Promise<ExtensionRefusal> {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExtensionRefusal) return error;
    throw error;
  }
  throw new Error('the route did not refuse');
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('the status of a run, for the person who started it and no other', () => {
  it('refuses every way a run is not theirs to see with one identical NOT_FOUND', async () => {
    const r = rig();
    const held = await startHeld(r);
    const route = routeOf(r.store, MATCHING);
    const unreleased: RunRow = { ...rowOf(r.store, held.runId), id: 'unreleased', released: false };
    r.store.rows.set('unreleased', unreleased);
    const expired: RunRow = { ...rowOf(r.store, held.runId), id: 'expired', state: 'finished', endedAtMs: 1, expiresAtMs: rowOf(r.store, held.runId).startedAtMs - 1 };
    r.store.rows.set('expired', expired);
    const refusals = await Promise.all([
      refusalOf(route.handler(readRequest('0192f000-0000-7000-8000-00000000ffff'))),
      refusalOf(route.handler(readRequest(held.runId, { principalId: OTHER }))),
      refusalOf(route.handler(readRequest(held.runId, { investigationId: ELSEWHERE }))),
      refusalOf(route.handler(readRequest('unreleased'))),
      refusalOf(route.handler(readRequest('expired'))),
    ]);
    for (const refusal of refusals) expect({ code: refusal.code, reason: refusal.reason, message: refusal.message }).toEqual({ code: 'NOT_FOUND', reason: undefined, message: '' });
    await held.end();
  });

  it('refuses a run that has no investigation on the request', async () => {
    const r = rig();
    const held = await startHeld(r);
    const request = { ...readRequest(held.runId), investigation: undefined } as unknown as ExtensionRequest;
    expect((await refusalOf(routeOf(r.store, MATCHING).handler(request))).code).toBe('NOT_FOUND');
    await held.end();
  });

  it('withholds the counts of a step, with no sign, when the policy, the mapping or the mask no longer matches', async () => {
    const r = rig();
    const held = await startHeld(r);
    const matching = (await routeOf(r.store, MATCHING).handler(readRequest(held.runId))) as ReturnType<typeof statusOf>;
    expect(matching.steps[0]?.count).toEqual({ value: 3, quality: 'exact' });
    const changed: (CurrentBinding | undefined)[] = [{ ...MATCHING, policyVersion: 'p2' }, { ...MATCHING, mappingVersion: 'm2' }, { ...MATCHING, mask: true }, undefined];
    for (const binding of changed) {
      const answer = (await routeOf(r.store, binding).handler(readRequest(held.runId))) as ReturnType<typeof statusOf>;
      expect(answer.steps[0]).not.toHaveProperty('count');
      expect(JSON.stringify(answer)).not.toMatch(/mismatch|withheld|version/);
      expect(answer.steps.map((step) => [step.key, step.state])).toEqual(matching.steps.map((step) => [step.key, step.state]));
      // the mapping and the mask are not the person's access: what the run used is still theirs to see
      if (binding?.policyVersion === 'p1') expect({ ...answer, steps: [] }).toEqual({ ...matching, steps: [] });
    }
    await held.end();
  });

  it('answers NOT_FOUND, with no figure of the run, where there is no binding because its source can no longer be read', async () => {
    const r = rig();
    const held = await startHeld(r);
    const request = { ...readRequest(held.runId), sourceReadable: () => Promise.resolve(false) } as ExtensionRequest;
    expect((await refusalOf(routeOf(r.store, undefined).handler(request))).code).toBe('NOT_FOUND');
    await held.end();
  });

  it('reads the store without writing it, and a store that fails to read answers nothing as found', async () => {
    const r = rig();
    const held = await startHeld(r);
    const route = createAgentRunStatusRoute({ store: r.store, currentBinding: () => MATCHING });
    const before = [...r.store.rows.values()].map((row) => row.usage.steps);
    await route.handler(readRequest(held.runId));
    expect([...r.store.rows.values()].map((row) => row.usage.steps)).toEqual(before);
    r.store.failing.add('get');
    await expect(route.handler(readRequest(held.runId))).rejects.toBeDefined();
    r.store.failing.clear();
    await held.end();
  });
});

describe('the status of a run when the access it was made under no longer holds', () => {
  /** A run that used of each limit, reached one, and has a call that did not run: every figure a status can send. */
  async function endedRun(over: Partial<RunRow> = {}) {
    const r = rig();
    const started = await createAgentRuns(r.deps).start({ request: startRequest, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: async () => 'finished' });
    if (!started.ok) throw new Error('start');
    await started.settled;
    const row = rowOf(r.store, started.runId);
    r.store.rows.set(row.id, {
      ...row,
      state: 'limit-reached',
      cause: 'reads',
      usage: { ...row.usage, reads: 7, steps: 3, rows: 91, refusedSteps: 2, completedCalls: 3 },
      summary: [
        { key: 'look', producesLeads: false, state: 'done', count: { quality: 'exact', value: 91 } },
        { key: 'rank', producesLeads: true, state: 'not run', reason: 'over-allowance', outcomes: [{ code: 'over-allowance', position: 0 }] },
      ],
      ...over,
    });
    return { store: r.store, runId: row.id, limits: row.limits };
  }

  const statesOnly = (runId: string, limits: RunRow['limits']) => ({
    runId,
    state: 'limit-reached',
    cause: 'reads',
    partial: true,
    usage: { reads: { limit: limits.reads }, timeMs: { limit: limits.timeMs }, steps: { limit: limits.steps }, rows: { limit: limits.rows } },
    steps: [
      { key: 'look', producesLeads: false, state: 'done' },
      { key: 'rank', producesLeads: true, state: 'not run', reason: 'over-allowance', notRun: [{ position: 0, reason: 'over-allowance' }] },
    ],
  });

  const answered = async (route: ReturnType<typeof routeOf>, request: ExtensionRequest) => {
    const answer = await route.handler(request);
    expect(agentRunStatusResponseSchema.safeParse(answer).success).toBe(true);
    return answer;
  };

  it.each([false, true])('is the one NOT_FOUND with one denied event once the grant of the source is gone, the event writer failing: %s', async (queueFails) => {
    const run = await endedRun();
    const route = routeOf(run.store, MATCHING);
    for (const runId of [run.runId, '0192f000-0000-7000-8000-00000000ffff']) {
      const asked = accessRequest(runId, { granted: false, queueFails });
      const refusal = await refusalOf(route.handler(asked.request));
      expect({ code: refusal.code, reason: refusal.reason, message: refusal.message }).toEqual({ code: 'NOT_FOUND', reason: undefined, message: '' });
      const event = { actorId: PERSON, actorRole: 'investigator', action: 'agent.run.status.read', result: 'denied', sourceId: 'src-1', investigationId: INVESTIGATION, resourceType: 'agent-run', resourceRef: runId, traceId: 'trace-1' };
      expect(asked.queued).toEqual(queueFails ? [] : [event]);
      expect(asked.unstored).toEqual(queueFails ? [event] : []);
      expect(asked.checked).toEqual([]);
    }
  });

  it('answers no figure for a run made under another version of the access, one made with no sign-in among them', async () => {
    for (const version of ['p0', 'none']) {
      const run = await endedRun({ policyVersion: version });
      expect(await answered(routeOf(run.store, MATCHING), readRequest(run.runId))).toEqual(statesOnly(run.runId, run.limits));
    }
  });

  it('answers no figure for a person a type is hidden from, under the same version of the access', async () => {
    const run = await endedRun({ hiddenTypes: { entityTypes: ['Hidden'], relationshipTypes: [] } });
    const states = statesOnly(run.runId, run.limits);
    expect(states.partial).toBe(true);
    expect(await answered(routeOf(run.store, MATCHING), readRequest(run.runId, { typeHidden: true }))).toEqual({ ...states, steps: states.steps.filter((entry) => entry.key !== 'run-patterns') });
  });

  it('answers no figure once the source was removed or re-pointed, and reads nothing to tell', async () => {
    const run = await endedRun();
    const asked = accessRequest(run.runId, { sourceChanged: true });
    expect(await answered(routeOf(run.store, MATCHING), asked.request)).toEqual(statesOnly(run.runId, run.limits));
    expect(asked.checked).toEqual([[{ investigationId: INVESTIGATION, sourceId: 'src-1', madeUnder: 'p1' }, []]]);
  });

  it('answers no elapsed time for a run still going under other access, and its state', async () => {
    const r = rig();
    const held = await startHeld(r);
    const answer = (await answered(routeOf(r.store, { ...MATCHING, policyVersion: 'p2' }), readRequest(held.runId))) as ReturnType<typeof statusOf>;
    expect(answer.state).toBe('running');
    expect(answer).not.toHaveProperty('elapsedMs');
    expect(JSON.stringify(answer.usage)).not.toMatch(/used|refused|modelCalls/);
    await held.end();
  });

  it('answers every figure as before when nothing changed and nothing is hidden, with no sign-in too', async () => {
    const run = await endedRun();
    const figures = { notRead: 'lowerBound', usage: { reads: { used: 7 }, steps: { used: 3 }, rows: { used: 91 }, refusedSteps: 2, modelCalls: 0 } };
    expect(await answered(routeOf(run.store, MATCHING), readRequest(run.runId))).toMatchObject({ ...figures, steps: [{ count: { quality: 'exact', value: 91 } }, {}] });
    const community = await endedRun({ policyVersion: 'none' });
    expect(await answered(routeOf(community.store, { ...MATCHING, policyVersion: 'none' }), readRequest(community.runId))).toMatchObject(figures);
  });
});

describe('what the status says of a run', () => {
  it('answers a run in progress with its state, steps, usage against the limits, and the schema of the contract', async () => {
    const r = rig();
    const held = await startHeld(r);
    await pass(r.store, 5_000);
    const answer = await routeOf(r.store, MATCHING).handler(readRequest(held.runId));
    expect(agentRunStatusResponseSchema.parse(answer)).toEqual(answer);
    expect(answer).toMatchObject({ runId: held.runId, state: 'running', partial: false, elapsedMs: 5_000, usage: { steps: { used: 1, limit: DEFAULT_RUN_LIMITS.steps }, reads: { used: 1, limit: DEFAULT_RUN_LIMITS.reads }, rows: { used: 3 }, refusedSteps: 0, modelCalls: 0 } });
    expect((answer as ReturnType<typeof statusOf>).steps.map((step) => [step.key, step.state])).toEqual([['look', 'done'], ['rank', 'not run']]);
    expect(answer).not.toHaveProperty('notRead');
    await held.end();
  });

  it('stops the clock while a step waits and resumes it, with the deadline moved by the time waited, when the investigator decides', async () => {
    const r = rig();
    const held = await startHeld(r);
    await pass(r.store, 5_000);
    expect(await held.agent.wait(held.runId, 'look')).toBe(true);
    const route = routeOf(r.store, MATCHING);
    const at = (await route.handler(readRequest(held.runId))) as ReturnType<typeof statusOf>;
    expect(at.state).toBe('waiting');
    expect(at.steps[0]?.state).toBe('waiting');
    await pass(r.store, 30_000);
    const later = (await route.handler(readRequest(held.runId))) as ReturnType<typeof statusOf>;
    expect(later.elapsedMs).toBe(at.elapsedMs);
    const deadlineBefore = rowOf(r.store, held.runId).deadlineAtMs;
    expect((await held.agent.decide(held.runId, waitIdOf(r.store, held.runId), 'confirm')).won).toBe(true);
    expect(rowOf(r.store, held.runId).deadlineAtMs).toBe(deadlineBefore + 30_000);
    await pass(r.store, 5_000);
    const resumed = (await route.handler(readRequest(held.runId))) as ReturnType<typeof statusOf>;
    expect(resumed.state).toBe('running');
    expect(resumed.elapsedMs).toBe((at.elapsedMs ?? Number.NaN) + 5_000);
    await held.end();
  });

  it('refuses a wait or a decision for a run this process does not own, and for a step that has not started', async () => {
    const r = rig();
    const held = await startHeld(r);
    expect(await held.agent.wait(held.runId, 'rank')).toBe(false);
    expect(await createAgentRuns(r.deps).wait(held.runId, 'look')).toBe(false);
    expect((await createAgentRuns(r.deps).decide(held.runId, waitIdOf(r.store, held.runId), 'confirm')).won).toBe(false);
    expect((await held.agent.decide(held.runId, waitIdOf(r.store, held.runId), 'confirm')).won).toBe(false);
    await held.end();
  });

  it('says a limit-reached run with a completed step is partial, and that what it did not read is a lower bound', () => {
    const row = (state: RunRow['state'], summary: RunRow['summary']): RunRow => ({ id: 'x', state, summary, userId: PERSON, investigationId: INVESTIGATION, startedAtMs: 0, waitedMs: 0, endedAtMs: 10, limits: DEFAULT_RUN_LIMITS, usage: { steps: 1, reads: 1, rows: 3, refusedSteps: 0, modelCalls: 0, completedCalls: summary.some((entry) => entry.state === 'done' || entry.state === 'partial') ? 1 : 0 } }) as unknown as RunRow;
    const done = [{ key: 'look', producesLeads: false, state: 'done' as const, count: { value: 3, quality: 'exact' as const } }];
    const none = [{ key: 'look', producesLeads: false, state: 'stopped' as const }];
    expect(statusOf(row('limit-reached', done), 100, true)).toMatchObject({ partial: true, notRead: 'lowerBound' });
    expect(statusOf(row('limit-reached', none), 100, true)).toMatchObject({ partial: false, notRead: 'lowerBound' });
    const mixed = { ...row('limit-reached', none), usage: { ...row('limit-reached', none).usage, completedCalls: 1 } };
    expect(statusOf(mixed, 100, true)).toMatchObject({ partial: true });
    expect(statusOf(row('cancelled', done), 100, true)).toMatchObject({ partial: false, notRead: 'unknown' });
    expect(statusOf(row('failed', none), 100, true)).toMatchObject({ partial: false, notRead: 'unknown' });
    expect(statusOf(row('finished', done), 100, true)).not.toHaveProperty('notRead');
  });

  it('lists the calls of a step that did not run by position and reason beside the step\'s combined state, and none for a step with no such call', () => {
    const row = (summary: RunRow['summary']): RunRow => ({ id: 'x', state: 'finished', summary, userId: PERSON, investigationId: INVESTIGATION, startedAtMs: 0, waitedMs: 0, endedAtMs: 10, limits: DEFAULT_RUN_LIMITS, usage: { steps: 2, reads: 2, rows: 3, refusedSteps: 0, modelCalls: 0, completedCalls: 1 } }) as unknown as RunRow;
    const beside = { key: 'run-patterns', producesLeads: false, state: 'done' as const, count: { value: 2, quality: 'exact' as const }, outcomes: [{ code: 'declined' as const, position: 0 }, { code: 'pattern-called' as const, position: 1, stepId: 's-1' }, { code: 'confirmation-expired' as const, position: 2 }, { code: 'over-allowance' as const }] };
    const alone = { key: 'other', producesLeads: false, state: 'not run' as const, reason: 'declined' as const, outcomes: [{ code: 'declined' as const, position: 4 }] };
    const plain = { key: 'look', producesLeads: false, state: 'done' as const, outcomes: [{ code: 'pattern-called' as const, position: 0, stepId: 's-0' }] };
    const status = statusOf(row([plain, beside, alone]), 100, true);
    expect(agentRunStatusResponseSchema.safeParse({ ...status, runId: '0192f000-0000-7000-8000-0000000000c1' }).success).toBe(true);
    expect(status.steps).toEqual([
      { key: 'look', producesLeads: false, state: 'done' },
      { key: 'run-patterns', producesLeads: false, state: 'done', count: { value: 2, quality: 'exact' }, notRun: [{ position: 0, reason: 'declined' }, { position: 2, reason: 'confirmation-expired' }] },
      { key: 'other', producesLeads: false, state: 'not run', reason: 'declined', notRun: [{ position: 4, reason: 'declined' }] },
    ]);
    expect(JSON.stringify(status)).not.toMatch(/s-0|s-1|pattern-called|outcomes/);
  });

  it('says a finished run is partial when a step of it failed, was refused, stopped or ended partial, and names that step in its list', () => {
    const row = (summary: RunRow['summary']): RunRow => ({ id: 'x', state: 'finished', summary, userId: PERSON, investigationId: INVESTIGATION, startedAtMs: 0, waitedMs: 0, endedAtMs: 10, limits: DEFAULT_RUN_LIMITS, usage: { steps: 2, reads: 2, rows: 3, refusedSteps: 0, modelCalls: 0, completedCalls: 1 } }) as unknown as RunRow;
    const read = { key: 'look', producesLeads: false, state: 'done' as const };
    for (const state of ['failed', 'refused', 'stopped', 'partial'] as const) {
      const status = statusOf(row([read, { key: 'rank', producesLeads: true, state }]), 100, true);
      expect(status.partial, state).toBe(true);
      expect(status.steps.find((step) => step.key === 'rank')?.state).toBe(state);
    }
    expect(statusOf(row([read, { key: 'rank', producesLeads: true, state: 'not run' }]), 100, true).partial).toBe(false);
    expect(statusOf(row([read, { key: 'rank', producesLeads: true, state: 'done' }]), 100, true).partial).toBe(false);
  });
});

describe('the status of a run for a person the policy masks', () => {
  it('is NOT_FOUND for a run made without the mask, and answered for one made with it', async () => {
    const r = rig();
    const started = await createAgentRuns(r.deps).start({ request: startRequest, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: async () => 'finished' });
    if (!started.ok) throw new Error('start');
    await started.settled;
    const floored = { ...readRequest(started.runId), policyMasks: async () => true } as ExtensionRequest;
    await expect(routeOf(r.store, MATCHING).handler(floored)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    r.store.rows.set(started.runId, { ...rowOf(r.store, started.runId), mask: true });
    await expect(routeOf(r.store, { ...MATCHING, mask: true }).handler(floored)).resolves.toMatchObject({ state: 'finished' });
  });
});

describe('the labels of the calls that did not run', () => {
  it('gives each call its pattern\'s label from the pack while the list is at the run\'s version, none for a label past the contract\'s length, and none once the version moved or with no pack list', async () => {
    const r = rig();
    const started = await createAgentRuns(r.deps).start({ request: startRequest, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: async () => 'finished' });
    if (!started.ok) throw new Error('start');
    await started.settled;
    const outcomes = [{ code: 'declined' as const, position: 0 }, { code: 'declined' as const, position: 1 }, { code: 'confirmation-expired' as const, position: 2 }];
    r.store.rows.set(started.runId, { ...rowOf(r.store, started.runId), patternListVersion: 'list.1', summary: [{ key: 'run-patterns', producesLeads: false, state: 'not run', reason: 'declined', outcomes }] });
    const patterns = ['Shared phone', 'x'.repeat(AGENT_PATTERN_LABEL_MAX + 1), 'Shared address'].map((label) => ({ label }));
    const read = async (version?: string) => {
      const request = { ...readRequest(started.runId), ...(version === undefined ? {} : { packPatterns: () => ({ version, patterns }) }) } as unknown as ExtensionRequest;
      const answer = await routeOf(r.store, MATCHING).handler(request);
      expect(agentRunStatusResponseSchema.safeParse(answer).success).toBe(true);
      return (answer as ReturnType<typeof statusOf>).steps[0]?.notRun;
    };
    expect(await read('list.1')).toEqual([{ position: 0, reason: 'declined', label: 'Shared phone' }, { position: 1, reason: 'declined' }, { position: 2, reason: 'confirmation-expired', label: 'Shared address' }]);
    expect(await read('list.2')).toEqual([{ position: 0, reason: 'declined' }, { position: 1, reason: 'declined' }, { position: 2, reason: 'confirmation-expired' }]);
    expect(await read()).toEqual([{ position: 0, reason: 'declined' }, { position: 1, reason: 'declined' }, { position: 2, reason: 'confirmation-expired' }]);
  });
});

describe('a summary write that fails', () => {
  it('is a store failure: the run ends failed with cause store, makes no further step, and the status says so', async () => {
    const r = rig();
    r.store.failing.add('progress');
    const agent = createAgentRuns(r.deps);
    let second = 'not asked';
    const started = await agent.start({
      request: startRequest,
      investigationId: INVESTIGATION,
      descriptor: DESCRIPTOR,
      plan: async (run) => {
        await run.step('look', call);
        const again = await run.step('rank', call);
        second = again.ok ? 'taken' : again.code;
        return 'finished';
      },
    });
    if (!started.ok) throw new Error('start');
    await started.settled;
    expect(second).not.toBe('taken');
    const answer = (await routeOf(r.store, MATCHING).handler(readRequest(started.runId))) as ReturnType<typeof statusOf>;
    expect(answer).toMatchObject({ state: 'failed', cause: 'store' });
  });
});
