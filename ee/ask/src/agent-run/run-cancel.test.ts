import { AGENT_RUN_CAUSES, AGENT_RUN_ENDED_STATES, agentRunAuditDetailSchema, agentRunStatusResponseSchema, ExtensionRefusal, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentRunCancelRoute } from './cancel.js';
import { createAgentRuns, type AgentRunDeps, type RunPlan, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, HEARTBEAT_MS, LEASE_MS, type PlanDescriptor, type RunRow } from './model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const ELSEWHERE = '0192f000-0000-7000-8000-0000000000a2';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'dig', producesLeads: false }, { key: 'rank', producesLeads: true }] };
const requestOf = (principalId = PERSON): StartRequest => ({ principalId, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never });
const call = { callId: 'c1', name: 'invented_tool', args: {} };

interface World {
  readonly store: MemoryAgentRunStore;
  readonly durable: AuditEvent[];
  readonly dispatched: { count: number };
  readonly audit: { failing: boolean };
}
const world = (): World => ({ store: createMemoryAgentRunStore(), durable: [], dispatched: { count: 0 }, audit: { failing: false } });

function copy(w: World, ownerId: string) {
  const sink = {
    record: async (event: AuditEvent) => {
      if (w.audit.failing) throw new Error('audit store down');
      w.durable.push(event);
    },
  } as unknown as AuditSink;
  let steps = 0;
  const deps: AgentRunDeps = {
    store: w.store,
    runEvents: rowEvidence(w.store),
    durable: () => sink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
    createDispatch: () => ({
      run: async () => {
        w.dispatched.count += 1;
        steps += 1;
        return { text: 't', stepId: `s-${ownerId}-${steps}`, outcome: 'ok' as const, entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: { reads: 1, pages: 0, rows: 1, timeMs: 1 }, references: [`r-${steps}`] } };
      },
      counts: () => ({ steps, rows: steps, reads: steps, reached: undefined }), takeFailedStep: () => undefined,
    }),
    limits: DEFAULT_RUN_LIMITS,
    ownerId,
  };
  return createAgentRuns(deps);
}

