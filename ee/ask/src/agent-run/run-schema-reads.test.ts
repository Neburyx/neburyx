import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { runTraceOf } from './audit-reader.js';
import { createAgentRuns, type AgentRunDeps, type RunPlan, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, type PlanDescriptor } from './model.js';
import { createMemoryAgentRunStore, type AgentRunStore } from './run-store.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const DESCRIPTOR: PlanDescriptor = {
  version: 'plan.1',
  steps: [
    { key: 'look', producesLeads: false },
    { key: 'dig', producesLeads: false },
  ],
};
const call = { callId: 'c1', name: 'a_tool', args: {} };

/** A count of the schema reads of one trace as the application keeps it: it counts until it is released. */
function fakeCount(says: 'counts' | 'cannot say' = 'counts') {
  let value = 0;
  let released = false;
  return {
    count: () => (says === 'counts' ? value : undefined),
    release: () => void (released = true),
    schemaRead: () => void (released ? undefined : (value += 1)),
    released: () => released,
  };
}
type FakeCount = ReturnType<typeof fakeCount>;

function setup(options: { readonly count?: FakeCount; readonly store?: AgentRunStore; readonly dispatchFails?: boolean; readonly hang?: Promise<void> } = {}) {
  const durable: AuditEvent[] = [];
  const traces: string[] = [];
  const sink = { record: async (event: AuditEvent) => void durable.push(event) } as unknown as AuditSink;
  let stepIds = 0;
  const count = options.count;
  const runs = createAgentRuns({
    store: options.store ?? createMemoryAgentRunStore(),
    durable: () => sink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
    createDispatch: () => {
      if (options.dispatchFails === true) throw new Error('no dispatch');
      return {
        run: async () => {
          stepIds += 1;
          count?.schemaRead();
          if (stepIds === 2 && options.hang !== undefined) {
            await options.hang;
            count?.schemaRead();
          }
          return {
            text: 'ok',
            stepId: `s${stepIds}`,
            outcome: 'ok' as const,
            entry: { tool: 'a_tool', kind: 'read' as const, coverage: [], cost: { reads: 1, pages: 0, rows: 0, timeMs: 0 }, references: [] },
          };
        },
        counts: () => ({ steps: stepIds, rows: 0, reads: stepIds, reached: undefined }),
        takeFailedStep: () => undefined,
      };
    },
    limits: DEFAULT_RUN_LIMITS,
    runEvents: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }),
  } satisfies AgentRunDeps);
  const request = {
    principalId: PERSON,
    principalRole: 'investigator',
    previewOn: true,
    traceId: 't',
    audit: sink,
    ...(count === undefined ? {} : { schemaReadsFor: (trace: string) => (traces.push(trace), count) }),
  } as unknown as StartRequest;
  const start = (plan: RunPlan) => runs.start({ request, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan });
  const closedCost = () => durable.filter((event) => event.action === 'agent.run.closed').map((event) => (event.detail as { run: { cost: unknown } }).run.cost);
  return { runs, start, durable, traces, closedCost };
}

const twoSteps: RunPlan = async (run) => {
  await run.step('look', call);
  await run.step('dig', call);
  return 'finished';
};

afterEach(() => {
  vi.useRealTimers();
});

describe('the schema reads on the closing event of a run', () => {
  it('are the exact count of the run trace, taken before any read and released at the end', async () => {
    const count = fakeCount();
    const rig = setup({ count });
    const started = await rig.start(twoSteps);
    if (!started.ok) throw new Error('the run starts');
    await started.settled;
    expect(rig.traces).toEqual([runTraceOf(started.runId)]);
    expect(rig.closedCost()).toEqual([{ reads: 2, rows: 0, timeMs: expect.any(Number), modelCalls: 0, schemaReads: { quality: 'exact', value: 2 } }]);
    expect(count.released()).toBe(true);
  });

  it('are unknown, never 0, when the application gives no count or its count cannot say', async () => {
    for (const count of [undefined, fakeCount('cannot say')]) {
      const rig = setup(count === undefined ? {} : { count });
      const started = await rig.start(twoSteps);
      if (!started.ok) throw new Error('the run starts');
      await started.settled;
      expect(rig.closedCost()).toMatchObject([{ schemaReads: { quality: 'unknown' } }]);
    }
  });

  it('are an exact 0 for a run that ended before it read anything, and the count is released', async () => {
    for (const vanished of [false, true]) {
      const memory = createMemoryAgentRunStore();
      const count = fakeCount();
      const store = Object.assign(Object.create(memory) as AgentRunStore, { release: async () => false, get: async (id: string) => (vanished ? undefined : memory.get(id)) });
      const rig = setup({ count, store });
      expect((await rig.start(twoSteps)).ok).toBe(false);
      expect(rig.closedCost()).toMatchObject([{ schemaReads: { quality: 'exact', value: 0 } }]);
      expect(count.released()).toBe(true);
    }
  });

  it('are counted and released for a run whose dispatch could not be built', async () => {
    const count = fakeCount();
    const rig = setup({ count, dispatchFails: true });
    expect(await rig.start(twoSteps)).toEqual({ ok: false, code: 'NOT_AVAILABLE' });
    expect(rig.closedCost()).toMatchObject([{ schemaReads: { quality: 'exact', value: 0 } }]);
    await vi.waitFor(() => expect(count.released()).toBe(true));
  });

  it('are released for a run whose start could not be stored, which has no closing event', async () => {
    const count = fakeCount();
    const memory = createMemoryAgentRunStore();
    const rig = setup({ count, store: memory });
    const sink = { record: async () => Promise.reject(new Error('down')) };
    const runs = createAgentRuns({
      store: memory,
      durable: () => sink as unknown as AuditSink,
      queue: () => undefined,
      resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
      createDispatch: () => {
        throw new Error('not reached');
      },
      limits: DEFAULT_RUN_LIMITS,
      runEvents: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }),
    });
    const request = { principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: sink, schemaReadsFor: () => count } as unknown as StartRequest;
    expect(await runs.start({ request, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: twoSteps })).toEqual({ ok: false, code: 'AUDIT_UNAVAILABLE' });
    expect(rig.closedCost()).toEqual([]);
    expect(count.released()).toBe(true);
  });

  it('do not count a schema read of a step that outlived the close: the count is the one settled before the closing event', async () => {
    vi.useFakeTimers();
    const count = fakeCount();
    let finishLate = (): void => undefined;
    const late = new Promise<void>((resolve) => (finishLate = resolve));
    const rig = setup({ count, hang: late });
    const started = await rig.start(twoSteps);
    if (!started.ok) throw new Error('the run starts');
    await vi.advanceTimersByTimeAsync(10);
    expect(count.count()).toBe(2);
    const cancelling = rig.runs.cancel(started.runId);
    await vi.advanceTimersByTimeAsync(5_000);
    await cancelling;
    expect(rig.closedCost()).toMatchObject([{ schemaReads: { quality: 'exact', value: 2 } }]);
    finishLate();
    await vi.advanceTimersByTimeAsync(10);
    expect(count.count()).toBe(2);
    expect(count.released()).toBe(true);
  });
});
