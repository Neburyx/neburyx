import type { ReadResult } from '@neburyx-kit/contracts';
import { parseAuditDetail, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ELEMENT, hostRig, node, reading } from '../../../assistant-agent/src/testing/host-rig.js';
import { createAgentRuns, type AgentRunDeps, type RunDispatchContext, type RunPlan, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, HEARTBEAT_MS, type PlanDescriptor, type RunLimits, type RunRow } from './model.js';
import { createRunRecordReader, pageTotalOf } from './record.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'dig', producesLeads: false }, { key: 'rank', producesLeads: true }] };
const request: StartRequest = { principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never };
const call = { callId: 'c1', name: 'invented_tool', args: {} };

interface Behaviour {
  outcome: string;
  limit?: string;
  /** Makes the step wait until the run's deadline signal fires. */
  holdUntilDeadline?: boolean;
}

interface Rig {
  readonly deps: AgentRunDeps;
  readonly store: MemoryAgentRunStore;
  readonly durable: AuditEvent[];
  readonly contexts: RunDispatchContext[];
  readonly dispatched: { count: number };
  readonly behave: { next: Behaviour };
}

function rig(limits: RunLimits = DEFAULT_RUN_LIMITS, over: Partial<AgentRunDeps> = {}): Rig {
  const store = createMemoryAgentRunStore();
  const durable: AuditEvent[] = [];
  const contexts: RunDispatchContext[] = [];
  const dispatched = { count: 0 };
  const behave = { next: { outcome: 'ok' } as Behaviour };
  const sink = { record: async (event: AuditEvent) => void durable.push(event) } as unknown as AuditSink;
  let steps = 0;
  const deps: AgentRunDeps = {
    store,
    runEvents: rowEvidence(store),
    durable: () => sink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
    createDispatch: (context) => {
      contexts.push(context);
      return {
        run: async () => {
          dispatched.count += 1;
          const { outcome, limit, holdUntilDeadline } = behave.next;
          if (holdUntilDeadline === true) await new Promise<void>((resolve) => context.deadline.addEventListener('abort', () => resolve(), { once: true }));
          const refused = outcome === 'over-ceiling';
          if (!refused) steps += 1;
          return { text: 'text', stepId: `step-${dispatched.count}`, outcome: outcome as 'ok', entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: { reads: refused ? 0 : 1, pages: 0, rows: refused ? 0 : 3, timeMs: 1 }, references: refused ? [] : [`ref-${dispatched.count}`], ...(limit === undefined ? {} : { limit }) } };
        },
        counts: () => ({ steps, rows: steps * 3, reads: steps, reached: undefined }), takeFailedStep: () => undefined,
      };
    },
    limits,
    ownerId: 'owner-1',
    ...over,
  };
  return { deps, store, durable, contexts, dispatched, behave };
}

const rowOf = (r: Rig, id: string): RunRow => {
  const found = r.store.rows.get(id);
  if (found === undefined) throw new Error('no such run');
  return found;
};
const waitIdOf = (r: Rig, id: string): string => r.store.rows.get(id)?.wait?.id ?? 'none';
async function begin(r: Rig, plan: RunPlan) {
  const agent = createAgentRuns(r.deps);
  const started = await agent.start({ request, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan });
  if (!started.ok) throw new Error('start');
  return { agent, runId: started.runId, settled: started.settled };
}
/** Moves the store's clock and the heartbeat together, as time passes for a live run. */
async function pass(r: Rig, ms: number): Promise<void> {
  for (let spent = 0; spent < ms; spent += HEARTBEAT_MS) {
    r.store.advance(Math.min(HEARTBEAT_MS, ms - spent));
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
  }
}
const settle = () => vi.advanceTimersByTimeAsync(0);
/** A plan that takes the named steps in order and stops at the first one the run refuses. */
const taking = (...keys: string[]): RunPlan => async (run) => {
  for (const key of keys) {
    try {
      await run.step(key, call);
    } catch {
      return 'finished';
    }
  }
  return 'finished';
};
const closed = (events: readonly AuditEvent[]) => events.filter((event) => event.action === 'agent.run.closed');

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('what the dispatch is told of the run', () => {
  it('gives it the run’s own usage and the limits as ceilings, and the start input has no field a plan could pass a usage in', async () => {
    const r = rig();
    const run = await begin(r, taking('look', 'dig'));
    await run.settled;
    const context = r.contexts[0];
    expect(context?.runCeilings).toEqual({ steps: 20, reads: 40, rows: 2_000 });
    expect(context?.usage()).toEqual({ steps: 0, reads: 0, rows: 0 }); // the baseline before this dispatch, never the dispatch's own calls again
    expect(r.store.rows.values().next().value?.usage).toMatchObject({ steps: 2, reads: 2, rows: 6 });
    const refused = await createAgentRuns(r.deps).start({ request, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: taking('look'), usage: { reads: 0 }, deadline: 1 } as never);
    expect(refused).toEqual({ ok: false, code: 'INVALID_PLAN' });
  });
});

