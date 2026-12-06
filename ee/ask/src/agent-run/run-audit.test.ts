import { agentRunAuditDetailSchema, parseAuditDetail, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { ELEMENT, hostRig, node, reading } from '../../../assistant-agent/src/testing/host-rig.js';
import type { HostTool } from '@neburyx/ee-assistant-agent';
import { z } from 'zod';
import { runTraceOf, type RunAuditReader } from './audit-reader.js';
import { createAgentRuns, type RunPlan, type StartRequest } from './lifecycle.js';
import { DEFAULT_WAIT_EXPIRY_MS } from './settings.js';
import { AUDIT_WRITE_TIMEOUT_MS, DEFAULT_RUN_LIMITS, HEARTBEAT_MS, LEASE_MS, type PlanDescriptor, type RunLimits } from './model.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { statusOf } from './status.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const SECRET_VALUE = 'SECRET-VALUE-4471';
const SECRET_TITLE = 'SECRET-TITLE-9920';
const PLAN_TEXT = 'PLAN-TEXT-5513';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'dig', producesLeads: false }, { key: 'rank', producesLeads: true }] };
const requestOf = (): StartRequest => ({ principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink } as unknown as StartRequest);
const read = (args: Record<string, unknown> = { entities: [ELEMENT], relationships: [] }) => ({ callId: PLAN_TEXT, name: 'get_elements', args });
const hold = new Promise<'finished'>(() => undefined);

interface World {
  readonly store: MemoryAgentRunStore;
  readonly lifecycle: AuditEvent[];
  readonly queued: AuditEvent[];
  readonly rigs: ReturnType<typeof hostRig>[];
  readonly stepLog: AuditEvent[];
  readonly times: Map<AuditEvent, number>;
  rig: { sourceReadable?: () => Promise<void>; reading?: () => Promise<ReturnType<typeof reading>> | ReturnType<typeof reading>; writer: 'ok' | 'rejects' | 'hangs' | 'late-reject'; hang: boolean; gate?: Promise<void> };
}
const world = (): World => ({ store: createMemoryAgentRunStore(), lifecycle: [], queued: [], rigs: [], stepLog: [], times: new Map(), rig: { writer: 'ok', hang: false } });

/** The audit as the store would read it by run ID: the events of the run by their trace, the steps' included (the dispatch is given the run's own trace). */
const auditOf =
  (w: World): RunAuditReader =>
  async (runId) => {
    const own = (action: string) => w.lifecycle.find((event) => event.action === action && event.traceId === runTraceOf(runId));
    const started = own('agent.run.started');
    const closed = own('agent.run.closed');
    const detail = closed === undefined ? undefined : agentRunAuditDetailSchema.parse((closed.detail as { run: unknown }).run);
    const outcomes = w.stepLog.filter((event) => event.traceId === runTraceOf(runId)).map((event) => parseAuditDetail(event.detail).step).filter((step) => step !== undefined);
    const refused = new Set(['refused', 'denied', 'not-offered', 'over-ceiling', 'invalid-arguments']);
    return {
      started: started === undefined ? undefined : { atMs: w.times.get(started) ?? 0 },
      closed: closed === undefined || detail?.phase !== 'closed' ? undefined : { atMs: w.times.get(closed) ?? 0, state: detail.state, cause: detail.cause, steps: detail.steps, refusedSteps: detail.refusedSteps, unconfirmedSteps: detail.unconfirmedSteps ?? 0 },
      steps: new Set(outcomes.filter((step) => !refused.has(step.outcome)).map((step) => step.stepId)).size,
      refusedSteps: new Set(outcomes.filter((step) => refused.has(step.outcome)).map((step) => step.stepId)).size,
      duplicateSteps: outcomes.length - new Set(outcomes.map((step) => step.stepId)).size,
    };
  };

function agentOf(w: World, limits: RunLimits = DEFAULT_RUN_LIMITS, ownerId = 'owner-a', extra: { readonly auditWriteTimeoutMs?: number; readonly waitExpiryMs?: number; readonly runEvents?: RunAuditReader } = {}) {
  const sink = {
    record: async (event: AuditEvent) => {
      w.times.set(event, await w.store.now());
      w.lifecycle.push(event);
    },
  } as unknown as AuditSink;
  return createAgentRuns({
    store: w.store,
    durable: () => sink,
    queue: (event) => void w.queued.push(event),
    resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
    createDispatch: (context) => {
      const rig = hostRig(
        {
          signal: context.request.signal,
          traceId: context.request.traceId,
          sourceReadable: () => w.rig.sourceReadable?.() ?? Promise.resolve(),
          reading: () => (w.rig.hang ? new Promise<never>(() => undefined) : (w.rig.reading?.() ?? reading([node('a-1')]))),
        },
        { deadline: context.deadline, runCeilings: context.runCeilings, usage: context.usage, durable: () => ({ record: async (event: AuditEvent) => { if (w.rig.writer === 'rejects') throw new Error('down'); if (w.rig.writer === 'hangs') await new Promise<never>(() => undefined); if (w.rig.writer === 'late-reject') { await w.rig.gate; throw new Error('down'); } w.stepLog.push(event); } }) as unknown as AuditSink },
        'ok',
      );
      w.rigs.push(rig);
      return { run: (toolRequest, control) => rig.dispatch.run(toolRequest, control), counts: () => rig.dispatch.counts(), takeFailedStep: () => rig.dispatch.takeFailedStep() };
    },
    limits,
    ownerId,
    runEvents: auditOf(w),
    ...extra,
  });
}
type Agent = ReturnType<typeof agentOf>;

