import { agentRunAuditDetailSchema, ExtensionRefusal, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import type { FailedStep } from '@neburyx/ee-assistant-agent';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentRuns, type AgentRunDeps, type RunPlan, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, HEARTBEAT_MS, type PlanDescriptor, type RunRow } from './model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'dig', producesLeads: false }] };
const requestOf = (): StartRequest => ({ principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink } as unknown as StartRequest);
const call = { callId: 'c1', name: 'a_tool', args: {} };
/** Longer than the bounded settlement a close gives the steps and the writes after them. */
const PAST_SETTLEMENT_MS = 5_000;

/** How the scripted step ends: it answers, fails after reads, or runs until the run's signal stops it; `audit-refused` is a step whose own event was not stored. */
type Ending = 'answers' | 'answers-failed' | 'fails' | 'until-stopped' | 'audit-refused';

interface World {
  readonly store: MemoryAgentRunStore;
  readonly durable: AuditEvent[];
  ending: Ending;
  /** Holds the entry append open until released, or rejects it. */
  append: 'ok' | 'rejects' | 'held';
  release?: () => void;
  progress: 'ok' | 'rejects' | 'held';
  /** The progress writes made after the first held one starts holding. */
  holdProgressFrom?: number;
  progressCalls: number;
  /** Every entry the store took, in order, whatever the retention rules later clear. */
  readonly appended: string[];
  readonly entries: unknown[];
  go?: () => void;
  /** Steps waiting on the run's signal in the dispatch. */
  dispatching: number;
  /** Every call the dispatch was given. */
  dispatched: number;
}

const world = (): World => ({ store: createMemoryAgentRunStore(), durable: [], ending: 'answers', append: 'ok', progress: 'ok', progressCalls: 0, appended: [], entries: [], dispatching: 0, dispatched: 0 });

const FAILED: Omit<FailedStep, 'stepId'> = { outcome: 'failed', entry: { tool: 'a_tool', kind: 'read', coverage: [], cost: { reads: 2, pages: 2, rows: 0, timeMs: 5 }, references: ['ref-a'] } };

function agentOf(w: World, limits = DEFAULT_RUN_LIMITS) {
  const sink = { record: async (event: AuditEvent) => void w.durable.push(event) } as unknown as AuditSink;
  const appendEntry = w.store.appendEntry.bind(w.store);
  const progress = w.store.progress.bind(w.store);
  const store: MemoryAgentRunStore = {
    ...w.store,
    appendEntry: (id, ownerId, entry) => {
      const take = (done: boolean): boolean => {
        if (done) {
          w.appended.push(entry.stepId);
          w.entries.push(entry);
        }
        return done;
      };
      if (w.append === 'rejects') return Promise.reject(new Error('store down'));
      if (w.append === 'held') return new Promise<boolean>((resolve) => (w.release = () => void appendEntry(id, ownerId, entry).then((done) => resolve(take(done)))));
      return appendEntry(id, ownerId, entry).then(take);
    },
    progress: (id, ownerId, usage, summary) => {
      w.progressCalls += 1;
      const holding = w.holdProgressFrom !== undefined && w.progressCalls >= w.holdProgressFrom;
      if (holding && w.progress === 'rejects') return Promise.reject(new Error('store down'));
      if (holding && w.progress === 'held') return new Promise<boolean>(() => undefined);
      return progress(id, ownerId, usage, summary);
    },
  };
  let steps = 0;
  let reads = 0;
  let failed: FailedStep | undefined;
  const deps: AgentRunDeps = {
    store,
    runEvents: rowEvidence(w.store),
    durable: () => sink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
    createDispatch: (context) => ({
      run: async () => {
        w.dispatched += 1;
        failed = undefined;
        steps += 1;
        const stepId = `step-${steps}`;
        if (w.ending === 'answers' || w.ending === 'answers-failed') {
          reads += 1;
          return { text: 't', stepId, outcome: w.ending === 'answers' ? ('ok' as const) : ('failed' as const), entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: { reads: 1, pages: 1, rows: 1, timeMs: 1 }, references: [`ref-${steps}`] } };
        }
        if (w.ending === 'audit-refused') throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
        reads += 2;
        if (w.ending === 'until-stopped') {
          w.dispatching += 1;
          try {
            const stop = AbortSignal.any([context.request.signal, context.deadline]);
            await new Promise<never>((_resolve, reject) => stop.addEventListener('abort', () => reject(stop.reason), { once: true }));
          } catch (stop) {
            failed = { stepId, ...FAILED, outcome: 'cancelled' };
            throw stop;
          }
        }
        failed = { stepId, ...FAILED };
        throw new Error('the tool broke');
      },
      counts: () => ({ steps, rows: 0, reads, reached: undefined }),
      takeFailedStep: () => {
        const taken = failed;
        failed = undefined;
        return taken;
      },
    }),
    limits,
    ownerId: 'owner-a',
  };
  return createAgentRuns(deps);
}