describe('a run that reaches a limit', () => {
  it.each([['run-reads', 'reads'], ['reads', 'reads'], ['run-steps', 'steps'], ['steps', 'steps'], ['run-rows', 'rows'], ['rows', 'rows']] as const)('ends limit-reached with the cause of %s at the first refusal, takes no later step and keeps a partial record', async (limit, cause) => {
    const r = rig();
    let later = 'not tried';
    const run = await begin(r, async (handle) => {
      await handle.step('look', call);
      r.behave.next = { outcome: 'over-ceiling', limit };
      await handle.step('dig', call).catch(() => undefined);
      r.behave.next = { outcome: 'ok' };
      later = await handle.step('rank', call).then((answer) => (answer.ok ? 'ran' : answer.code), () => 'ended');
      return 'finished';
    });
    await run.settled;
    expect(later).toBe('run-stopped');
    expect(r.dispatched.count).toBe(2);
    const row = rowOf(r, run.runId);
    expect(row).toMatchObject({ state: 'limit-reached', cause, recordCleared: false });
    expect(row.entries).toHaveLength(2);
    expect(row.summary.map((entry) => [entry.key, entry.state])).toEqual([['look', 'done'], ['dig', 'refused'], ['rank', 'not run']]);
    expect(closed(r.durable)).toHaveLength(1);
    expect(closed(r.durable)[0]?.detail).toMatchObject({ run: { state: 'limit-reached', cause, steps: 1, refusedSteps: 1 } });
  });

  it('clears the record when no step completed before the limit', async () => {
    const r = rig();
    r.behave.next = { outcome: 'over-ceiling', limit: 'run-reads' };
    const run = await begin(r, taking('look', 'dig'));
    await run.settled;
    expect(rowOf(r, run.runId)).toMatchObject({ state: 'limit-reached', cause: 'reads', recordCleared: true, entries: [] });
  });

  it('stops a step that reaches the read budget inside it as partial with a lower bound, and ends the run with cause reads', async () => {
    const r = rig();
    r.behave.next = { outcome: 'partial', limit: 'reads' };
    const run = await begin(r, taking('look', 'dig'));
    await run.settled;
    const row = rowOf(r, run.runId);
    expect(row).toMatchObject({ state: 'limit-reached', cause: 'reads' });
    expect(row.summary[0]).toMatchObject({ key: 'look', state: 'partial', count: { value: 3, quality: 'lowerBound' } });
    expect(r.dispatched.count).toBe(1);
  });

  it('continues after a step whose entry names a page stop or a concurrent-reads refusal, neither of which ends a run (a value cut is run over the real dispatch below)', async () => {
    const r = rig();
    const run = await begin(r, async (handle) => {
      r.behave.next = { outcome: 'partial', limit: 'pages' };
      await handle.step('look', call);
      r.behave.next = { outcome: 'over-ceiling', limit: 'concurrent-reads' };
      await handle.step('dig', call);
      r.behave.next = { outcome: 'ok' };
      await handle.step('rank', call);
      return 'finished';
    });
    await run.settled;
    expect(rowOf(r, run.runId)).toMatchObject({ state: 'finished' });
    expect(r.dispatched.count).toBe(3);
  });
});

