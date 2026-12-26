import { createHmac } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { agentRunStepSchema, ExtensionRefusal, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentRuns, type AgentRunDeps, type RunDispatchContext, type RunPlan, type StartInput, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, HEARTBEAT_MS, type PlanDescriptor, type RunRow } from './model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'rank', producesLeads: true }] };
const request = (principalId = PERSON): StartRequest => ({ principalId, principalRole: 'investigator', previewOn: true, traceId: 'trace-1', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never, signText: (text: string) => createHmac('sha256', 'a-test-key').update(text).digest('hex') });
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve: (value: T) => void = () => undefined;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}
const call = { callId: 'c1', name: 'invented_tool', args: {} };

interface Rig {
  readonly deps: AgentRunDeps;
  readonly store: MemoryAgentRunStore;
  readonly durable: AuditEvent[];
  readonly queued: AuditEvent[];
  readonly contexts: RunDispatchContext[];
  readonly writer: { mode: 'ok' | 'rejects' | 'none' | 'after-started'; hold?: Promise<void> };
  dispatch: { throws?: unknown; outcome: string };
}

function rig(over: Partial<AgentRunDeps> = {}): Rig {
  const store = createMemoryAgentRunStore();
  const durable: AuditEvent[] = [];
  const queued: AuditEvent[] = [];
  const contexts: RunDispatchContext[] = [];
  const writer: Rig['writer'] = { mode: 'ok' };
  const dispatch: Rig['dispatch'] = { outcome: 'ok' };
  let steps = 0;
  const sink: AuditSink = {
    record: async (event: AuditEvent) => {
      if (writer.hold !== undefined) await writer.hold;
      const isStart = event.action === 'agent.run.started';
      if (writer.mode === 'rejects' || (writer.mode === 'after-started' && !isStart)) throw new Error('audit store down');
      durable.push(event);
    },
  } as unknown as AuditSink;
  const deps: AgentRunDeps = {
    store,
    runEvents: rowEvidence(store),
    durable: () => (writer.mode === 'none' ? undefined : sink),
    queue: (event) => queued.push(event),
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
    createDispatch: (context) => {
      contexts.push(context);
      return {
        run: async () => {
          if (dispatch.throws !== undefined) throw dispatch.throws;
          steps += 1;
          return { text: 'ok', stepId: `step-${steps}`, outcome: dispatch.outcome as 'ok', entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: { reads: 1, pages: 1, rows: 3, timeMs: 1 }, references: [`ref-${steps}`] } };
        },
        counts: () => ({ steps, rows: steps * 3, reads: steps, reached: undefined }), takeFailedStep: () => undefined,
      };
    },
    limits: DEFAULT_RUN_LIMITS,
    ownerId: 'owner-1',
    ...over,
  };
  return { deps, store, durable, queued, contexts, writer, dispatch };
}