async function startOn(agent: Agent, plan: RunPlan): Promise<string> {
  const started = await agent.start({ request: requestOf(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan });
  if (!started.ok) throw new Error(`start ${started.code}`);
  await vi.advanceTimersByTimeAsync(0);
  return started.runId;
}
const closedOf = (w: World) => w.lifecycle.filter((event) => event.action === 'agent.run.closed').map((event) => agentRunAuditDetailSchema.parse((event.detail as { run: unknown }).run));
const stepEvents = (w: World): AuditEvent[] => w.stepLog;
const stepsOf = (w: World): { id: string | undefined; outcome: string | undefined }[] => stepEvents(w).map((event) => ({ id: parseAuditDetail(event.detail).step?.stepId, outcome: parseAuditDetail(event.detail).step?.outcome }));
const rowOf = (w: World, id: string) => {
  const found = w.store.rows.get(id);
  if (found === undefined) throw new Error('no such run');
  return found;
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a step whose durable event cannot be written', () => {
  it('returns no result, dispatches nothing later, ends the run failed with cause audit, and leaves no result in the row, the status or the events', async () => {
    const w = world();
    w.rig.writer = 'rejects';
    w.rig.reading = () => reading([{ ...node('a-1'), properties: [{ key: 'name', value: SECRET_VALUE, masked: false }] } as never]);
    const a = agentOf(w);
    let second = 'untouched';
    const plan: RunPlan = async (run) => {
      const first = await run.step('look', read()).catch(() => 'stopped');
      second = first === 'stopped' ? 'stopped' : 'ran';
      await run.step('dig', read()).catch(() => undefined);
      return 'finished';
    };
    const id = await startOn(a, plan);
    expect(second).toBe('stopped');
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'audit' });
    expect(closedOf(w)).toMatchObject([{ state: 'failed', cause: 'audit' }]);
    const serial = JSON.stringify([rowOf(w, id), statusOf(rowOf(w, id), 0, true), w.lifecycle, w.queued]);
    expect(serial).not.toContain(SECRET_VALUE);
  });
});

describe('every step of a run has one durable event, refused steps included', () => {
  it.each([
    ['finished', async (run: Parameters<RunPlan>[0]): Promise<'finished'> => { await run.step('look', read()); await run.step('dig', read()); return 'finished'; }, 'finished', 2],
    ['found-nothing', async (run: Parameters<RunPlan>[0]): Promise<'found-nothing'> => { await run.step('look', read()); return 'found-nothing'; }, 'found-nothing', 1],
    ['failed by the plan', async (run: Parameters<RunPlan>[0]): Promise<'finished'> => { await run.step('look', read()); throw new Error('plan'); }, 'failed', 1],
  ] as const)('%s: the step events found equal the steps the closing event counts', async (_name, plan, state, steps) => {
    const w = world();
    const id = await startOn(agentOf(w), plan as RunPlan);
    expect(rowOf(w, id).state).toBe(state);
    expect(stepEvents(w)).toHaveLength(steps);
    expect(new Set(stepsOf(w).map((step) => step.id)).size).toBe(steps);
    expect(w.lifecycle.filter((event) => event.action === 'agent.run.started')).toHaveLength(1);
    const [closed] = closedOf(w);
    expect(closed).toMatchObject({ steps, refusedSteps: 0 });
  });

  it('a cancelled run: the steps completed before the Cancel have their events and the closing event counts them', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      await run.step('dig', read());
      w.rig.hang = true;
      await run.step('rank', read()).catch(() => undefined);
      return hold;
    });
    await a.cancel(id);
    await vi.advanceTimersByTimeAsync(100);
    expect(rowOf(w, id)).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user' });
    expect(rowOf(w, id).summary.map((entry) => entry.state)).toEqual(['done', 'done', 'stopped']);
    expect(stepsOf(w).map((step) => step.outcome)).toEqual(['ok', 'ok', 'cancelled']);
    expect(new Set(stepsOf(w).map((step) => step.id)).size).toBe(3);
    expect(closedOf(w)[0]).toMatchObject({ steps: 3, refusedSteps: 0 });
    expect(closedOf(w)[0]).not.toHaveProperty('unconfirmedSteps');
  });

  it('a run stopped by its time limit: the step in flight has an event with the outcome deadline', async () => {
    const w = world();
    const a = agentOf(w, { ...DEFAULT_RUN_LIMITS, timeMs: 1_000 });
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      w.rig.hang = true;
      await run.step('dig', read()).catch(() => undefined);
      return hold;
    });
    w.store.advance(2_000);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    expect([rowOf(w, id).state, rowOf(w, id).cause]).toEqual(['limit-reached', 'time']);
    expect(stepsOf(w).map((step) => step.outcome)).toEqual(['ok', 'deadline']);
  });

  it('when the event of a stopped step cannot be written the step still stops and the run ends failed with cause audit, its closing event naming the one step event that is unconfirmed', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      w.rig.hang = true;
      w.rig.writer = 'rejects';
      await run.step('dig', read()).catch(() => undefined);
      return hold;
    });
    await a.cancel(id);
    await vi.advanceTimersByTimeAsync(100);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'audit', recordCleared: true });
    expect(stepsOf(w).map((step) => step.outcome)).toEqual(['ok']);
    expect(closedOf(w)[0]).toMatchObject({ state: 'failed', cause: 'audit', steps: 1, unconfirmedSteps: 1 });
    expect(closedOf(w)).toHaveLength(1);
  });

  it('a run that reached a limit with a completed step is partial and its refused step has its event', async () => {
    const w = world();
    const id = await startOn(agentOf(w, { ...DEFAULT_RUN_LIMITS, reads: 1 }), async (run) => {
      await run.step('look', read());
      await run.step('dig', read()).catch(() => undefined);
      return 'finished';
    });
    expect(rowOf(w, id)).toMatchObject({ state: 'limit-reached', cause: 'reads' });
    expect(stepsOf(w).map((step) => step.outcome)).toEqual(['ok', 'over-ceiling']);
    expect(closedOf(w)[0]).toMatchObject({ steps: 1, refusedSteps: 1 });
    expect(rowOf(w, id).recordCleared).toBe(false);
  });

  it('a run that reached its time limit before any step has no step event and a closing event that says zero', async () => {
    const w = world();
    const a = agentOf(w, { ...DEFAULT_RUN_LIMITS, timeMs: 1_000 });
    const id = await startOn(a, async (run) => {
      await new Promise((resolve) => setTimeout(resolve, 5_000));
      await run.step('look', read()).catch(() => undefined);
      return 'finished';
    });
    w.store.advance(2_000);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(rowOf(w, id)).toMatchObject({ state: 'limit-reached', cause: 'time' });
    expect(stepEvents(w)).toHaveLength(0);
    expect(closedOf(w)[0]).toMatchObject({ steps: 0, refusedSteps: 0 });
  });
});