const rowOf = (w: World, id: string): RunRow => {
  const found = w.store.rows.get(id);
  if (found === undefined) throw new Error('no such run');
  return found;
};
const closedOf = (w: World) => w.durable.filter((event) => event.action === 'agent.run.closed').map((event) => agentRunAuditDetailSchema.parse((event.detail as { run: unknown }).run));
async function startOn(agent: ReturnType<typeof agentOf>, plan: RunPlan): Promise<string> {
  const started = await agent.start({ request: requestOf(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan });
  if (!started.ok) throw new Error(`start ${started.code}`);
  await vi.advanceTimersByTimeAsync(0);
  return started.runId;
}
/** Lets the plan's second step go and waits until it is running in the dispatch. */
async function secondStepRunning(w: World): Promise<void> {
  w.ending = 'until-stopped';
  for (let tries = 0; w.go === undefined && tries < 20; tries += 1) await vi.advanceTimersByTimeAsync(0);
  w.go?.();
  for (let tries = 0; w.dispatching === 0 && tries < 20; tries += 1) await vi.advanceTimersByTimeAsync(0);
  expect(w.dispatching).toBe(1);
}
const oneStep: RunPlan = async (run) => {
  await run.step('look', call).catch(() => undefined);
  return 'finished';
};
/** One step that answers, then a second once the test lets it go, and no end. */
const answerThenRun = (w: World): RunPlan => async (run) => {
  await run.step('look', call).catch(() => undefined);
  await new Promise<void>((resolve) => (w.go = resolve));
  await run.step('dig', call).catch(() => undefined);
  return new Promise<'finished'>(() => undefined);
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a step that ends in an error after it ran', () => {
  it('has its entry in the record once, by its step ID, with what it read, and counts in the usage and the closing event', async () => {
    const w = world();
    w.ending = 'fails';
    const id = await startOn(agentOf(w), oneStep);
    const row = rowOf(w, id);
    // the run has no result, so the retention rules clear its record once it ends; the store took the entry before that
    expect(row).toMatchObject({ state: 'failed', cause: 'dispatch-error', recordCleared: true });
    expect(w.appended).toEqual(['step-1']);
    expect(w.entries).toEqual([{ stepId: 'step-1', stepKey: 'look', tool: 'a_tool', kind: 'read', outcome: 'failed', coverage: [], cost: { reads: 2, pages: 2, rows: 0, timeMs: 5 }, references: ['ref-a'] }]);
    expect(row.usage).toMatchObject({ steps: 1, reads: 2 });
    expect(closedOf(w)).toHaveLength(1);
    expect(closedOf(w)[0]).toMatchObject({ steps: 1, refusedSteps: 0, cost: { reads: 2 } });
  });

  it('has no entry and ends the run failed with cause audit when its own event was not stored', async () => {
    const w = world();
    w.ending = 'audit-refused';
    const id = await startOn(agentOf(w), oneStep);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'audit' });
    expect(w.appended).toEqual([]);
  });

  it('ends limit-reached with record-size, and stores no entry, when the failed step would pass the record\'s bound', async () => {
    const w = world();
    w.ending = 'fails';
    const id = await startOn(agentOf(w, { ...DEFAULT_RUN_LIMITS, references: 0 }), oneStep);
    expect(rowOf(w, id)).toMatchObject({ state: 'limit-reached', cause: 'record-size' });
    expect(w.appended).toEqual([]);
  });

  it('ends failed with cause store, with no further step, when the append of its entry is rejected', async () => {
    const w = world();
    w.ending = 'fails';
    w.append = 'rejects';
    const id = await startOn(agentOf(w), oneStep);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'store' });
    expect(closedOf(w)).toHaveLength(1);
  });
});

describe('a step whose tool answered failed while the run went on', () => {
  it('turns the plan\'s found-nothing into finished, since the check did not complete, and the status says partial with the step failed', async () => {
    const w = world();
    const plan: RunPlan = async (run) => {
      await run.step('look', call);
      w.ending = 'answers-failed';
      await run.step('dig', call);
      return 'found-nothing';
    };
    const id = await startOn(agentOf(w), plan);
    const row = rowOf(w, id);
    expect(row.state).toBe('finished');
    expect(row.summary.map((entry) => entry.state)).toEqual(['done', 'failed']);
  });
});