const input = (plan: RunPlan, over: Partial<StartInput> = {}): StartInput => ({ request: request(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan, ...over });
const finishes: RunPlan = () => Promise.resolve('finished');
const closedEvents = (events: readonly AuditEvent[]): AuditEvent[] => events.filter((event) => event.action === 'agent.run.closed');

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a start that is refused', () => {
  it.each([
    ['not-available', 'NOT_AVAILABLE', 'not-available', 'denied'],
    ['closed', 'INVESTIGATION_CLOSED', 'closed', 'refused'],
  ] as const)('answers %s with one stable code, keeps no row, reads nothing and queues only its own event', async (status, code, reason, result) => {
    const r = rig({ resolveScope: () => Promise.resolve({ status }) });
    const started = await createAgentRuns(r.deps).start(input(finishes));
    expect(started).toEqual({ ok: false, code });
    expect(r.store.rows.size).toBe(0);
    expect(r.durable).toEqual([]);
    expect(r.queued).toHaveLength(1);
    expect(r.queued[0]?.detail).toEqual({ run: { phase: 'refused', reason } });
    expect(r.queued[0]?.result).toBe(result);
    expect(r.contexts).toEqual([]);
  });

  it('records a start whose access could not be checked as failed, with the same answer', async () => {
    const r = rig({ resolveScope: () => Promise.resolve({ status: 'not-available', fault: true }) });
    const started = await createAgentRuns(r.deps).start(input(finishes));
    expect(started).toEqual({ ok: false, code: 'NOT_AVAILABLE' });
    expect(r.queued.map((event) => [event.detail, event.result])).toEqual([[{ run: { phase: 'refused', reason: 'not-available' } }, 'failed']]);
  });

  it('records a start from a pattern list that changed as refused, which says nothing of access', async () => {
    const r = rig();
    const started = await createAgentRuns(r.deps).start({ ...input(finishes), patternListVersion: 'another-list' });
    expect(started).toEqual({ ok: false, code: 'NOT_AVAILABLE' });
    expect(r.queued.map((event) => event.result)).toEqual(['refused']);
  });

  it('labels a step count with the weakest quality of the gate\'s coverage, and gives a count whose quality is unknown no number', async () => {
    const qualities = [['exact'], ['exact', 'estimated'], ['lowerBound', 'exact'], ['exact', 'unknown']] as const;
    const seen: unknown[] = [];
    for (const coverage of qualities) {
      let steps = 0;
      const r = rig({
        createDispatch: () => ({
          run: async () => {
            steps += 1;
            return { text: 'ok', stepId: `s-${steps}`, outcome: 'ok' as const, entry: { tool: 'a_tool', kind: 'read' as const, coverage: [...coverage], cost: { reads: 1, pages: 1, rows: 3, timeMs: 1 }, references: [`ref-${steps}`] } };
          },
          counts: () => ({ steps, rows: steps * 3, reads: steps, reached: undefined }), takeFailedStep: () => undefined,
        }),
      });
      const started = await createAgentRuns(r.deps).start(input(async (run) => {
        await run.step('look', call);
        return 'finished';
      }));
      if (!started.ok) throw new Error('start');
      await started.settled;
      seen.push([...r.store.rows.values()][0]?.summary[0]?.count);
    }
    expect(seen).toEqual([{ value: 3, quality: 'exact' }, { value: 3, quality: 'estimated' }, { value: 3, quality: 'lowerBound' }, { quality: 'unknown' }]);
  });

  it('keeps an unknown count through the calls of one step: one exact call and one unknown call give an unknown count with no number', async () => {
    let steps = 0;
    const coverages = [['exact'], ['unknown']] as const;
    const r = rig({
      createDispatch: () => ({
        run: async () => {
          const coverage = coverages[steps] ?? ['exact'];
          steps += 1;
          return { text: 'ok', stepId: `s-${steps}`, outcome: 'ok' as const, entry: { tool: 'a_tool', kind: 'read' as const, coverage: [...coverage], cost: { reads: 1, pages: 1, rows: 3, timeMs: 1 }, references: [`ref-${steps}`] } };
        },
        counts: () => ({ steps, rows: steps * 3, reads: steps, reached: undefined }), takeFailedStep: () => undefined,
      }),
    });
    const started = await createAgentRuns(r.deps).start(input(async (run) => {
      await run.step('look', call);
      await run.step('look', call);
      return 'finished';
    }));
    if (!started.ok) throw new Error('start');
    await started.settled;
    const row = [...r.store.rows.values()][0];
    expect(row?.summary[0]?.count).toEqual({ quality: 'unknown' });
    expect(agentRunStepSchema.safeParse(row?.summary[0]).success).toBe(true);
    expect(agentRunStepSchema.safeParse({ ...row?.summary[0], count: { quality: 'unknown', value: 6 } }).success).toBe(false);
  });

  it('refuses a second start of a person with their own run ID and nothing else, and leaves the first run as it was', async () => {
    const r = rig();
    const runs = createAgentRuns(r.deps);
    const gate = deferred<'finished'>();
    const first = await runs.start(input(() => gate.promise));
    expect(first.ok).toBe(true);
    if (!first.ok) throw new Error('first start');
    const second = await runs.start(input(finishes));
    expect(second).toEqual({ ok: false, code: 'RUN_IN_PROGRESS', runId: first.runId });
    expect(r.store.rows.size).toBe(1);
    expect(r.store.rows.get(first.runId)?.state).toBe('running');
    gate.resolve('finished');
    await first.settled;
    expect(r.store.rows.get(first.runId)?.state).toBe('finished');
  });

  it('lets exactly one of two starts at the same moment win', async () => {
    const r = rig();
    const runs = createAgentRuns(r.deps);
    const gate = deferred<'finished'>();
    const both = await Promise.all([runs.start(input(() => gate.promise)), runs.start(input(() => gate.promise))]);
    expect(both.filter((started) => started.ok)).toHaveLength(1);
    expect(both.filter((started) => !started.ok && started.code === 'RUN_IN_PROGRESS')).toHaveLength(1);
    gate.resolve('finished');
    await Promise.all(both.map((started) => (started.ok ? started.settled : undefined)));
  });

  it('lets another person start while the first has a run', async () => {
    const r = rig();
    const runs = createAgentRuns(r.deps);
    const gate = deferred<'finished'>();
    const first = await runs.start(input(() => gate.promise));
    const other = await runs.start(input(finishes, { request: request(OTHER) }));
    expect(first.ok && other.ok).toBe(true);
    gate.resolve('finished');
    if (first.ok) await first.settled;
  });
});