describe('a step refused before dispatch has its event, found by step ID', () => {
  it('records a tool not offered, an invalid call and a denied source, each with its own outcome, and the closing event counts them as refused', async () => {
    const w = world();
    const a = agentOf(w);
    const plan: RunPlan = async (run) => {
      await run.step('look', { callId: 'c1', name: 'no_such_tool', args: {} });
      await run.step('dig', read({ entities: 'x' }));
      w.rig.sourceReadable = () => Promise.reject(Object.assign(new Error('x'), { code: 'NOT_FOUND' }));
      await run.step('rank', read());
      return 'finished';
    };
    const id = await startOn(a, plan);
    const events = stepsOf(w);
    expect(events.map((step) => step.outcome)).toEqual(['not-offered', 'invalid-arguments', 'denied']);
    expect(new Set(events.map((step) => step.id)).size).toBe(3);
    expect(closedOf(w)[0]).toMatchObject({ steps: 0, refusedSteps: 3 });
    expect(rowOf(w, id).usage).toMatchObject({ steps: 0, refusedSteps: 3 });
    // a step refused before it began work, and a denied one, cost nothing and name nothing in the record
    expect(rowOf(w, id).entries.map((entry) => [entry.outcome, entry.cost, entry.references])).toEqual(['not-offered', 'invalid-arguments', 'denied'].map((outcome) => [outcome, { reads: 0, pages: 0, rows: 0, timeMs: 0 }, []]));
  });
});

describe('no value reaches any event, row, status or queue', () => {
  it('holds none of the rig’s entity values, titles or the plan’s text, and the strict parser rejects a free string or an unknown field', async () => {
    const w = world();
    w.rig.reading = () => reading([{ ...node('a-1'), properties: [{ key: 'name', value: SECRET_VALUE, masked: false }], title: SECRET_TITLE } as never]);
    const id = await startOn(agentOf(w), async (run) => {
      await run.step('look', read());
      return 'finished';
    });
    const serial = JSON.stringify([stepEvents(w), w.lifecycle, w.queued, rowOf(w, id), statusOf(rowOf(w, id), 0, true)]);
    for (const secret of [SECRET_VALUE, SECRET_TITLE, PLAN_TEXT]) expect(serial).not.toContain(secret);
    expect(agentRunAuditDetailSchema.safeParse({ phase: 'closed', runId: id, state: 'finished', steps: 1, refusedSteps: 0, cost: { reads: 1, rows: 1, timeMs: 1, modelCalls: 0 }, note: 'free text' }).success).toBe(false);
    expect(agentRunAuditDetailSchema.safeParse({ phase: 'refused', reason: 'a sentence' }).success).toBe(false);
  });
});