describe('the time limit', () => {
  const SHORT: RunLimits = { ...DEFAULT_RUN_LIMITS, timeMs: 20_000 };

  it('fires the deadline signal with the reason deadline while a step runs, stops the step, and ends limit-reached with cause time', async () => {
    const r = rig(SHORT);
    r.behave.next = { outcome: 'partial', limit: undefined, holdUntilDeadline: true };
    const run = await begin(r, taking('look', 'dig'));
    await settle();
    await pass(r, 25_000);
    await run.settled;
    expect(r.contexts[0]?.deadline.aborted).toBe(true);
    expect(r.contexts[0]?.deadline.reason).toBe('deadline');
    const row = rowOf(r, run.runId);
    expect(row).toMatchObject({ state: 'limit-reached', cause: 'time' });
    expect(row.summary[0]?.state).toBe('partial');
    expect(r.dispatched.count).toBe(1);
    expect(closed(r.durable)).toHaveLength(1);
  });

  it('ends the run at the deadline when no step is in flight, and refuses a later step', async () => {
    const r = rig(SHORT);
    let handle: Parameters<RunPlan>[0] | undefined;
    const run = await begin(r, async (given) => {
      handle = given;
      await given.step('look', call);
      return new Promise<'finished'>(() => undefined);
    });
    await settle();
    await pass(r, 25_000);
    expect(rowOf(r, run.runId)).toMatchObject({ state: 'limit-reached', cause: 'time' });
    expect(await handle?.step('dig', call)).toEqual({ ok: false, code: 'run-stopped' });
    expect(r.dispatched.count).toBe(1);
  });

  it('is judged on the store’s clock and counts the active time only: a run that waits longer than its whole limit still has its time left', async () => {
    const r = rig(SHORT);
    const run = await begin(r, async (handle) => {
      await handle.step('look', call);
      await new Promise<void>((resolve) => setTimeout(resolve, 120_000));
      await handle.step('dig', call).catch(() => undefined);
      return 'finished';
    });
    await settle();
    expect(await run.agent.wait(run.runId, 'look')).toBe(true);
    await pass(r, 60_000);
    expect(rowOf(r, run.runId).state).toBe('waiting');
    const before = rowOf(r, run.runId).deadlineAtMs;
    expect((await run.agent.decide(run.runId, waitIdOf(r, run.runId), 'confirm')).won).toBe(true);
    expect(rowOf(r, run.runId).deadlineAtMs).toBe(before + 60_000);
    expect(rowOf(r, run.runId)).toMatchObject({ state: 'running', waitedMs: 60_000 });
    await pass(r, 10_000);
    expect(rowOf(r, run.runId).state).toBe('running');
    await pass(r, 15_000);
    expect(rowOf(r, run.runId)).toMatchObject({ state: 'limit-reached', cause: 'time' });
  });

  it('stays inside a measured bound on real timers: the run has ended within half a second of its deadline', async () => {
    vi.useRealTimers();
    const r = rig({ ...DEFAULT_RUN_LIMITS, timeMs: 150 });
    // the memory store's clock only moves by hand: tie it to the wall clock for the bound
    const tick = setInterval(() => r.store.advance(10), 10);
    r.behave.next = { outcome: 'partial', holdUntilDeadline: true };
    const start = Date.now();
    const run = await begin(r, taking('look'));
    await run.settled;
    clearInterval(tick);
    expect(rowOf(r, run.runId)).toMatchObject({ state: 'limit-reached', cause: 'time' });
    expect(Date.now() - start).toBeLessThan(150 + 500);
  });
});