const rowOf = (w: World, id: string): RunRow => {
  const found = w.store.rows.get(id);
  if (found === undefined) throw new Error('no such run');
  return found;
};
const closed = (w: World) => w.durable.filter((event) => event.action === 'agent.run.closed');
const waitIdOf = (w: World, id: string): string => w.store.rows.get(id)?.wait?.id ?? 'none';
const hold = new Promise<'finished'>(() => undefined);
async function startOn(agent: ReturnType<typeof copy>, plan: RunPlan): Promise<string> {
  const started = await agent.start({ request: requestOf(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan });
  if (!started.ok) throw new Error(`start ${started.code}`);
  await vi.advanceTimersByTimeAsync(0);
  return started.runId;
}
const stepsThenHold: RunPlan = async (run) => {
  await run.step('look', call).catch(() => undefined);
  await run.step('dig', call).catch(() => undefined);
  return hold;
};
async function pass(w: World, ms: number): Promise<void> {
  for (let spent = 0; spent < ms; spent += HEARTBEAT_MS) {
    w.store.advance(Math.min(HEARTBEAT_MS, ms - spent));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  }
}
const routeOf = (w: World, agent: ReturnType<typeof copy>) => createAgentRunCancelRoute({ store: w.store, cancel: (runId) => agent.cancel(runId), reap: (userId) => agent.reap(userId) });
const cancelRequest = (runId: string, over: { principalId?: string; investigationId?: string } = {}) => ({ principalId: over.principalId ?? PERSON, principalRole: 'investigator', traceId: 'trace-1', policyMasks: async () => false, sourceGranted: async () => true, params: { id: over.investigationId ?? INVESTIGATION, runId }, investigation: { id: over.investigationId ?? INVESTIGATION, sourceId: 'src-1' } }) as never;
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

describe('Cancel, for the person who started the run and no other', () => {
  it('answers one identical not-found for another person, another investigation, an unknown run and an expired one, and aborts nothing', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    const route = routeOf(w, a);
    const expired = { ...rowOf(w, id), id: 'expired', state: 'finished' as const, endedAtMs: 1, expiresAtMs: 2 };
    w.store.rows.set('expired', expired);
    const refusals = await Promise.all([
      refusalOf(route.handler(cancelRequest(id, { principalId: OTHER }))),
      refusalOf(route.handler(cancelRequest(id, { investigationId: ELSEWHERE }))),
      refusalOf(route.handler(cancelRequest('0192f000-0000-7000-8000-00000000ffff'))),
      refusalOf(route.handler(cancelRequest('expired'))),
    ]);
    for (const refusal of refusals) expect({ code: refusal.code, reason: refusal.reason }).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect(rowOf(w, id).state).toBe('running');
    expect(closed(w)).toEqual([]);
  });

  it.each([false, true])('answers the owner who no longer holds the grant of the source one NOT_FOUND with one denied event, and stops nothing, the event writer failing: %s', async (queueFails) => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    const queued: AuditEvent[] = [];
    const unstored: AuditEvent[] = [];
    const audit = { record: async (event: AuditEvent) => (queueFails ? Promise.reject(new Error('down')) : void queued.push(event)), failed: (event: AuditEvent) => void unstored.push(event) };
    const lost = { ...(cancelRequest(id) as object), sourceGranted: async () => false, audit } as never;
    const refusal = await refusalOf(Promise.resolve(routeOf(w, a).handler(lost)));
    expect({ code: refusal.code, reason: refusal.reason }).toEqual({ code: 'NOT_FOUND', reason: undefined });
    const event = { actorId: PERSON, actorRole: 'investigator', action: 'agent.run.cancel', result: 'denied', sourceId: 'src-1', investigationId: INVESTIGATION, resourceType: 'agent-run', resourceRef: id, traceId: 'trace-1' };
    expect(queued).toEqual(queueFails ? [] : [event]);
    expect(unstored).toEqual(queueFails ? [event] : []);
    await pass(w, HEARTBEAT_MS);
    expect(rowOf(w, id)).toMatchObject({ state: 'running', cancelRequested: false });
    expect(closed(w)).toEqual([]);
  });

  it('still stops a run made under other access for an owner who holds the grant, and answers its state only', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    const narrowed = { ...(cancelRequest(id) as object), policyVersion: async () => 'p2', hiddenTypes: () => ({ entityTypes: ['Hidden'] }) } as never;
    expect(await routeOf(w, a).handler(narrowed)).toEqual({ runId: id, outcome: 'cancelled', state: 'cancelled' });
    expect(rowOf(w, id).state).toBe('cancelled');
  });

  it('says a run that already ended had ended, and its state stands', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(await routeOf(w, a).handler(cancelRequest(id))).toEqual({ runId: id, outcome: 'already-ended', state: 'finished' });
    expect(rowOf(w, id).state).toBe('finished');
  });

  it('does not tell a person the policy masks how a run made without the mask ended, and still stops one that is going', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const ended = await startOn(a, async () => 'found-nothing');
    const floored = (id: string) => ({ ...(cancelRequest(id) as object), policyMasks: async () => true }) as never;
    expect((await refusalOf(Promise.resolve(routeOf(w, a).handler(floored(ended))))).code).toBe('NOT_FOUND');
    const going = await startOn(a, async (run) => {
      await run.step('look', call);
      return hold;
    });
    await expect(routeOf(w, a).handler(floored(going))).resolves.toMatchObject({ runId: going });
    await pass(w, 1);
    expect(['cancelled', 'running']).toContain(rowOf(w, going).state);
    expect(w.store.rows.get(going)?.cancelRequested === true || rowOf(w, going).state === 'cancelled').toBe(true);
  });
});