describe('no value of the source, the question or the plan reaches any record or log', () => {
  it('holds no numeric source value, entity value, property value, title, question text or plan text in any event, the row, the status, a step answer or a log line', async () => {
    const SECRET_NUMBER = 918273645;
    const SECRET_ENTITY = 'SECRET-ENTITY-6620';
    const QUESTION_TEXT = 'QUESTION-TEXT-3307';
    const logged: unknown[] = [];
    const spies = (['log', 'info', 'warn', 'error', 'debug'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...line: unknown[]) => void logged.push(line)));
    const w = world();
    w.rig.reading = () => reading([{ ...node(SECRET_ENTITY), properties: [{ key: 'name', value: SECRET_VALUE, masked: false }], title: SECRET_TITLE } as never]);
    const answers: unknown[] = [];
    const id = await startOn(agentOf(w), async (run) => {
      w.rigs.at(-1)?.dispatch.addTool({
        kind: 'analysis',
        countFields: ['top'],
        implementation: {
          descriptor: { name: 'rank', version: '1.0.0', kind: 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: { top: { type: 'integer' }, figure: { type: 'integer' }, question: { type: 'string' } }, additionalProperties: false }, outputSchema: { type: 'object', properties: { count: { type: 'integer' } }, required: ['count'], additionalProperties: false } },
          description: 'Ranks.',
          schema: z.strictObject({ top: z.number().int(), figure: z.number().int(), question: z.string() }),
          run: () => Promise.resolve({ status: 'ok', output: { count: 1 }, citations: [{ kind: 'element', ref: { ...ELEMENT, stableId: SECRET_ENTITY } }] }),
        },
      });
      const entity = { ...ELEMENT, stableId: SECRET_ENTITY };
      answers.push(await run.step('look', read({ entities: [entity], relationships: [] })));
      answers.push(await run.step('dig', { callId: PLAN_TEXT, name: 'rank', args: { top: 5, figure: SECRET_NUMBER, question: QUESTION_TEXT } }));
      answers.push(await run.step('rank', read({ entities: SECRET_ENTITY, relationships: [], question: QUESTION_TEXT, figure: SECRET_NUMBER })));
      return 'finished';
    });
    for (const spy of spies) spy.mockRestore();
    const rank = stepEvents(w).map((event) => parseAuditDetail(event.detail).step).find((step) => step?.tool === 'rank');
    expect(rank?.parameters?.find((parameter) => parameter.name === 'top')).toEqual({ name: 'top', count: 5 });
    expect(rank?.parameters?.find((parameter) => parameter.name === 'figure')).toEqual({ name: 'figure', sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
    const refusal = answers.at(-1);
    expect(refusal).toMatchObject({ ok: true, outcome: 'invalid-arguments' });
    // the record names the elements the gate returned by reference, as the run record's keys, and holds nothing else of them
    const row = rowOf(w, id);
    expect([...new Set(row.entries.flatMap((entry) => entry.references))]).toEqual([JSON.stringify(['node', 'src-1', 'Item', SECRET_ENTITY])]);
    const unreferenced = { ...row, entries: row.entries.map((entry) => ({ ...entry, references: [] })) };
    const serial = JSON.stringify([stepEvents(w), w.lifecycle, w.queued, unreferenced, statusOf(row, 0, true), refusal, logged]);
    for (const secret of [String(SECRET_NUMBER), SECRET_ENTITY, SECRET_VALUE, SECRET_TITLE, QUESTION_TEXT, PLAN_TEXT]) expect(serial).not.toContain(secret);
  });
});

describe('the classification of the run events', () => {
  it('writes start, close and expiry on the durable writer and a refusal on the queue, each action on the one writer that its classification names', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      return hold;
    });
    expect(await a.cancel(id)).toBe('cancelled');
    const refused = await agentOf(w).start({ request: requestOf(), investigationId: INVESTIGATION, descriptor: { version: '', steps: [] }, plan: async () => 'finished' });
    expect(refused).toEqual({ ok: false, code: 'INVALID_PLAN' });
    const durable = w.lifecycle.map((event) => event.action);
    expect(durable.filter((action) => action === 'agent.run.started')).toHaveLength(1);
    expect(durable.filter((action) => action === 'agent.run.closed')).toHaveLength(1);
    expect(durable.filter((action) => action === 'agent.run.expired')).toHaveLength(1);
    expect(durable).toHaveLength(3);
    expect(w.queued.map((event) => [event.action, event.detail])).toEqual([['agent.run.refused', { run: { phase: 'refused', reason: 'invalid-plan' } }]]);
  });

  it('reads a run as unconfirmed only after the lease lapse and the audit write timeout, never a waiting run past its nominal time', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      return hold;
    });
    await a.wait(id, 'look');
    for (let spent = 0; spent < DEFAULT_RUN_LIMITS.timeMs + LEASE_MS + AUDIT_WRITE_TIMEOUT_MS; spent += HEARTBEAT_MS) {
      w.store.advance(HEARTBEAT_MS);
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    }
    await agentOf(w, DEFAULT_RUN_LIMITS, 'owner-b').reap();
    expect(w.queued.filter((event) => event.action === 'agent.run.unconfirmed')).toEqual([]);
    expect(rowOf(w, id).state).toBe('waiting');
  });
});