describe('a wait for the investigator', () => {
  async function waiting(over: Partial<AgentRunDeps> = {}) {
    const r = rig(DEFAULT_RUN_LIMITS, over);
    const gate = new Promise<'finished'>(() => undefined);
    const run = await begin(r, async (handle) => {
      await handle.step('look', call);
      await handle.step('dig', call);
      return gate;
    });
    await settle();
    expect(await run.agent.wait(run.runId, 'dig')).toBe(true);
    return { r, run };
  }

  it('drops the step as not run with the reason confirmation-expired when the expiry passes, returns to running, reads nothing and ends nothing', async () => {
    const { r, run } = await waiting({ waitExpiryMs: 20_000 });
    const before = r.dispatched.count;
    await pass(r, 10_000);
    expect(rowOf(r, run.runId).state).toBe('waiting');
    await pass(r, 15_000);
    const row = rowOf(r, run.runId);
    expect(row.state).toBe('running');
    expect(row.summary.map((entry) => [entry.key, entry.state, entry.reason])).toEqual([['look', 'done', undefined], ['dig', 'not run', 'confirmation-expired'], ['rank', 'not run', undefined]]);
    expect(r.dispatched.count).toBe(before);
    expect(closed(r.durable)).toHaveLength(0);
  });

  it('ignores a lapse that arrives after the step was confirmed, and a decision that arrives after the lapse', async () => {
    const { r, run } = await waiting({ waitExpiryMs: 20_000 });
    expect((await run.agent.decide(run.runId, waitIdOf(r, run.runId), 'confirm')).won).toBe(true);
    await pass(r, 30_000);
    expect(await run.agent.lapse(run.runId)).toBe(false);
    expect(rowOf(r, run.runId).summary[1]).toMatchObject({ key: 'dig', state: 'running' });
    const second = await waiting({ waitExpiryMs: 20_000 });
    await pass(second.r, 25_000);
    expect((await second.run.agent.decide(second.run.runId, waitIdOf(second.r, second.run.runId), 'confirm')).won).toBe(false);
    expect(rowOf(second.r, second.run.runId).summary[1]).toMatchObject({ state: 'not run', reason: 'confirmation-expired' });
  });

  it('drops a declined step as not run with the reason declined, returns to running, reads nothing and does not end the run', async () => {
    const { r, run } = await waiting();
    const before = r.dispatched.count;
    expect((await run.agent.decide(run.runId, waitIdOf(r, run.runId), 'decline')).won).toBe(true);
    const row = rowOf(r, run.runId);
    expect(row.state).toBe('running');
    expect(row.summary[1]).toMatchObject({ key: 'dig', state: 'not run', reason: 'declined' });
    expect(r.dispatched.count).toBe(before);
    expect(closed(r.durable)).toHaveLength(0);
  });

  it('lets the lapse stand over a decision that arrives in the same tick after the expiry, whichever order they come in', async () => {
    for (const order of ['decide-first', 'lapse-first'] as const) {
      const { r, run } = await waiting({ waitExpiryMs: 20_000 });
      await pass(r, 18_000);
      r.store.advance(3_000);
      const waitId = waitIdOf(r, run.runId);
      const decide = () => run.agent.decide(run.runId, waitId, 'decline');
      const lapse = () => run.agent.lapse(run.runId);
      const [decided, lapsed] = order === 'decide-first' ? await Promise.all([decide(), lapse()]) : await Promise.all([lapse(), decide()]).then(([first, second]) => [second, first] as const);
      expect(decided, order).toMatchObject({ won: false });
      if (order === 'decide-first') expect(decided).toEqual({ won: false, reason: 'lapsed' });
      expect(lapsed, order).toBe(true);
      expect(rowOf(r, run.runId).summary[1]?.reason, order).toBe('confirmation-expired');
    }
  });

  it('times each wait on its own, adds them, and shows the active time as the elapsed time', async () => {
    const r = rig();
    const gate = new Promise<'finished'>(() => undefined);
    const run = await begin(r, async (handle) => {
      await handle.step('look', call);
      await handle.step('dig', call);
      return gate;
    });
    await settle();
    await run.agent.wait(run.runId, 'look');
    await pass(r, 10_000);
    await run.agent.decide(run.runId, waitIdOf(r, run.runId), 'confirm');
    await pass(r, 5_000);
    await run.agent.wait(run.runId, 'dig');
    await pass(r, 20_000);
    await run.agent.decide(run.runId, waitIdOf(r, run.runId), 'confirm');
    const row = rowOf(r, run.runId);
    expect(row.waitedMs).toBe(30_000);
    expect(row.deadlineAtMs).toBe(row.startedAtMs + DEFAULT_RUN_LIMITS.timeMs + 30_000);
  });
});