describe('Cancel on the copy that owns the run', () => {
  it('fires the signal with the reason cancel, starts no later step, makes no further gate call and ends cancelled with cause cancelled-by-user', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    let handle: Parameters<RunPlan>[0] | undefined;
    const id = await startOn(a, async (run) => {
      handle = run;
      await run.step('look', call);
      return hold;
    });
    const before = w.dispatched.count;
    expect(await routeOf(w, a).handler(cancelRequest(id))).toEqual({ runId: id, outcome: 'cancelled', state: 'cancelled' });
    expect(handle?.signal.aborted).toBe(true);
    expect(handle?.signal.reason).toBe('cancel');
    expect(await handle?.step('dig', call)).toEqual({ ok: false, code: 'run-stopped' });
    expect(w.dispatched.count).toBe(before);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user', recordCleared: true, entries: [] });
    expect(closed(w)).toHaveLength(1);
  });

  it('starts no step when a Cancel from another copy lands while the step\'s own summary is being written', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const progress = w.store.progress.bind(w.store);
    let armed = false;
    w.store.progress = async (id, ownerId, usage, summary) => {
      const written = await progress(id, ownerId, usage, summary);
      if (armed) {
        armed = false;
        await w.store.requestCancel(id);
      }
      return written;
    };
    let handle: Parameters<RunPlan>[0] | undefined;
    const id = await startOn(a, async (run) => {
      handle = run;
      return hold;
    });
    armed = true;
    const before = w.dispatched.count;
    await handle?.step('look', call).catch(() => undefined);
    expect(w.dispatched.count).toBe(before);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
  });

  it('answers what the end committed: a run whose closing event could not be stored ended failed, and the route says it had ended', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    w.audit.failing = true;
    expect(await routeOf(w, a).handler(cancelRequest(id))).toEqual({ runId: id, outcome: 'already-ended', state: 'failed' });
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'audit' });
  });

  it('does not report a Cancel as done while the row still holds its closing claim, and the reaper then finishes the run', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    w.store.failing.add('finalize');
    expect(await a.cancel(id)).toBe('cancelling');
    expect(rowOf(w, id).closing).toMatchObject({ state: 'cancelled' });
    w.store.failing.clear();
    w.store.advance(LEASE_MS + 1_000);
    await copy(w, 'owner-b').reap();
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', closing: undefined });
    expect(closed(w)).toHaveLength(1);
  });

  it('commits the closing event before the end is reported, and returns no result of the run', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    const seen: string[] = [];
    const store = w.store;
    const get = store.get.bind(store);
    store.get = async (runId) => {
      const row = await get(runId);
      if (row !== undefined) seen.push(`${row.state}:${closed(w).length}`);
      return row;
    };
    const answer = await routeOf(w, a).handler(cancelRequest(id));
    expect(JSON.stringify(answer)).not.toMatch(/references|entries|leads/);
    expect(seen.at(-1)).toBe('cancelled:1');
  });

  it('ends a waiting run as cancelled, with the waiting step stopped, and offers no continuation', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    await a.wait(id, 'dig');
    expect(await a.cancel(id)).toBe('cancelled');
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(rowOf(w, id).summary[1]?.state).toBe('stopped');
    expect((await a.decide(id, waitIdOf(w, id), 'confirm')).won).toBe(false);
  });
});

describe('one decision on a wait', () => {
  it('goes to the first contender: a decline written by another copy beats the owner\'s confirm, and a Cancel after it leaves the step declined', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const remote = copy(w, 'owner-b');
    const id = await startOn(a, stepsThenHold);
    await a.wait(id, 'dig');
    expect((await remote.decide(id, waitIdOf(w, id), 'decline')).won).toBe(true);
    expect((await a.decide(id, waitIdOf(w, id), 'confirm')).won).toBe(false);
    expect(rowOf(w, id)).toMatchObject({ state: 'waiting', waitDecision: 'decline' });
    expect(await a.cancel(id)).toBe('cancelled');
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(rowOf(w, id).summary[1]).toMatchObject({ key: 'dig', state: 'not run', reason: 'declined' });
  });

  it('is not lapsed once a decision is written, and a lapse before any decision ends the wait for good', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    await a.wait(id, 'dig');
    expect((await copy(w, 'owner-b').decide(id, waitIdOf(w, id), 'confirm')).won).toBe(true);
    w.store.advance(700_000);
    await w.store.renew(id, 'owner-a');
    expect(await a.lapse(id)).toBe(false);
    expect(rowOf(w, id)).toMatchObject({ state: 'waiting', waitDecision: 'confirm' });
    const second = world();
    const b = copy(second, 'owner-a');
    const other = await startOn(b, stepsThenHold);
    await b.wait(other, 'dig');
    await pass(second, 605_000);
    expect(rowOf(second, other).state).toBe('running');
    expect((await copy(second, 'owner-b').decide(other, waitIdOf(second, other), 'confirm')).won).toBe(false);
    expect(rowOf(second, other).summary[1]).toMatchObject({ state: 'not run', reason: 'confirmation-expired' });
  });
});