describe('a run cut off by a crash', () => {
  it('has events for the steps completed before it and none for the step in flight, and the reaper’s closing event counts only the recorded steps with the cause restart', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      w.rig.hang = true;
      await run.step('dig', read()).catch(() => undefined);
      return hold;
    });
    vi.clearAllTimers();
    expect(stepEvents(w)).toHaveLength(1);
    w.store.advance(LEASE_MS + 1_000);
    await agentOf(w, DEFAULT_RUN_LIMITS, 'owner-b').reap();
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'restart' });
    expect(closedOf(w)[0]).toMatchObject({ state: 'failed', cause: 'restart', steps: 1 });
    expect(stepEvents(w)).toHaveLength(1);
  });
});

describe('an analysis step the run stopped after it began', () => {
  /** An analysis that runs until the run's signal stops it, then answers the way the starter analysis tools do (a refusal with the stop's code) or ends by an error. */
  const stoppable = (dispatch: () => { readonly signal: AbortSignal; readonly stopReason: () => string | undefined } | undefined, how: 'answers' | 'throws'): HostTool => ({
    kind: 'analysis',
    implementation: {
      descriptor: { name: 'analyse', version: '1.0.0', kind: 'analysis', costClass: 'low', inputSchema: { type: 'object', properties: {}, additionalProperties: false }, outputSchema: { type: 'object', properties: {}, additionalProperties: false } },
      description: 'Analyses.',
      schema: z.strictObject({}),
      run: () =>
        new Promise((resolve, reject) => {
          const held = dispatch();
          const stopped = held?.signal;
          const end = (): void => (how === 'answers' ? resolve({ status: 'refused', code: held?.stopReason() ?? 'cancelled' }) : reject(new Error('stopped')));
          if (stopped?.aborted === true) end();
          else stopped?.addEventListener('abort', end, { once: true });
        }),
    },
  });
  const analyse = { callId: PLAN_TEXT, name: 'analyse', args: {} };

  it.each(['answers', 'throws'] as const)('counts it as one executed step, never as refused, when the run is cancelled and the analysis %s', async (how) => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      w.rigs[0]?.dispatch.addTool(stoppable(() => w.rigs[0]?.dispatch, how));
      await run.step('dig', analyse).catch(() => undefined);
      return hold;
    });
    await a.cancel(id);
    await vi.advanceTimersByTimeAsync(100);
    expect(stepsOf(w).map((step) => step.outcome)).toEqual(['ok', 'cancelled']);
    expect(new Set(stepsOf(w).map((step) => step.id)).size).toBe(2);
    expect(closedOf(w)[0]).toMatchObject({ steps: 2, refusedSteps: 0 });
    expect(rowOf(w, id).usage).toMatchObject({ steps: 2, refusedSteps: 0 });
    expect(await a.verify(id)).toBe('complete');
    expect(JSON.stringify(w.stepLog)).not.toContain(PLAN_TEXT);
  });

  it.each(['answers', 'throws'] as const)('counts it as one executed step with the outcome deadline when the run\'s time limit stops it and the analysis %s', async (how) => {
    const w = world();
    const a = agentOf(w, { ...DEFAULT_RUN_LIMITS, timeMs: 1_000 });
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      w.rigs[0]?.dispatch.addTool(stoppable(() => w.rigs[0]?.dispatch, how));
      await run.step('dig', analyse).catch(() => undefined);
      return hold;
    });
    w.store.advance(2_000);
    await vi.advanceTimersByTimeAsync(HEARTBEAT_MS * 2);
    expect([rowOf(w, id).state, rowOf(w, id).cause]).toEqual(['limit-reached', 'time']);
    expect(stepsOf(w).map((step) => step.outcome)).toEqual(['ok', 'deadline']);
    expect(closedOf(w)[0]).toMatchObject({ steps: 2, refusedSteps: 0 });
    expect(await a.verify(id)).toBe('complete');
  });
});