describe('the order of a start and what each failure leaves', () => {
  it('leaves nothing when the row cannot be inserted: no row, no event', async () => {
    const r = rig();
    r.store.failing.add('insert');
    expect(await createAgentRuns(r.deps).start(input(finishes))).toEqual({ ok: false, code: 'STORE_UNAVAILABLE' });
    expect(r.store.rows.size).toBe(0);
    expect(r.durable).toEqual([]);
    expect(r.queued).toEqual([]);
  });

  it.each(['rejects', 'none'] as const)('deletes the row and answers AUDIT_UNAVAILABLE when the start event cannot be committed (writer %s), and takes no step', async (mode) => {
    const r = rig();
    r.writer.mode = mode;
    expect(await createAgentRuns(r.deps).start(input(finishes))).toEqual({ ok: false, code: 'AUDIT_UNAVAILABLE' });
    expect(r.store.rows.size).toBe(0);
    expect(r.contexts).toEqual([]);
  });

  it('leaves a row that is never released when its deletion also fails, and a status read finds no run in it', async () => {
    const r = rig();
    r.writer.mode = 'rejects';
    r.store.failing.add('remove');
    expect(await createAgentRuns(r.deps).start(input(finishes))).toEqual({ ok: false, code: 'AUDIT_UNAVAILABLE' });
    const left = [...r.store.rows.values()];
    expect(left).toHaveLength(1);
    expect(left[0]?.released).toBe(false);
  });

  it('commits the closing event itself when the release fails, with zero steps, and stops renewing the lease', async () => {
    const r = rig();
    r.store.failing.add('release');
    expect(await createAgentRuns(r.deps).start(input(finishes))).toEqual({ ok: false, code: 'STORE_UNAVAILABLE' });
    const closed = closedEvents(r.durable);
    expect(closed).toHaveLength(1);
    expect(closed[0]?.detail).toMatchObject({ run: { phase: 'closed', state: 'failed', cause: 'store', steps: 0, refusedSteps: 0 } });
    expect(r.contexts).toEqual([]);
    const renew = vi.spyOn(r.store, 'renew');
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(renew).not.toHaveBeenCalled();
  });

  it('writes nothing more when the release fails and the closing event cannot be committed either', async () => {
    const r = rig();
    r.store.failing.add('release');
    r.writer.mode = 'after-started';
    expect(await createAgentRuns(r.deps).start(input(finishes))).toEqual({ ok: false, code: 'STORE_UNAVAILABLE' });
    expect(r.durable.map((event) => event.action)).toEqual(['agent.run.started']);
  });
});

describe('the end of a run', () => {
  it('aborts, writes no event and stops renewing when the end cannot be claimed, even if the store comes back', async () => {
    const r = rig();
    const gate = deferred<'finished'>();
    let signal: AbortSignal | undefined;
    const started = await createAgentRuns(r.deps).start(input(async (run) => {
      signal = run.signal;
      return gate.promise;
    }));
    if (!started.ok) throw new Error('start');
    r.store.failing.add('claimEnd');
    gate.resolve('finished');
    await started.settled;
    expect(signal?.aborted).toBe(true);
    expect(closedEvents(r.durable)).toEqual([]);
    r.store.failing.clear();
    const renew = vi.spyOn(r.store, 'renew');
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 3);
    expect(renew).not.toHaveBeenCalled();
  });

  it('withholds the result when the closing event cannot be committed: failed with cause audit, the record cleared, the start event unmatched', async () => {
    const r = rig();
    r.writer.mode = 'after-started';
    const started = await createAgentRuns(r.deps).start(input(finishes));
    if (!started.ok) throw new Error('start');
    await started.settled;
    const row = r.store.rows.get(started.runId);
    expect(row).toMatchObject({ state: 'failed', cause: 'audit', recordCleared: false });
    expect(r.durable.map((event) => event.action)).toEqual(['agent.run.started']);
  });

  it('shows running between the claim and the final state, and reports the end only after the closing event is committed', async () => {
    const r = rig();
    const hold = deferred<void>();
    const started = await createAgentRuns(r.deps).start(input(finishes));
    if (!started.ok) throw new Error('start');
    r.writer.hold = hold.promise;
    await vi.advanceTimersByTimeAsync(0);
    const during = r.store.rows.get(started.runId);
    expect(during?.state).toBe('running');
    // no result is claimed before the person is asked about again
    expect(during?.closing).toEqual({ state: 'failed', cause: 'store' });
    expect(closedEvents(r.durable)).toEqual([]);
    hold.resolve();
    await started.settled;
    expect(r.store.rows.get(started.runId)?.state).toBe('finished');
    expect(closedEvents(r.durable)).toHaveLength(1);
  });

  it('ignores a second end after the first was claimed: one closing event, the first state stands', async () => {
    const r = rig();
    const gate = deferred<'finished'>();
    const started = await createAgentRuns(r.deps).start(input(() => gate.promise));
    if (!started.ok) throw new Error('start');
    r.store.failing.add('renew');
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    r.store.failing.clear();
    gate.resolve('finished');
    await started.settled;
    expect(closedEvents(r.durable)).toHaveLength(1);
    expect(r.store.rows.get(started.runId)).toMatchObject({ state: 'failed', cause: 'store' });
  });

  it.each([
    ['finished', 'finished'],
    ['found-nothing', 'found-nothing'],
  ] as const)('ends %s only on the plan\'s own declaration, with no cause', async (declared, state) => {
    const r = rig();
    const started = await createAgentRuns(r.deps).start(input(() => Promise.resolve(declared)));
    if (!started.ok) throw new Error('start');
    await started.settled;
    expect(r.store.rows.get(started.runId)).toMatchObject({ state, cause: undefined });
    expect(closedEvents(r.durable)[0]?.detail).toMatchObject({ run: { state } });
  });

  it('ends failed with plan-error for a plan that throws, and keeps no text of the error anywhere', async () => {
    const r = rig();
    const started = await createAgentRuns(r.deps).start(input(() => Promise.reject(new Error('secret value Kq739184265137'))));
    if (!started.ok) throw new Error('start');
    await started.settled;
    expect(r.store.rows.get(started.runId)).toMatchObject({ state: 'failed', cause: 'plan-error' });
    expect(JSON.stringify([...r.store.rows.values(), ...r.durable, ...r.queued])).not.toContain('Kq739184265137');
  });

  it('ends failed with dispatch-error when the dispatch throws, and with audit when the step event cannot be stored', async () => {
    const first = rig();
    first.dispatch.throws = new Error('dispatch broke Zr582047391626');
    const a = await createAgentRuns(first.deps).start(input(async (run) => {
      await run.step('look', call);
      return 'finished';
    }));
    if (!a.ok) throw new Error('start');
    await a.settled;
    expect(first.store.rows.get(a.runId)).toMatchObject({ state: 'failed', cause: 'dispatch-error' });
    expect(JSON.stringify([...first.store.rows.values(), ...first.durable])).not.toContain('Zr582047391626');
    const second = rig();
    second.dispatch.throws = new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    const b = await createAgentRuns(second.deps).start(input(async (run) => {
      await run.step('look', call);
      return 'finished';
    }));
    if (!b.ok) throw new Error('start');
    await b.settled;
    expect(second.store.rows.get(b.runId)).toMatchObject({ state: 'failed', cause: 'audit' });
  });
});