describe('a wait whose summary cannot be written', () => {
  it('ends the run failed with cause store when entering the wait cannot be written', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    const progress = w.store.progress.bind(w.store);
    w.store.progress = () => Promise.resolve(false);
    expect(await a.wait(id, 'dig')).toBe(false);
    w.store.progress = progress;
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'store' });
  });

  it('leaves the wait and its summary in one write, so a failing summary write cannot lose the decision', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    expect(await a.wait(id, 'dig')).toBe(true);
    w.store.failing.add('progress');
    expect((await a.decide(id, waitIdOf(w, id), 'decline')).won).toBe(true);
    expect(rowOf(w, id)).toMatchObject({ state: 'running', waitDecision: undefined });
    expect(rowOf(w, id).summary[1]).toMatchObject({ key: 'dig', state: 'not run', reason: 'declined' });
  });

  it('ends the run failed with cause store when the store fails the write that leaves the wait, keeps the decision that won, and does not report the decision as made', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    await a.wait(id, 'dig');
    w.store.failing.add('leaveWait');
    expect((await a.decide(id, waitIdOf(w, id), 'decline')).won).toBe(false);
    w.store.failing.clear();
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'store' });
    expect(rowOf(w, id).summary[1]).toMatchObject({ key: 'dig', state: 'not run', reason: 'declined' });
  });
});

describe('a Cancel that overlaps the acknowledgement of a wait that ended', () => {
  it('keeps the decline that won in the final summary when the leave committed in the store and its answer had not yet come back', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    await a.wait(id, 'dig');
    const leave = w.store.leaveWait.bind(w.store);
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (answer = resolve));
    w.store.leaveWait = async (runId, ownerId, mode, summary) => {
      const done = await leave(runId, ownerId, mode, summary);
      // the statement committed; its answer is still on the way
      await held;
      return done;
    };
    const decided = a.decide(id, waitIdOf(w, id), 'decline');
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(w, id)).toMatchObject({ state: 'running', waitDecision: undefined });
    const cancelled = a.cancel(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(w, id).closing).toBeUndefined();
    answer();
    expect((await decided).won).toBe(true);
    expect(await cancelled).toBe('cancelled');
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(rowOf(w, id).summary[1]).toMatchObject({ key: 'dig', state: 'not run', reason: 'declined' });
  });

  it('ends cancelled with no step left waiting or running when a confirm, a decline and a Cancel arrive in the same tick', async () => {
    for (const order of [['confirm', 'decline', 'cancel'], ['cancel', 'decline', 'confirm'], ['decline', 'cancel', 'confirm']] as const) {
      const w = world();
      const a = copy(w, 'owner-a');
      const id = await startOn(a, stepsThenHold);
      await a.wait(id, 'dig');
      const calls = order.map((each) => (each === 'cancel' ? a.cancel(id) : a.decide(id, waitIdOf(w, id), each)));
      await Promise.all(calls);
      await vi.advanceTimersByTimeAsync(0);
      expect(rowOf(w, id), order.join()).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
      expect(rowOf(w, id).summary.filter((entry) => entry.state === 'waiting' || entry.state === 'running'), order.join()).toEqual([]);
      expect(closed(w), order.join()).toHaveLength(1);
    }
  });
});