describe('the audit of a run, read by its ID', () => {
  const finishedRun = async (w: World, a: Agent): Promise<string> => {
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      await run.step('dig', read());
      return 'finished';
    });
    await vi.advanceTimersByTimeAsync(100);
    return id;
  };

  it('reads a run as complete when the closing counts equal the step events, and as incomplete when one step event is missing', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await finishedRun(w, a);
    expect(closedOf(w)[0]).toMatchObject({ steps: 2, refusedSteps: 0 });
    expect(await a.verify(id)).toBe('complete');
    w.stepLog.pop();
    expect(await a.verify(id)).toBe('incomplete');
  });

  it('counts a step the signal stopped, with its stored event, in the closing counts, so a cancelled run reads as complete', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      w.rig.hang = true;
      await run.step('dig', read()).catch(() => undefined);
      return hold;
    });
    await a.cancel(id);
    await vi.advanceTimersByTimeAsync(100);
    expect(stepsOf(w).map((step) => step.outcome)).toEqual(['ok', 'cancelled']);
    expect(closedOf(w)[0]).toMatchObject({ steps: 2 });
    expect(await a.verify(id)).toBe('complete');
  });

  it('reads a start with no closing event as unconfirmed only after the lease lapse and the configured audit write timeout, whether its row is absent, ended or lapsed, and never a live waiting run', async () => {
    const GRACE = 7_000;
    const longest = DEFAULT_RUN_LIMITS.timeMs + DEFAULT_RUN_LIMITS.steps * DEFAULT_WAIT_EXPIRY_MS + LEASE_MS + GRACE;
    const absent = world();
    const a = agentOf(absent, DEFAULT_RUN_LIMITS, 'owner-a', { auditWriteTimeoutMs: GRACE });
    const id = await finishedRun(absent, a);
    absent.lifecycle.splice(absent.lifecycle.findIndex((event) => event.action === 'agent.run.closed'), 1);
    absent.store.rows.delete(id);
    // a run that has been open for longer than the lease and the writer's time, within its own limits, and whose row has just gone is not unconfirmed
    absent.store.advance(LEASE_MS + GRACE + 60_000);
    expect(await a.verify(id)).toBe('pending');
    absent.store.advance(longest - (LEASE_MS + GRACE + 60_000) - 1_000);
    expect(await a.verify(id)).toBe('pending');
    absent.store.advance(2_000);
    expect(await a.verify(id)).toBe('unconfirmed');

    const ended = world();
    const b = agentOf(ended, DEFAULT_RUN_LIMITS, 'owner-a', { auditWriteTimeoutMs: GRACE });
    const failed = await startOn(b, async (run) => {
      await run.step('look', read());
      return hold;
    });
    await b.cancel(failed);
    ended.lifecycle.splice(ended.lifecycle.findIndex((event) => event.action === 'agent.run.closed'), 1);
    expect(await b.verify(failed)).toBe('pending');
    ended.store.advance(LEASE_MS + GRACE - 1_000);
    expect(await b.verify(failed)).toBe('pending');
    ended.store.advance(2_000);
    expect(await b.verify(failed)).toBe('unconfirmed');

    // with no configured value the grace is the ceiling of the setting, never less
    const dflt = world();
    const d = agentOf(dflt);
    const run = await startOn(d, async (handle) => {
      await handle.step('look', read());
      return hold;
    });
    await d.cancel(run);
    dflt.lifecycle.splice(dflt.lifecycle.findIndex((event) => event.action === 'agent.run.closed'), 1);
    dflt.store.advance(LEASE_MS + 10_000 + 1);
    expect(await d.verify(run)).toBe('pending');
    dflt.store.advance(AUDIT_WRITE_TIMEOUT_MS);
    expect(await d.verify(run)).toBe('unconfirmed');

    const live = world();
    const c = agentOf(live);
    const waiting = await startOn(c, async (run2) => {
      await run2.step('look', read());
      return hold;
    });
    await c.wait(waiting, 'look');
    for (let spent = 0; spent < LEASE_MS + AUDIT_WRITE_TIMEOUT_MS + 60_000; spent += HEARTBEAT_MS) {
      live.store.advance(HEARTBEAT_MS);
      await vi.advanceTimersByTimeAsync(HEARTBEAT_MS);
    }
    expect(rowOf(live, waiting).state).toBe('waiting');
    expect(await c.verify(waiting)).toBe('pending');
  });

  it('does not read a run whose closing event was stored as unconfirmed because a step event failed', async () => {
    const w = world();
    w.rig.writer = 'rejects';
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read()).catch(() => undefined);
      return hold;
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'audit', closeLogged: true });
    w.store.advance(LEASE_MS + AUDIT_WRITE_TIMEOUT_MS + 1);
    expect(await w.store.unconfirmed(LEASE_MS + AUDIT_WRITE_TIMEOUT_MS)).toEqual([]);
    expect(await a.verify(id)).toBe('incomplete');
  });

  it('takes the closing counts of a run it takes over from the durable step events, when the row is behind a step event that committed', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      return hold;
    });
    const row = rowOf(w, id);
    w.store.rows.set(id, { ...row, usage: { ...row.usage, steps: 0, reads: 0 } });
    vi.clearAllTimers();
    w.store.advance(LEASE_MS + 1_000);
    await agentOf(w, DEFAULT_RUN_LIMITS, 'owner-b').reap();
    expect(closedOf(w)).toHaveLength(1);
    expect(closedOf(w)[0]).toMatchObject({ cause: 'restart', steps: 1 });
    expect(await a.verify(id)).toBe('incomplete');
  });

  it('ends a run failed with cause audit when a stopped step\'s event write is still pending at the close, and says so in the closing event', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      w.rig.hang = true;
      w.rig.writer = 'hangs';
      await run.step('dig', read()).catch(() => undefined);
      return hold;
    });
    const cancelled = a.cancel(id);
    await vi.advanceTimersByTimeAsync(5_000);
    await cancelled;
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'audit' });
    expect(closedOf(w)[0]).toMatchObject({ state: 'failed', cause: 'audit', steps: 1, unconfirmedSteps: 1 });
    expect(await a.verify(id)).toBe('incomplete');
  });
});