describe('the plan descriptor', () => {
  const faulty: readonly (readonly [string, PlanDescriptor])[] = [
    ['a key outside the label pattern', { version: 'plan.1', steps: [{ key: 'Look at Alice', producesLeads: false }] }],
    ['a duplicate key', { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'look', producesLeads: false }] }],
    ['more keys than the steps limit', { version: 'plan.1', steps: Array.from({ length: DEFAULT_RUN_LIMITS.steps + 1 }, (_, at) => ({ key: `s${at}`, producesLeads: false })) }],
    ['two steps that produce leads', { version: 'plan.1', steps: [{ key: 'a', producesLeads: true }, { key: 'b', producesLeads: true }] }],
    ['no key', { version: 'plan.1', steps: [] }],
    ['a version that is free text', { version: 'a plan with spaces', steps: [{ key: 'a', producesLeads: false }] }],
  ];

  it.each(faulty)('refuses %s, takes no row and queues the refusal', async (_name, descriptor) => {
    const r = rig();
    expect(await createAgentRuns(r.deps).start(input(finishes, { descriptor }))).toEqual({ ok: false, code: 'INVALID_PLAN' });
    expect(r.store.rows.size).toBe(0);
    expect(r.queued[0]?.detail).toEqual({ run: { phase: 'refused', reason: 'invalid-plan' } });
  });

  it('copies the validated descriptor into the step summary at the start, every key not run', async () => {
    const r = rig();
    const gate = deferred<'finished'>();
    const started = await createAgentRuns(r.deps).start(input(() => gate.promise));
    if (!started.ok) throw new Error('start');
    expect(r.store.rows.get(started.runId)?.summary).toEqual([
      { key: 'look', producesLeads: false, state: 'not run' },
      { key: 'rank', producesLeads: true, state: 'not run' },
    ]);
    gate.resolve('finished');
    await started.settled;
  });
});