/** The real host dispatch of each run over the rig's gate, which counts every source read and every authorization call apart; or, for a read of several pages, over a counting reader that serves the pages of each step. */
function realRig(limits: RunLimits, gate: { readonly reading?: () => ReturnType<typeof reading>; readonly pagesPerStep?: readonly number[]; readonly left?: { readonly quality: 'exact'; readonly value: number } } = {}) {
  const store = createMemoryAgentRunStore();
  const durable: AuditEvent[] = [];
  const stepLog: AuditEvent[] = [];
  const rigs: ReturnType<typeof hostRig>[] = [];
  const served = { pages: 0, perStep: [] as number[] };
  /** What the dispatch answered each step, before the run decides what the plan is told. */
  const answers: string[] = [];
  const sink = { record: async (event: AuditEvent) => void durable.push(event) } as unknown as AuditSink;
  /** Each first page starts a step; a step has the next count of pages, and every page but its last carries a continuation. */
  const pagingReader = (pagesPerStep: readonly number[]) => ({
    read: async (request: { readonly continuation?: string }): Promise<ReadResult> => {
      served.pages += 1;
      if (request.continuation === undefined) served.perStep.push(0);
      const at = served.perStep.length - 1;
      served.perStep[at] = (served.perStep[at] ?? 0) + 1;
      const pages = pagesPerStep[at] ?? 1;
      const more = (served.perStep[at] ?? 0) < pages;
      const notRetrieved = more ? (gate.left ?? { quality: 'unknown' as const }) : { quality: 'exact' as const, value: 0 };
      return { status: 'ok', elements: [], coverage: { scope: 'page', retrieved: { quality: 'exact', value: 1, scope: 'page' }, notRetrieved: { ...notRetrieved, scope: 'not-retrieved' }, uncounted: 0 } as never, ...(more ? { continuation: `next-${served.pages}` } : {}) } as ReadResult;
    },
  });
  const deps: AgentRunDeps = {
    store,
    runEvents: rowEvidence(store),
    durable: () => sink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
    createDispatch: (context) => {
      const made = hostRig(
        { signal: context.request.signal, traceId: context.request.traceId, reading: (refs) => gate.reading?.() ?? reading(refs.entities.map((entity) => node(entity.stableId))) },
        { deadline: context.deadline, runCeilings: context.runCeilings, usage: context.usage, ceilings: { steps: 12, reads: 40, pages: 20, concurrentReads: 1, references: 100, hops: 4 }, durable: () => ({ record: async (event: AuditEvent) => void stepLog.push(event) }) as unknown as AuditSink, ...(gate.pagesPerStep === undefined ? {} : { reader: pagingReader(gate.pagesPerStep) as never }) },
      );
      rigs.push(made);
      return { run: async (toolRequest, control) => { const answered = await made.dispatch.run(toolRequest, control); answers.push(answered.text); return answered; }, counts: () => made.dispatch.counts(), takeFailedStep: () => made.dispatch.takeFailedStep() };
    },
    limits,
    ownerId: 'owner-1',
  };
  const gateCalls = () => ({ reads: rigs.reduce((sum, made) => sum + made.calls.readElements.length, 0), authorizations: rigs.reduce((sum, made) => sum + made.calls.checks.length, 0) });
  return { deps, store, durable, stepLog, rigs, served, answers, gateCalls };
}
type RealRig = ReturnType<typeof realRig>;
const elementsOf = (count = 1) => ({ callId: 'c1', name: 'get_elements', args: { entities: Array.from({ length: count }, (_, at) => ({ ...ELEMENT, stableId: `a-${at + 1}` })), relationships: [] } });
async function beginReal(r: RealRig, plan: RunPlan) {
  const started = await createAgentRuns(r.deps).start({ request, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan });
  if (!started.ok) throw new Error(`start ${started.code}`);
  await started.settled;
  const row = r.store.rows.get(started.runId);
  if (row === undefined) throw new Error('no such run');
  return row;
}
const stepsOfLog = (r: RealRig) => r.stepLog.map((event) => parseAuditDetail(event.detail).step);
const reader = (r: RealRig) => createRunRecordReader({ store: r.store, planVersion: 'plan.1', resolveScope: r.deps.resolveScope });
const MANY: PlanDescriptor = { version: 'plan.1', steps: ['s1', 's2', 's3', 's4', 's5'].map((key) => ({ key, producesLeads: false })) };