describe('a step write that the audit refuses while a Cancel races it', () => {
  it('ends the run failed with cause audit, counts the step as unconfirmed and not as a step, and withholds the result, whichever of the two comes first', async () => {
    for (const order of ['cancel-first', 'refusal-first'] as const) {
      const w = world();
      let release: () => void = () => undefined;
      w.rig.writer = 'late-reject';
      w.rig.gate = new Promise<void>((resolve) => (release = resolve));
      const a = agentOf(w);
      const id = await startOn(a, async (run) => {
        await run.step('look', read()).catch(() => undefined);
        return hold;
      });
      let cancelled: Promise<string>;
      if (order === 'cancel-first') {
        cancelled = a.cancel(id);
        await vi.advanceTimersByTimeAsync(10);
        release();
      } else {
        release();
        await vi.advanceTimersByTimeAsync(0);
        cancelled = a.cancel(id);
      }
      await vi.advanceTimersByTimeAsync(5_000);
      await cancelled;
      expect(rowOf(w, id), order).toMatchObject({ state: 'failed', cause: 'audit' });
      expect(closedOf(w)[0], order).toMatchObject({ state: 'failed', cause: 'audit', steps: 0, unconfirmedSteps: 1 });
      expect(await a.verify(id), order).toBe('incomplete');
    }
  });
});

describe('a run taken over while the audit cannot be read', () => {
  it('stays claimed and is not finalized from the row, and is closed with the counts of the step events once the audit can be read', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      return hold;
    });
    const row = rowOf(w, id);
    w.store.rows.set(id, { ...row, usage: { ...row.usage, steps: 0, reads: 0 } });
    vi.clearAllTimers();
    w.store.advance(LEASE_MS + 1_000);
    let readable = false;
    const reader: RunAuditReader = (runId) => (readable ? auditOf(w)(runId) : Promise.reject(new Error('audit unreadable')));
    const b = agentOf(w, DEFAULT_RUN_LIMITS, 'owner-b', { runEvents: reader });
    expect(await b.reap()).toBe(0);
    expect(closedOf(w)).toHaveLength(0);
    expect(rowOf(w, id)).toMatchObject({ state: 'running', closing: { state: 'failed', cause: 'restart' } });
    readable = true;
    w.store.advance(LEASE_MS + 1_000);
    expect(await b.reap()).toBe(1);
    expect(closedOf(w)).toHaveLength(1);
    expect(closedOf(w)[0]).toMatchObject({ cause: 'restart', steps: 1 });
    expect(rowOf(w, id)).toMatchObject({ state: 'failed', cause: 'restart' });
  });
});

describe('what the verifier calls complete', () => {
  it('reads a run with a duplicated step event, a restart or a named missing step as incomplete, and a run with one event for every step as complete', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      await run.step('dig', read());
      return 'finished';
    });
    await vi.advanceTimersByTimeAsync(100);
    expect(await a.verify(id)).toBe('complete');
    const first = w.stepLog[0];
    if (first === undefined) throw new Error('no step event');
    w.stepLog.push(first);
    expect(await a.verify(id)).toBe('incomplete');
    w.stepLog.pop();
    expect(await a.verify(id)).toBe('complete');
    w.stepLog.shift();
    expect(await a.verify(id)).toBe('incomplete');
  });
});

describe('the unconfirmed event of a run whose closing event is stored', () => {
  it('is stored by no pass, the expiry pass included, however the row shows it: with the mark set, or with the mark lost and the event in the audit', async () => {
    for (const how of ['mark', 'audit'] as const) {
      const w = world();
      const a = agentOf(w);
      const id = await startOn(a, async (run) => {
        await run.step('look', read());
        return hold;
      });
      await a.cancel(id);
      const row = rowOf(w, id);
      // the run ended failed with cause audit, its closing event stored; the expiry write did not follow
      w.store.rows.set(id, { ...row, state: 'failed', cause: 'audit', closeLogged: how === 'mark', expiryLogged: false, recordCleared: false });
      w.store.advance(LEASE_MS + AUDIT_WRITE_TIMEOUT_MS + 1);
      await a.reap();
      w.store.advance(11 * 60_000);
      await a.expire();
      expect(w.queued.filter((event) => event.action === 'agent.run.unconfirmed'), how).toEqual([]);
      expect(w.lifecycle.filter((event) => event.action === 'agent.run.unconfirmed'), how).toEqual([]);
    }
  });
});

describe('the reaper reports a run whose closing event was never stored after the configured audit write timeout', () => {
  it('reports it once the lease lapse and the configured time have both passed, and not before', async () => {
    const GRACE = 7_000;
    const w = world();
    const a = agentOf(w, DEFAULT_RUN_LIMITS, 'owner-a', { auditWriteTimeoutMs: GRACE });
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      return hold;
    });
    await a.cancel(id);
    const row = rowOf(w, id);
    w.store.rows.set(id, { ...row, state: 'failed', cause: 'audit', closeLogged: false });
    w.lifecycle.splice(w.lifecycle.findIndex((event) => event.action === 'agent.run.closed'), 1);
    w.store.advance(LEASE_MS + GRACE - 1_000);
    await a.reap();
    expect(w.queued.filter((event) => event.action === 'agent.run.unconfirmed')).toEqual([]);
    w.store.advance(2_000);
    await a.reap();
    expect(w.queued.filter((event) => event.action === 'agent.run.unconfirmed')).toHaveLength(1);
  });
});