describe('access lost and a declined step', () => {
  it('ends the run cancelled with cause access-lost through the entry, with no later step and no read after it', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    let handle: Parameters<RunPlan>[0] | undefined;
    const id = await startOn(a, async (run) => {
      handle = run;
      await run.step('look', call);
      return hold;
    });
    const before = w.dispatched.count;
    expect(await a.accessLost(id)).toBe(true);
    expect(await handle?.step('dig', call)).toEqual({ ok: false, code: 'run-stopped' });
    expect(w.dispatched.count).toBe(before);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
    expect(closed(w)).toHaveLength(1);
    expect(await copy(w, 'owner-b').accessLost(id)).toBe(false);
  });

  it('does not end the run when the investigator declines a waiting step', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    await a.wait(id, 'dig');
    expect((await a.decide(id, waitIdOf(w, id), 'decline')).won).toBe(true);
    expect(rowOf(w, id)).toMatchObject({ state: 'running' });
    expect(rowOf(w, id).summary[1]).toMatchObject({ state: 'not run', reason: 'declined' });
  });

  it('has no denied ending or cause anywhere: not in the ended states, the causes, the closing event or the status', () => {
    expect(JSON.stringify([AGENT_RUN_ENDED_STATES, AGENT_RUN_CAUSES])).not.toContain('denied');
    const closing = { phase: 'closed', runId: '0192f000-0000-7000-8000-0000000000b1', steps: 0, refusedSteps: 0, cost: { reads: 0, rows: 0, timeMs: 0, modelCalls: 0 } };
    expect(() => agentRunAuditDetailSchema.parse({ ...closing, state: 'cancelled', cause: 'denied' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...closing, state: 'denied', cause: 'access-lost' })).toThrow();
    const usage = { reads: { used: 0, limit: 1 }, timeMs: { used: 0, limit: 1 }, steps: { used: 0, limit: 1 }, rows: { used: 0, limit: 1 }, refusedSteps: 0, modelCalls: 0 };
    const status = { runId: '0192f000-0000-7000-8000-0000000000b1', partial: false, elapsedMs: 0, usage, steps: [] };
    expect(agentRunStatusResponseSchema.safeParse({ ...status, state: 'cancelled', cause: 'access-lost' }).success).toBe(true);
    expect(agentRunStatusResponseSchema.safeParse({ ...status, state: 'denied' }).success).toBe(false);
    expect(agentRunStatusResponseSchema.safeParse({ ...status, state: 'cancelled', cause: 'denied' }).success).toBe(false);
  });
});

describe('Cancel on a copy that does not own the run', () => {
  it('sets the flag and answers cancelling, and the owner stops within a heartbeat with no later step', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const b = copy(w, 'owner-b');
    const id = await startOn(a, stepsThenHold);
    const before = w.dispatched.count;
    expect(await routeOf(w, b).handler(cancelRequest(id))).toEqual({ runId: id, outcome: 'cancelling', state: 'running' });
    expect(rowOf(w, id).cancelRequested).toBe(true);
    await pass(w, HEARTBEAT_MS);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(w.dispatched.count).toBe(before);
    expect(closed(w)).toHaveLength(1);
  });

  it('is applied before the owner’s next step when that comes first', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    let handle: Parameters<RunPlan>[0] | undefined;
    const id = await startOn(a, async (run) => {
      handle = run;
      return hold;
    });
    await copy(w, 'owner-b').cancel(id);
    const before = w.dispatched.count;
    await handle?.step('look', call).catch(() => 'ended');
    expect(w.dispatched.count).toBe(before);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
  });

  it('is honoured by the reaper when the owner dies after the flag was set', async () => {
    const w = world();
    const id = await startOn(copy(w, 'owner-a'), stepsThenHold);
    await copy(w, 'owner-b').cancel(id);
    vi.clearAllTimers();
    w.store.advance(LEASE_MS + 1_000);
    await copy(w, 'owner-c').reap();
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(closed(w)).toHaveLength(1);
  });

  it('says not in progress for a run that has ended', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, async () => 'finished');
    expect(await copy(w, 'owner-b').cancel(id)).toBe('not-in-progress');
  });
});