describe('a run over the real dispatch that reaches its read and row limits', () => {
  it('reads exactly its read budget of N, refuses the next step with no source read and no authorization call, and ends limit-reached with cause reads', async () => {
    const N = 3;
    const r = realRig({ ...DEFAULT_RUN_LIMITS, reads: N });
    let after = { reads: -1, authorizations: -1 };
    let later = 'not tried';
    const row = await beginReal(r, async (handle) => {
      for (let at = 0; at < N; at += 1) await handle.step('look', elementsOf());
      after = r.gateCalls();
      await handle.step('dig', elementsOf()).catch(() => undefined);
      later = await handle.step('rank', elementsOf()).then((answer) => (answer.ok ? 'ran' : answer.code), () => 'ended');
      return 'finished';
    });
    expect(after.reads).toBe(N);
    expect(r.gateCalls()).toEqual(after);
    expect(after.authorizations).toBeGreaterThan(0);
    expect(row).toMatchObject({ state: 'limit-reached', cause: 'reads', usage: { reads: N } });
    expect(later).toBe('run-stopped');
    expect(stepsOfLog(r).map((step) => step?.outcome)).toEqual(['ok', 'ok', 'ok', 'over-ceiling']);
  });

  it('stops a read whose budget allows only its first page as partial, labels what it did not read a lower bound though the page counted it exact, and ends with cause reads keeping the record', async () => {
    const r = realRig({ ...DEFAULT_RUN_LIMITS, reads: 1 }, { pagesPerStep: [4], left: { quality: 'exact', value: 9 } });
    let later = 'not tried';
    const row = await beginReal(r, async (handle) => {
      await handle.step('look', elementsOf()).catch(() => undefined);
      later = await handle.step('dig', elementsOf()).then((answer) => (answer.ok ? 'ran' : answer.code), () => 'ended');
      return 'finished';
    });
    expect(r.served.pages).toBe(1);
    expect(later).toBe('run-stopped');
    const result = JSON.parse(r.answers[0]?.split('\n')[0] ?? '') as { status: string; coverage: { notRetrieved: { quality: string } } };
    expect(result.status).toBe('partial');
    expect(result.coverage.notRetrieved.quality).toBe('lowerBound');
    expect(row).toMatchObject({ state: 'limit-reached', cause: 'reads', recordCleared: false });
    expect(row.entries).toHaveLength(1);
    expect(row.entries[0]).toMatchObject({ outcome: 'partial', coverage: ['exact', 'lowerBound'], cost: { reads: 1, pages: 1 } });
  });

  it('refuses a read whose bound cannot fit the rows left with no gate or authorization call, stores its refusal, ends with cause rows and counts exactly what was done', async () => {
    const r = realRig({ ...DEFAULT_RUN_LIMITS, rows: 3 });
    let after = { reads: -1, authorizations: -1 };
    let later = 'not tried';
    const row = await beginReal(r, async (handle) => {
      await handle.step('look', elementsOf(2));
      after = r.gateCalls();
      await handle.step('dig', elementsOf(2)).catch(() => undefined);
      later = await handle.step('rank', elementsOf(1)).then((answer) => (answer.ok ? 'ran' : answer.code), () => 'ended');
      return 'finished';
    });
    expect(r.gateCalls()).toEqual(after);
    expect(stepsOfLog(r)).toMatchObject([{ outcome: 'ok' }, { outcome: 'over-ceiling', ceiling: 'run-rows', cost: { reads: 0, pages: 0, rows: 0 } }]);
    expect(row).toMatchObject({ state: 'limit-reached', cause: 'rows', usage: { steps: 1, refusedSteps: 1, reads: 1, rows: 2 } });
    expect(later).toBe('run-stopped');
  });

  it('keeps a step whose value the gate cut with its own outcome and the cut label, and goes on to the next step: a cut ends nothing', async () => {
    const cut = { ...node('a-1'), properties: [{ key: 'label', dataClass: 'text', masked: false, value: 'Pa', truncated: { limit: 2 } }] };
    const r = realRig(DEFAULT_RUN_LIMITS, { reading: () => reading([cut as never]) });
    let text = '';
    const row = await beginReal(r, async (handle) => {
      const answered = await handle.step('look', elementsOf());
      text = answered.ok ? answered.text : '';
      await handle.step('dig', elementsOf());
      return 'finished';
    });
    expect(JSON.parse(text.split('\n')[0] ?? '')).toMatchObject({ status: 'ok' });
    expect(text).toContain('"truncated":{"limit":2}');
    expect(r.gateCalls().reads).toBe(2);
    expect(row).toMatchObject({ state: 'finished' });
    expect(row.entries.map((entry) => entry.outcome)).toEqual(['ok', 'ok']);
  });
});