describe('a start with no closing event, judged by when the lease last held', () => {
  it('reads a short run whose row was removed at once as pending until the lease and the audit grace have passed, whatever the configured limits are at the time of the reading', async () => {
    const GRACE = 7_000;
    const w = world();
    const a = agentOf(w, DEFAULT_RUN_LIMITS, 'owner-a', { auditWriteTimeoutMs: GRACE });
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      return hold;
    });
    const held = rowOf(w, id).leaseUntilMs;
    vi.clearAllTimers();
    w.store.drop(id);
    // another configuration: far longer limits and waits, and a different timeout for the writer
    const later = agentOf(w, { ...DEFAULT_RUN_LIMITS, timeMs: 3_600_000, steps: 100 }, 'owner-b', { auditWriteTimeoutMs: GRACE, waitExpiryMs: 3_600_000 });
    w.store.advance(held - (await w.store.now()) + GRACE - 1_000);
    expect(await a.verify(id)).toBe('pending');
    expect(await later.verify(id)).toBe('pending');
    w.store.advance(2_000);
    expect(await a.verify(id)).toBe('unconfirmed');
    expect(await later.verify(id)).toBe('unconfirmed');
  });

  it('keeps the verdict of an ended run with no closing event the same just before and just after its row is removed, on the same clock', async () => {
    const GRACE = 7_000;
    const w = world();
    const a = agentOf(w, DEFAULT_RUN_LIMITS, 'owner-a', { auditWriteTimeoutMs: GRACE });
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      return hold;
    });
    const before = rowOf(w, id);
    vi.clearAllTimers();
    // the run ends well after its last lease start, so the end and the lease differ
    w.store.advance(10_000);
    const at = await w.store.now();
    w.store.rows.set(id, { ...before, state: 'failed', cause: 'audit', closing: undefined, endedAtMs: at, expiresAtMs: at + 600_000, closeLogged: false, expiryLogged: false, recordCleared: false });
    // just inside the end plus one lease plus the grace
    w.store.advance(LEASE_MS + GRACE - 1_000);
    expect(await a.verify(id)).toBe('pending');
    w.store.drop(id);
    expect(await a.verify(id)).toBe('pending');
    w.store.advance(2_000);
    expect(await a.verify(id)).toBe('unconfirmed');
  });

  it('answers undefined, never the configured fallback, when the tombstone lookup fails after a configuration change', async () => {
    const GRACE = 7_000;
    const w = world();
    const a = agentOf(w, DEFAULT_RUN_LIMITS, 'owner-a', { auditWriteTimeoutMs: GRACE });
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      return hold;
    });
    vi.clearAllTimers();
    w.store.drop(id);
    const later = agentOf(w, { ...DEFAULT_RUN_LIMITS, timeMs: 1_000, steps: 1 }, 'owner-b', { auditWriteTimeoutMs: GRACE, waitExpiryMs: 1_000 });
    w.store.advance(60_000);
    w.store.failing.add('tombstone');
    expect(await later.verify(id)).toBeUndefined();
    w.store.failing.delete('tombstone');
    expect(await later.verify(id)).toBe('unconfirmed');
  });

  it('stores no unconfirmed event and no expiry event for a failed audit run before the lease and the audit grace have passed, and stores them in that order after', async () => {
    const GRACE = 7_000;
    const w = world();
    const a = agentOf(w, DEFAULT_RUN_LIMITS, 'owner-a', { auditWriteTimeoutMs: GRACE });
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      return hold;
    });
    const before = rowOf(w, id);
    vi.clearAllTimers();
    const at = await w.store.now();
    // the run ended failed with cause audit, its closing event never stored, its expiry write failed
    w.store.rows.set(id, { ...before, state: 'failed', cause: 'audit', closing: undefined, endedAtMs: at, expiresAtMs: at + 600_000, closeLogged: false, expiryLogged: false, recordCleared: false });
    await a.expire();
    expect(w.lifecycle.map((event) => event.action)).toEqual(['agent.run.started']);
    expect(rowOf(w, id).entries).toHaveLength(1);
    w.store.advance(LEASE_MS + GRACE + 1);
    await a.expire();
    expect(w.lifecycle.map((event) => event.action)).toEqual(['agent.run.started', 'agent.run.unconfirmed', 'agent.run.expired']);
    expect(rowOf(w, id).recordCleared).toBe(true);
  });
});

describe('a run taken over without a reader of the audit', () => {
  it('is not finalized from the row, which may be behind a step event that committed: it stays claimed', async () => {
    const w = world();
    const a = agentOf(w);
    const id = await startOn(a, async (run) => {
      await run.step('look', read());
      return hold;
    });
    const row = rowOf(w, id);
    w.store.rows.set(id, { ...row, usage: { ...row.usage, steps: 0, reads: 0 } });
    vi.clearAllTimers();
    w.store.advance(LEASE_MS + 1_000);
    const b = agentOf(w, DEFAULT_RUN_LIMITS, 'owner-b', { runEvents: undefined as never });
    expect(await b.reap()).toBe(0);
    expect(closedOf(w)).toHaveLength(0);
    expect(rowOf(w, id)).toMatchObject({ state: 'running', closing: { state: 'failed', cause: 'restart' } });
  });
});