describe('Cancel racing the other ways a run ends or a wait is settled', () => {
  it('writes one closing event when Cancel, a limit and the reaper end the run in the same tick', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    let handle: Parameters<RunPlan>[0] | undefined;
    const id = await startOn(a, async (run) => {
      handle = run;
      return hold;
    });
    w.store.advance(LEASE_MS + 1_000);
    await Promise.all([a.cancel(id), copy(w, 'owner-b').reap(), handle?.step('look', call).catch(() => undefined)]);
    await vi.advanceTimersByTimeAsync(0);
    expect(closed(w)).toHaveLength(1);
    expect(['cancelled', 'failed']).toContain(rowOf(w, id).state);
  });

  it('lets a decision that won stand and still ends the run cancelled by a later Cancel', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    await a.wait(id, 'dig');
    expect((await a.decide(id, waitIdOf(w, id), 'confirm')).won).toBe(true);
    expect(await a.cancel(id)).toBe('cancelled');
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
  });

  it('lets Cancel that won stop the step and apply no decision', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    await a.wait(id, 'dig');
    await Promise.all([a.cancel(id), a.decide(id, waitIdOf(w, id), 'confirm')]);
    const row = rowOf(w, id);
    expect(row).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(row.summary[1]?.state).toBe('stopped');
  });

  it('writes a decision sent to a copy that does not own the run to the row, and the owner applies it within a heartbeat', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    await a.wait(id, 'dig');
    expect((await copy(w, 'owner-b').decide(id, waitIdOf(w, id), 'decline')).won).toBe(true);
    expect(rowOf(w, id)).toMatchObject({ state: 'waiting', waitDecision: 'decline' });
    expect((await copy(w, 'owner-c').decide(id, waitIdOf(w, id), 'confirm')).won).toBe(false);
    await pass(w, HEARTBEAT_MS);
    expect(rowOf(w, id)).toMatchObject({ state: 'running', waitDecision: undefined });
    expect(rowOf(w, id).summary[1]).toMatchObject({ state: 'not run', reason: 'declined' });
  });

  it('lets the first of a decision and a Cancel on a copy that does not own the run stand, in either order', async () => {
    for (const order of ['decision-first', 'cancel-first'] as const) {
      const w = world();
      const a = copy(w, 'owner-a');
      const b = copy(w, 'owner-b');
      const id = await startOn(a, stepsThenHold);
      await a.wait(id, 'dig');
      if (order === 'decision-first') {
        expect((await b.decide(id, waitIdOf(w, id), 'confirm')).won).toBe(true);
        await b.cancel(id);
      } else {
        await b.cancel(id);
        expect((await b.decide(id, waitIdOf(w, id), 'confirm')).won).toBe(false);
      }
      await pass(w, HEARTBEAT_MS);
      const row = rowOf(w, id);
      expect(row).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
      // the step ended stopped either way, and the wait open at the end is counted as waited, so active time excludes it
      expect(row.summary[1]?.state).toBe('stopped');
      expect(row.waitedMs).toBeGreaterThan(0);
    }
  });
});

describe('a decline that wins, and a Cancel, between the reaper\'s listing and its takeover', () => {
  it('keeps the decline in the final summary of the run the reaper closes, from the row as the takeover found it', async () => {
    const w = world();
    const a = copy(w, 'owner-a');
    const id = await startOn(a, stepsThenHold);
    await a.wait(id, 'dig');
    vi.clearAllTimers();
    w.store.advance(LEASE_MS + 1_000);
    const b = copy(w, 'owner-b');
    const listed = w.store.lapsed.bind(w.store);
    w.store.lapsed = async (userId) => {
      const list = await listed(userId);
      // after the listing, before the takeover
      await w.store.requestDecision(id, waitIdOf(w, id), 'decline');
      await w.store.requestCancel(id);
      return list;
    };
    expect(await b.reap()).toBe(1);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(rowOf(w, id).summary[1]).toMatchObject({ key: 'dig', state: 'not run', reason: 'declined' });
  });
});