describe('the page total of a run, for information', () => {
  it('is the sum of the page cost its entries record, steps of different page counts, and equals the pages the gate served when every step completed', async () => {
    const r = realRig(DEFAULT_RUN_LIMITS, { pagesPerStep: [3, 1, 2] });
    const row = await beginReal(r, async (handle) => {
      for (const key of ['look', 'dig', 'rank']) await handle.step(key, elementsOf());
      return 'finished';
    });
    expect(row.entries.map((entry) => entry.cost.pages)).toEqual([3, 1, 2]);
    expect(pageTotalOf(row)).toBe(6);
    expect(r.served.pages).toBe(6);
    expect(await reader(r)(request, INVESTIGATION, row.id)).toMatchObject({ ok: true, pages: 6 });
  });

  it('states none for a record a step\'s entry was left out of, and none for a cleared record', async () => {
    const r = realRig({ ...DEFAULT_RUN_LIMITS, references: 1 });
    const kept = await beginReal(r, async (handle) => {
      await handle.step('look', elementsOf());
      await handle.step('dig', elementsOf(2)).catch(() => undefined);
      return 'finished';
    });
    expect(kept).toMatchObject({ state: 'limit-reached', cause: 'record-size', recordCleared: false });
    expect(kept.entries).toHaveLength(1);
    expect(pageTotalOf(kept)).toBeUndefined();
    const answer = await reader(r)(request, INVESTIGATION, kept.id);
    expect(answer.ok).toBe(true);
    expect(answer).not.toHaveProperty('pages');
    const none = realRig({ ...DEFAULT_RUN_LIMITS, reads: 0 });
    const cleared = await beginReal(none, async (handle) => {
      await handle.step('look', elementsOf()).catch(() => undefined);
      return 'finished';
    });
    expect(cleared.recordCleared).toBe(true);
    expect(pageTotalOf(cleared)).toBeUndefined();
  });
});