describe('a step that answers', () => {
  it('ends the run failed with cause store when its append is rejected, and no further step reads', async () => {
    const w = world();
    w.append = 'rejects';
    const id = await startOn(agentOf(w), async (run) => {
      await run.step('look', call).catch(() => undefined);
      await run.step('dig', call).catch(() => undefined);
      return 'finished';
    });
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'store' });
    expect(w.dispatched).toBe(1);
  });
});

describe('a step a Cancel stops while it runs', () => {
  it('keeps the close waiting for the entry\'s append, then records the entry once and ends cancelled', async () => {
    const w = world();
    const agent = agentOf(w);
    const id = await startOn(agent, answerThenRun(w));
    await secondStepRunning(w);
    w.append = 'held';
    const cancelling = agent.cancel(id);
    await vi.advanceTimersByTimeAsync(100);
    // the close is held by the append: nothing of the close is claimed and the record still holds only the earlier step
    expect(rowOf(w, id)).toMatchObject({ state: 'running', closing: undefined });
    expect(w.appended).toEqual(['step-1']);
    w.release?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(await cancelling).toBe('cancelled');
    const row = rowOf(w, id);
    expect(row).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(w.appended).toEqual(['step-1', 'step-2']);
    expect(row.recordCleared ? [] : row.entries.map((entry) => entry.stepId)).toEqual(row.recordCleared ? [] : ['step-1', 'step-2']);
    expect(closedOf(w)).toHaveLength(1);
    expect(closedOf(w)[0]).toMatchObject({ steps: 2, cost: { reads: 3 } });
  });

  it('records the entry of a step the run\'s time stops, and ends limit-reached with cause time', async () => {
    const w = world();
    const agent = agentOf(w, { ...DEFAULT_RUN_LIMITS, timeMs: 1_000 });
    const id = await startOn(agent, answerThenRun(w));
    await secondStepRunning(w);
    for (let spent = 0; spent < 3 && rowOf(w, id).state === 'running'; spent += 1) {
      w.store.advance(HEARTBEAT_MS);
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    }
    expect(rowOf(w, id)).toMatchObject({ state: 'limit-reached', cause: 'time' });
    expect(w.appended).toEqual(['step-1', 'step-2']);
    expect(closedOf(w)[0]).toMatchObject({ steps: 2 });
  });

  it('ends failed with cause store, in place of the cancel, when the append is rejected during the close', async () => {
    const w = world();
    const agent = agentOf(w);
    const id = await startOn(agent, answerThenRun(w));
    await secondStepRunning(w);
    w.append = 'rejects';
    await agent.cancel(id);
    await vi.advanceTimersByTimeAsync(0);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'store' });
    expect(w.appended).toEqual(['step-1']);
    expect(closedOf(w)).toHaveLength(1);
    expect(closedOf(w)[0]).toMatchObject({ state: 'failed', cause: 'store' });
  });

  it('ends failed with cause store, never audit, when the append is still pending at the settlement bound, and the store refuses that append once the run is closed', async () => {
    const w = world();
    const agent = agentOf(w);
    const id = await startOn(agent, answerThenRun(w));
    await secondStepRunning(w);
    w.append = 'held';
    void agent.cancel(id);
    await vi.advanceTimersByTimeAsync(PAST_SETTLEMENT_MS);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'store' });
    expect(closedOf(w)).toHaveLength(1);
    w.release?.();
    await vi.advanceTimersByTimeAsync(0);
    expect(w.appended).toEqual(['step-1']);
    expect(await w.store.appendEntry(id, 'owner-a', { stepId: 'late', tool: 'a_tool', outcome: 'failed', coverage: [], cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 }, references: [] })).toBe(false);
  });

  it('ends failed with cause store when the usage write after a stored entry is rejected or stalls during the close', async () => {
    for (const progress of ['rejects', 'held'] as const) {
      const w = world();
      const agent = agentOf(w);
      const id = await startOn(agent, answerThenRun(w));
      await secondStepRunning(w);
      w.progress = progress;
      w.holdProgressFrom = w.progressCalls + 1;
      void agent.cancel(id);
      await vi.advanceTimersByTimeAsync(PAST_SETTLEMENT_MS);
      expect(rowOf(w, id), progress).toMatchObject({ state: 'failed', cause: 'store' });
      expect(w.appended, progress).toEqual(['step-1', 'step-2']);
      expect(closedOf(w), progress).toHaveLength(1);
    }
  });
});