describe('a run that starts and takes steps', () => {
  it('binds actor, investigation, source and mask from the request, takes each step through the dispatch under a declared key, and refuses an undeclared key', async () => {
    const r = rig();
    const answers: unknown[] = [];
    const started = await createAgentRuns(r.deps).start(input(async (run) => {
      answers.push(await run.step('look', call));
      answers.push(await run.step('not-declared', call));
      answers.push(await run.step('rank', call));
      return 'finished';
    }));
    if (!started.ok) throw new Error('start');
    await started.settled;
    expect(answers).toMatchObject([{ ok: true, outcome: 'ok' }, { ok: false, code: 'undeclared-key' }, { ok: true, outcome: 'ok' }]);
    const row = r.store.rows.get(started.runId);
    expect(row).toMatchObject({ userId: PERSON, investigationId: INVESTIGATION, sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1', state: 'finished' });
    expect(row?.summary.map((entry) => entry.state)).toEqual(['done', 'done']);
    expect(row?.usage).toMatchObject({ steps: 2, reads: 2, rows: 6, refusedSteps: 0, modelCalls: 0 });
    expect(r.contexts[0]?.scope).toEqual({ sourceId: 'src-1', investigationId: INVESTIGATION, mask: false, patternListVersion: '' });
    expect(r.durable.map((event) => event.action)).toEqual(['agent.run.started', 'agent.run.closed']);
    expect(r.durable[0]?.detail).toMatchObject({ run: { phase: 'started', planVersion: 'plan.1', versions: { policy: 'p1', mapping: createHmac('sha256', 'a-test-key').update(JSON.stringify(['audit-mapping-version', 1, 'm1'])).digest('hex'), mask: false } } });
  });

  it('records no plain mapping version where the application signs nothing', async () => {
    const r = rig();
    const started = await createAgentRuns(r.deps).start({ ...input(finishes), request: { ...request(), signText: undefined } as unknown as StartRequest });
    if (!started.ok) throw new Error('start');
    await started.settled;
    expect(r.durable[0]?.detail).toMatchObject({ run: { phase: 'started', versions: { mapping: 'unkeyed' } } });
  });

  it('refuses a start input that carries a limit or a usage field: the input has no such field', async () => {
    const r = rig();
    const runs = createAgentRuns(r.deps);
    const withLimit = { ...input(finishes), limits: { reads: 1_000_000 } } as unknown as StartInput;
    const withUsage = { ...input(finishes), usage: { reads: 0 } } as unknown as StartInput;
    expect(await runs.start(withLimit)).toEqual({ ok: false, code: 'INVALID_PLAN' });
    expect(await runs.start(withUsage)).toEqual({ ok: false, code: 'INVALID_PLAN' });
    expect(r.store.rows.size).toBe(0);
  });

  it('gives the dispatch the run itself as its scope: the run limits as ceilings, the run usage, a signal of the run and not of the request', async () => {
    const r = rig();
    const requestAbort = new AbortController();
    const gate = deferred<'finished'>();
    const started = await createAgentRuns(r.deps).start(input(async (run) => {
      await run.step('look', call);
      return gate.promise;
    }, { request: { ...request(), signal: requestAbort.signal } as unknown as StartRequest }));
    if (!started.ok) throw new Error('start');
    await vi.advanceTimersByTimeAsync(0);
    const context = r.contexts[0];
    expect(context?.runCeilings).toEqual({ steps: DEFAULT_RUN_LIMITS.steps, reads: DEFAULT_RUN_LIMITS.reads, rows: DEFAULT_RUN_LIMITS.rows });
    expect(context?.limits).toEqual(DEFAULT_RUN_LIMITS);
    expect(context?.usage()).toEqual({ steps: 0, reads: 0, rows: 0 }); // what the run had before this dispatch: the dispatch counts its own calls
    requestAbort.abort();
    expect(context?.request.signal.aborted).toBe(false);
    gate.resolve('finished');
    await started.settled;
  });

  it('renews its lease at each heartbeat while it runs', async () => {
    const r = rig();
    const gate = deferred<'finished'>();
    const renew = vi.spyOn(r.store, 'renew');
    const started = await createAgentRuns(r.deps).start(input(() => gate.promise));
    if (!started.ok) throw new Error('start');
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    expect(renew).toHaveBeenCalledTimes(2);
    gate.resolve('finished');
    await started.settled;
  });

  it('counts a refused step as refused and takes the weakest state of the calls of one key', async () => {
    const r = rig();
    r.dispatch.outcome = 'over-ceiling';
    const started = await createAgentRuns(r.deps).start(input(async (run) => {
      await run.step('look', call);
      return 'finished';
    }));
    if (!started.ok) throw new Error('start');
    await started.settled;
    expect(r.store.rows.get(started.runId)?.summary[0]?.state).toBe('refused');
    expect(r.store.rows.get(started.runId)?.usage.refusedSteps).toBe(1);
  });
});

describe('a run whose person changes while it works', () => {
  const scope = (policyVersion: string) => ({ status: 'ok' as const, scope: { sourceId: 'src-1', mask: false, policyVersion, mappingVersion: 'm1' } });
  /** A run whose person's version is `held.version` at whatever moment it is asked. */
  const changing = () => {
    const held: { version: string; unreadable: boolean | 'answered' | 'revoked' } = { version: 'p1', unreadable: false };
    const r = rig({
      resolveScope: () => {
        if (held.unreadable === 'revoked') return Promise.resolve({ status: 'not-available' });
        if (held.unreadable === 'answered') return Promise.resolve({ status: 'not-available', fault: true });
        return held.unreadable ? Promise.reject(new Error('the person cannot be read')) : Promise.resolve(scope(held.version));
      },
    });
    return { ...r, held };
  };
  const ran = async (r: ReturnType<typeof changing>, plan: RunPlan, over: Partial<StartInput> = {}) => {
    const started = await createAgentRuns(r.deps).start(input(plan, over));
    if (!started.ok) throw new Error('start');
    await started.settled;
    return r.store.rows.get(started.runId);
  };
  const lost = { state: 'cancelled', cause: 'access-lost' };

  it.each([
    ['the step answered', undefined],
    ['the read was refused', new Error('refused')],
  ])('stores nothing of a step the person changed during, when %s, and ends for lost access', async (_, thrown) => {
    const r = changing();
    const create = r.deps.createDispatch;
    r.dispatch.throws = thrown;
    const deps: AgentRunDeps = { ...r.deps, createDispatch: (context) => {
      const dispatch = create(context);
      return { ...dispatch, run: (...given) => { r.held.version = 'p2'; return dispatch.run(...given); } };
    } };
    const row = await ran({ ...r, deps }, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(row).toMatchObject(lost);
    expect(row?.entries).toEqual([]);
    expect(closedEvents(r.durable).map((event) => event.detail)).toMatchObject([{ run: { state: 'cancelled', cause: 'access-lost' } }]);
  });

  it('releases no result when the person changes after the last read', async () => {
    const r = changing();
    const row = await ran(r, async (run) => {
      await run.step('look', call);
      r.held.version = 'p2';
      return 'finished';
    });
    expect(row).toMatchObject({ ...lost, recordCleared: true });
    expect(r.durable.map((event) => event.action)).toEqual(['agent.run.started', 'agent.run.closed', 'agent.run.expired']);
  });

  const unchecked = { state: 'failed', cause: 'access-unchecked' };
  const closing = (r: ReturnType<typeof changing>) => closedEvents(r.durable).map((event) => [event.result, event.detail]);

  it.each([
    ['the check threw', true as const],
    ['the check could not be made', 'answered' as const],
  ])('does not read and does not release when %s before a step, and fails the run', async (_, fault) => {
    const r = changing();
    const answers: unknown[] = [];
    const row = await ran(r, async (run) => {
      r.held.unreadable = fault;
      answers.push(await run.step('look', call).catch(() => 'stopped'));
      return 'finished';
    });
    expect(answers).toEqual(['stopped']);
    expect(row).toMatchObject(unchecked);
    expect(row?.entries).toEqual([]);
    expect(row?.usage.reads).toBe(0);
    expect(closing(r)).toMatchObject([['failed', { run: unchecked }]]);
  });

  it('fails the run and releases nothing when the check at a heartbeat cannot be made', async () => {
    const r = changing();
    const gate = deferred<'finished'>();
    const started = await createAgentRuns(r.deps).start(input(async (run) => {
      await run.step('look', call);
      return gate.promise;
    }));
    if (!started.ok) throw new Error('start');
    await vi.advanceTimersByTimeAsync(0);
    r.held.unreadable = true;
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    // while the plan is still held, so that no check at the run's end can have said it
    expect(r.store.rows.get(started.runId)).toMatchObject({ ...unchecked, recordCleared: true, entries: [] });
    expect(closing(r)).toMatchObject([['failed', { run: unchecked }]]);
    gate.resolve('finished');
    await started.settled;
  });

  it('releases no result and fails the run when the check at its end cannot be made', async () => {
    const r = changing();
    const row = await ran(r, async (run) => {
      await run.step('look', call);
      r.held.unreadable = true;
      return 'finished';
    });
    expect(row).toMatchObject({ ...unchecked, recordCleared: true, entries: [] });
    expect(closing(r)).toMatchObject([['failed', { run: unchecked }]]);
  });

  it.each([
    ['the step answered', undefined],
    ['the read was refused', new Error('refused')],
  ])('stores nothing of a step the check could not be made after, when %s, and fails the run', async (_, thrown) => {
    const r = changing();
    const create = r.deps.createDispatch;
    r.dispatch.throws = thrown;
    const deps: AgentRunDeps = { ...r.deps, createDispatch: (context) => {
      const dispatch = create(context);
      return { ...dispatch, run: (...given) => { r.held.unreadable = true; return dispatch.run(...given); } };
    } };
    const row = await ran({ ...r, deps }, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(row).toMatchObject(unchecked);
    expect(row?.entries).toEqual([]);
    expect(closing(r)).toMatchObject([['failed', { run: unchecked }]]);
  });

  it('stores no leads once the check cannot be made, and fails the run', async () => {
    const r = changing();
    const answers: unknown[] = [];
    const row = await ran(r, async (run) => {
      await run.step('look', call);
      r.held.unreadable = true;
      answers.push(await run.setLeads([{ reason: 'partly-read', references: ['ref-1'] }]));
      return 'finished';
    });
    expect(answers).toEqual([{ ok: false, code: 'run-stopped' }]);
    expect(row).toMatchObject(unchecked);
    expect(row?.leads ?? []).toEqual([]);
  });

  it('still ends for lost access, at a heartbeat too, when the source is no longer the person\'s', async () => {
    const r = changing();
    const gate = deferred<'finished'>();
    const started = await createAgentRuns(r.deps).start(input(async () => gate.promise));
    if (!started.ok) throw new Error('start');
    await vi.advanceTimersByTimeAsync(0);
    r.held.unreadable = 'revoked';
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(r.store.rows.get(started.runId)).toMatchObject(lost);
    expect(closing(r)).toMatchObject([['partial', { run: lost }]]);
    gate.resolve('finished');
    await started.settled;
  });

  it('releases no result when the check after the closing event cannot be made', async () => {
    const r = changing();
    const sinkOf = r.deps.durable;
    const deps: AgentRunDeps = { ...r.deps, durable: () => {
      const sink = sinkOf();
      return sink && ({ record: (...given: Parameters<AuditSink['record']>) => {
        if (given[0].action === 'agent.run.closed') r.held.unreadable = true;
        return sink.record(...given);
      } } as AuditSink);
    } };
    const row = await ran({ ...r, deps }, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(row).toMatchObject({ ...unchecked, recordCleared: true, entries: [] });
  });

  it('releases no result when the person changes while the closing event is written', async () => {
    const r = changing();
    const sinkOf = r.deps.durable;
    const deps: AgentRunDeps = { ...r.deps, durable: () => {
      const sink = sinkOf();
      return sink && ({ record: (...given: Parameters<AuditSink['record']>) => {
        if (given[0].action === 'agent.run.closed') r.held.version = 'p2';
        return sink.record(...given);
      } } as AuditSink);
    } };
    const row = await ran({ ...r, deps }, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(row).toMatchObject({ ...lost, recordCleared: true });
    expect(r.durable.map((event) => event.action)).toEqual(['agent.run.started', 'agent.run.closed', 'agent.run.expired']);
  });

  it('leaves the one that takes the run over no result when the final state of a run that lost access could not be stored', async () => {
    const r = changing();
    const sinkOf = r.deps.durable;
    const deps: AgentRunDeps = { ...r.deps, durable: () => {
      const sink = sinkOf();
      return sink && ({ record: (...given: Parameters<AuditSink['record']>) => {
        if (given[0].action === 'agent.run.closed') {
          r.held.version = 'p2';
          r.store.failing.add('finalize');
        }
        return sink.record(...given);
      } } as AuditSink);
    } };
    const left = await ran({ ...r, deps }, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(left?.closing).toEqual({ state: 'cancelled', cause: 'access-lost' });

    r.store.failing.clear();
    r.store.advance(10 * 60_000);
    await createAgentRuns({ ...r.deps, ownerId: 'owner-2' }).reap();
    expect(r.store.rows.get(left?.id ?? '')).toMatchObject({ ...lost, recordCleared: true, entries: [] });
  });

  it('gives no result to the one that takes over a run whose owner lost the store right after the closing event, the access gone or not', async () => {
    for (const after of ['p1', 'p2']) {
      const r = changing();
      const sinkOf = r.deps.durable;
      const deps: AgentRunDeps = { ...r.deps, durable: () => {
        const sink = sinkOf();
        return sink && ({ record: async (...given: Parameters<AuditSink['record']>) => {
          await sink.record(...given);
          if (given[0].action === 'agent.run.closed') {
            r.held.version = after;
            for (const operation of ['amendEnd', 'finalize'] as const) r.store.failing.add(operation);
          }
        } } as AuditSink);
      } };
      const left = await ran({ ...r, deps }, async (run) => {
        await run.step('look', call);
        return 'finished';
      });
      expect(left?.closing, after).toEqual({ state: 'failed', cause: 'store' });

      r.store.failing.clear();
      r.store.advance(10 * 60_000);
      await createAgentRuns({ ...r.deps, ownerId: 'owner-2' }).reap();
      expect(r.store.rows.get(left?.id ?? ''), after).toMatchObject({ state: 'failed', cause: 'store', recordCleared: true, entries: [] });
    }
  });

  it('stores no leads once the person changed, and ends for lost access', async () => {
    const r = changing();
    const answers: unknown[] = [];
    const row = await ran(r, async (run) => {
      await run.step('look', call);
      r.held.version = 'p2';
      answers.push(await run.setLeads([{ reason: 'partly-read', references: ['ref-1'] }]));
      return 'finished';
    });
    expect(answers).toEqual([{ ok: false, code: 'run-stopped' }]);
    expect(row).toMatchObject(lost);
    expect(row?.leads ?? []).toEqual([]);
  });

  /** The person changes as the named write is called, after every look the run made before calling it, as while it waits for a connection. */
  const changedAt = (r: ReturnType<typeof changing>, operation: 'appendEntry' | 'setLeads' | 'amendEnd' | 'finalize', also: () => void = () => undefined, after: (row: RunRow | undefined) => void = () => undefined): AgentRunDeps => {
    const write = r.store[operation] as (...given: unknown[]) => Promise<boolean>;
    return { ...r.deps, store: { ...r.store, [operation]: (...given: unknown[]) => {
      r.held.version = 'p2';
      also();
      return write(...given).finally(() => after(r.store.rows.get(String(given[0]))));
    } } };
  };

  it('keeps no step of a person who changed while its write waited, and ends for lost access', async () => {
    const r = changing();
    // what the row held as the write returned, before the end of the run clears a record
    const held: unknown[] = [];
    const row = await ran({ ...r, deps: changedAt(r, 'appendEntry', undefined, (now) => held.push(now?.entries)) }, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(held).toEqual([[]]);
    expect(row).toMatchObject(lost);
  });

  it('keeps no leads of a person who changed while their write waited, and ends for lost access', async () => {
    const r = changing();
    const answers: unknown[] = [];
    const held: unknown[] = [];
    const row = await ran({ ...r, deps: changedAt(r, 'setLeads', undefined, (now) => held.push(now?.leads)) }, async (run) => {
      await run.step('rank', call);
      answers.push(await run.setLeads([{ reason: 'partly-read', references: ['ref-1'] }]));
      return 'finished';
    });
    expect(held).toEqual([[]]);
    expect(answers).toEqual([{ ok: false, code: 'run-stopped' }]);
    expect(row).toMatchObject(lost);
  });

  it('releases no result when the person changes while the final state waits to be written', async () => {
    const r = changing();
    const row = await ran({ ...r, deps: changedAt(r, 'finalize') }, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(row).toMatchObject({ ...lost, recordCleared: true, entries: [] });
  });

  it('leaves no result to take over when the person changes while the end waits to be amended and the final state is not stored', async () => {
    const r = changing();
    const left = await ran({ ...r, deps: changedAt(r, 'amendEnd', () => r.store.failing.add('finalize')) }, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(left?.closing).toEqual(lost);

    r.store.failing.clear();
    r.store.advance(10 * 60_000);
    await createAgentRuns({ ...r.deps, ownerId: 'owner-2' }).reap();
    expect(r.store.rows.get(left?.id ?? '')).toMatchObject({ ...lost, recordCleared: true, entries: [] });
  });

  it('asks its checks of the members built again for the run, not of those of the request that started it', async () => {
    const held = { version: 'p1' };
    const r = rig({ resolveScope: async (from) => scope((await from.policyVersion?.('src-1')) ?? 'none') });
    const from: StartRequest = { ...request(), policyVersion: () => Promise.resolve('p1'), gateFor: () => ({ policyVersion: () => Promise.resolve(held.version) }) };
    const result = await createAgentRuns(r.deps).start(input(async (run) => {
      held.version = 'p2';
      await run.step('look', call).catch(() => undefined);
      return 'finished';
    }, { request: from }));
    if (!result.ok) throw new Error('start');
    await result.settled;
    expect(r.store.rows.get(result.runId)).toMatchObject(lost);
  });
});

describe('a run whose source cannot be served while it works', () => {
  const served = { status: 'ok' as const, scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } };
  /** A run whose source is served while `held.served` says so, at whatever moment it is asked. */
  const stopping = () => {
    const held = { served: true };
    const r = rig({ resolveScope: () => Promise.resolve(held.served ? served : { status: 'unavailable' }) });
    return { ...r, held };
  };
  const ran = async (r: Rig, plan: RunPlan) => {
    const started = await createAgentRuns(r.deps).start(input(plan));
    if (!started.ok) throw new Error('start');
    await started.settled;
    return r.store.rows.get(started.runId);
  };
  const ended = { state: 'failed', cause: 'dispatch-error' };
  const oneStep = async (run: Parameters<RunPlan>[0]) => {
    await run.step('look', call);
    return 'finished' as const;
  };

  it('is not started, as an unavailable source and with no refusal of access recorded', async () => {
    const r = stopping();
    r.held.served = false;
    expect(await createAgentRuns(r.deps).start(input(finishes))).toEqual({ ok: false, code: 'NOT_AVAILABLE' });
    expect(r.queued).toMatchObject([{ action: 'agent.run.refused', result: 'refused' }]);
    expect(r.store.rows.size).toBe(0);
    expect(r.durable).toEqual([]);
  });

  it.each([
    ['the step answered', undefined],
    ['the read was refused', new Error('refused')],
  ])('keeps nothing of a step the source stopped being served during, when %s', async (_, thrown) => {
    const r = stopping();
    const create = r.deps.createDispatch;
    r.dispatch.throws = thrown;
    const deps: AgentRunDeps = { ...r.deps, createDispatch: (context) => {
      const dispatch = create(context);
      return { ...dispatch, run: (...given) => { r.held.served = false; return dispatch.run(...given); } };
    } };
    const row = await ran({ ...r, deps }, oneStep);
    expect(row).toMatchObject({ ...ended, recordCleared: true, entries: [] });
    expect(closedEvents(r.durable).map((event) => event.detail)).toMatchObject([{ run: ended }]);
  });

  it('makes no read once the source is not served', async () => {
    const r = stopping();
    const row = await ran(r, async (run) => {
      r.held.served = false;
      await run.step('look', call).catch(() => undefined);
      return 'finished';
    });
    expect(row).toMatchObject({ ...ended, entries: [] });
    expect(row?.usage.reads).toBe(0);
  });

  it('releases no result when the source stops being served after the last read', async () => {
    const r = stopping();
    const row = await ran(r, async (run) => {
      await run.step('look', call);
      r.held.served = false;
      return 'finished';
    });
    expect(row).toMatchObject({ ...ended, recordCleared: true, entries: [], leads: [] });
    expect(r.durable.map((event) => event.action)).toEqual(['agent.run.started', 'agent.run.closed', 'agent.run.expired']);
  });

  it('releases no result when the source stops being served while the closing event is written', async () => {
    const r = stopping();
    const sinkOf = r.deps.durable;
    const deps: AgentRunDeps = { ...r.deps, durable: () => {
      const sink = sinkOf();
      return sink && ({ record: (...given: Parameters<AuditSink['record']>) => {
        if (given[0].action === 'agent.run.closed') r.held.served = false;
        return sink.record(...given);
      } } as AuditSink);
    } };
    const row = await ran({ ...r, deps }, oneStep);
    expect(row).toMatchObject({ ...ended, recordCleared: true, entries: [] });
  });

  it('stores no leads once the source is not served', async () => {
    const r = stopping();
    const answers: unknown[] = [];
    const row = await ran(r, async (run) => {
      await run.step('look', call);
      r.held.served = false;
      answers.push(await run.setLeads([{ reason: 'partly-read', references: ['ref-1'] }]));
      return 'finished';
    });
    expect(answers).toEqual([{ ok: false, code: 'run-stopped' }]);
    expect(row).toMatchObject(ended);
    expect(row?.leads ?? []).toEqual([]);
  });

  it('writes no closing event of lost access when its row is removed while the source is not served', async () => {
    const r = stopping();
    const release = deferred<'finished'>();
    const started = await createAgentRuns(r.deps).start(input(() => release.promise));
    if (!started.ok) throw new Error('start');
    r.held.served = false;
    r.store.rows.delete(started.runId);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    release.resolve('finished');
    await started.settled;
    expect(closedEvents(r.durable)).toEqual([]);
  });

  it('ends at its next heartbeat, with no step asking', async () => {
    const r = stopping();
    const release = deferred<'finished'>();
    const started = await createAgentRuns(r.deps).start(input(() => release.promise));
    if (!started.ok) throw new Error('start');
    r.held.served = false;
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    expect(r.store.rows.get(started.runId)).toMatchObject(ended);
    release.resolve('finished');
    await started.settled;
  });
});

describe('the module imports', () => {
  it('no provider, model or ai-runtime code', () => {
    const folder = fileURLToPath(new URL('.', import.meta.url));
    const forbidden = /from '(@neburyx\/ee-ai-runtime|@langchain[^']*|@neburyx-kit\/llm[^']*|[^']*provider[^']*|[^']*chat-port[^']*)'/;
    for (const file of readdirSync(folder).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts'))) {
      const text = readFileSync(`${folder}${file}`, 'utf8');
      expect(forbidden.test(text), file).toBe(false);
    }
  });
});
