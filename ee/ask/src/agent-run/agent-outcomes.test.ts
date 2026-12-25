import { AGENT_PLAN_PATTERNS_MAX, AGENT_STEP_OUTCOMES_MAX, agentRunStatusResponseSchema, agentRunStepSchema, type AgentRunStepOutcome, type AuditEvent, type AuditSink, type PackPattern } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { lookForMePlan, PLAN_CONSTANTS, type PlanSelection } from '../agent/plan.js';
import { createAgentRuns, type AgentRunDeps, type NoteAnswer, type RunHandle, type RunPlan, type ScopeResolution, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, type PlanDescriptor, type RunLimits, type RunRow } from './model.js';
import { createRunRecordReader } from './record.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { createAgentRunStatusRoute } from './status.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'patterns', producesLeads: false }], patterns: 3 };
const request = (): StartRequest => ({ principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never });
const call = { callId: 'c1', name: 'invented_tool', args: {} };
const SCOPE: ScopeResolution = { status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: 'list-1' } };

interface Rig {
  readonly store: MemoryAgentRunStore;
  readonly agent: ReturnType<typeof createAgentRuns>;
  readonly outcome: { value: string; limit?: string };
  readonly scope: { current: ScopeResolution };
}

function rig(limits: RunLimits = DEFAULT_RUN_LIMITS): Rig {
  const store = createMemoryAgentRunStore();
  const outcome: Rig['outcome'] = { value: 'ok' };
  const scope = { current: SCOPE };
  const durable: AuditEvent[] = [];
  let steps = 0;
  const deps: AgentRunDeps = {
    store,
    runEvents: rowEvidence(store),
    durable: () => ({ record: async (event: AuditEvent) => void durable.push(event) }) as unknown as AuditSink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve(scope.current),
    createDispatch: () => ({
      run: async () => {
        steps += 1;
        const refused = outcome.value !== 'ok';
        return { text: 't', stepId: `step-${steps}`, outcome: outcome.value as 'ok', entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: refused ? { reads: 0, pages: 0, rows: 0, timeMs: 0 } : { reads: 1, pages: 1, rows: 1, timeMs: 1 }, references: refused ? [] : [`r-${steps}`], ...(outcome.limit === undefined ? {} : { limit: outcome.limit }) } };
      },
      counts: () => ({ steps, rows: steps, reads: steps, reached: undefined }),
      takeFailedStep: () => undefined,
    }),
    limits,
    ownerId: 'owner-1',
  };
  return { store, agent: createAgentRuns(deps), outcome, scope };
}

const rowOf = (r: Rig, id: string): RunRow => {
  const found = r.store.rows.get(id);
  if (found === undefined) throw new Error('no such run');
  return found;
};
const waitIdOf = (r: Rig, id: string): string => r.store.rows.get(id)?.wait?.id ?? 'none';
const outcomesOf = (row: RunRow, key: string): readonly AgentRunStepOutcome[] => row.summary.find((entry) => entry.key === key)?.outcomes ?? [];

/** Runs a plan to its end and answers the run's ID; a check that fails inside the plan fails the test. */
async function ran(r: Rig, plan: RunPlan, descriptor: PlanDescriptor = DESCRIPTOR): Promise<string> {
  let failed: unknown;
  const started = await r.agent.start({
    request: request(),
    investigationId: INVESTIGATION,
    descriptor,
    plan: async (run) => {
      try {
        return await plan(run);
      } catch (error) {
        failed = error;
        throw error;
      }
    },
  });
  if (!started.ok) throw new Error(`start ${started.code}`);
  await started.settled;
  if (failed !== undefined) throw failed;
  return started.runId;
}

beforeEach(() => {
  vi.useRealTimers();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('an outcome the plan notes, refused with nothing stored', () => {
  it.each<[string, AgentRunStepOutcome | Record<string, unknown>]>([
    ['a code outside the list', { code: 'found-something' }],
    ['pattern-called, which the run writes itself', { code: 'pattern-called', position: 0 }],
    ['a negative position', { code: 'not-offered', position: -1 }],
    ['a position that is not whole', { code: 'not-offered', position: 1.5 }],
    ['a position past the descriptor\'s count', { code: 'not-offered', position: 3 }],
    ['an unknown step entry', { code: 'result-not-used', stepId: 'step-99' }],
    ['an unknown labelled count', { code: 'over-plan-limit', count: { quality: 'unknown', value: 3 } }],
    ['a count with no quality', { code: 'over-plan-limit', count: { value: 3 } }],
    ['a member outside the outcome', { code: 'declined', title: 'a value' }],
  ])('%s', async (_name, outcome) => {
    const r = rig();
    let answer: NoteAnswer | undefined;
    const id = await ran(r, async (run) => {
      answer = await run.note('patterns', outcome as AgentRunStepOutcome);
      return 'finished';
    });
    expect(answer).toEqual({ ok: false, code: 'invalid-outcome' });
    expect(outcomesOf(rowOf(r, id), 'patterns')).toEqual([]);
  });

  it('answers undeclared-key for a key the plan did not declare, and run-stopped once the run has ended', async () => {
    const r = rig();
    const answers: NoteAnswer[] = [];
    let kept: RunHandle | undefined;
    const id = await ran(r, async (run) => {
      kept = run;
      answers.push(await run.note('elsewhere', { code: 'no-pattern-defined' }));
      return 'finished';
    });
    answers.push(await (kept as RunHandle).note('patterns', { code: 'no-pattern-defined' }));
    expect(answers).toEqual([{ ok: false, code: 'undeclared-key' }, { ok: false, code: 'run-stopped' }]);
    expect(rowOf(r, id).summary.flatMap((entry) => entry.outcomes ?? [])).toEqual([]);
  });

  it('refuses a position when the descriptor gives no count of patterns', async () => {
    const r = rig();
    const { patterns: _patterns, ...uncounted } = DESCRIPTOR;
    let answer: NoteAnswer | undefined;
    await ran(r, async (run) => {
      answer = await run.note('patterns', { code: 'not-offered', position: 0 });
      return 'finished';
    }, uncounted);
    expect(answer).toEqual({ ok: false, code: 'invalid-outcome' });
  });

  it('refuses a link to an entry of another step', async () => {
    const r = rig();
    let answer: NoteAnswer | undefined;
    await ran(r, async (run) => {
      const step = await run.step('look', call);
      if (!step.ok) throw new Error('step');
      answer = await run.note('patterns', { code: 'result-not-used', stepId: step.stepId });
      return 'finished';
    });
    expect(answer).toEqual({ ok: false, code: 'invalid-outcome' });
  });

  it('refuses the bound plus one on a step and keeps the bound', async () => {
    const r = rig();
    const answers: NoteAnswer[] = [];
    const id = await ran(r, async (run) => {
      for (let at = 0; at <= AGENT_STEP_OUTCOMES_MAX; at += 1) answers.push(await run.note('patterns', { code: 'cost-unknown' }));
      return 'finished';
    });
    expect(answers.filter((answer) => answer.ok)).toHaveLength(AGENT_STEP_OUTCOMES_MAX);
    expect(answers.at(-1)).toEqual({ ok: false, code: 'invalid-outcome' });
    expect(outcomesOf(rowOf(r, id), 'patterns')).toHaveLength(AGENT_STEP_OUTCOMES_MAX);
  });

  it.each([-1, 1.5, AGENT_PLAN_PATTERNS_MAX + 1])('refuses a descriptor whose count of patterns is %s at the start', async (patterns) => {
    const r = rig();
    const started = await r.agent.start({ request: request(), investigationId: INVESTIGATION, descriptor: { ...DESCRIPTOR, patterns }, plan: async () => 'finished' });
    expect(started).toEqual({ ok: false, code: 'INVALID_PLAN' });
  });
});

describe('an outcome the plan notes, stored', () => {
  it('is kept on its step with its position, link and count, and is read from the record after the run', async () => {
    const r = rig();
    const id = await ran(r, async (run) => {
      const step = await run.step('patterns', call);
      if (!step.ok) throw new Error('step');
      expect(await run.note('patterns', { code: 'not-offered', position: 2 })).toEqual({ ok: true });
      expect(await run.note('patterns', { code: 'result-not-used', stepId: step.stepId, count: { quality: 'lowerBound', value: 4 } })).toEqual({ ok: true });
      return 'finished';
    });
    expect(outcomesOf(rowOf(r, id), 'patterns')).toEqual([{ code: 'not-offered', position: 2 }, { code: 'result-not-used', stepId: 'step-1', count: { quality: 'lowerBound', value: 4 } }]);
    expect(outcomesOf(rowOf(r, id), 'look')).toEqual([]);
  });

  it('survives a later progress write, a wait and its confirm, and the finalization', async () => {
    vi.useFakeTimers();
    const r = rig();
    const hold = new Promise<'finished'>(() => undefined);
    const started = await r.agent.start({
      request: request(),
      investigationId: INVESTIGATION,
      descriptor: DESCRIPTOR,
      plan: async (run) => {
        await run.note('patterns', { code: 'cost-unknown', position: 1 });
        await run.step('look', call);
        await run.step('patterns', call);
        return hold;
      },
    });
    if (!started.ok) throw new Error('start');
    await vi.advanceTimersByTimeAsync(0);
    const id = started.runId;
    expect(outcomesOf(rowOf(r, id), 'patterns')).toEqual([{ code: 'cost-unknown', position: 1 }]);
    await r.agent.wait(id, 'patterns');
    expect(rowOf(r, id).state).toBe('waiting');
    expect(outcomesOf(rowOf(r, id), 'patterns')).toEqual([{ code: 'cost-unknown', position: 1 }]);
    expect((await r.agent.decide(id, waitIdOf(r, id), 'confirm')).won).toBe(true);
    await vi.advanceTimersByTimeAsync(0);
    expect(outcomesOf(rowOf(r, id), 'patterns')).toEqual([{ code: 'cost-unknown', position: 1 }]);
    expect(await r.agent.cancel(id)).toBe('cancelled');
    expect(outcomesOf(rowOf(r, id), 'patterns')).toEqual([{ code: 'cost-unknown', position: 1 }]);
    vi.useRealTimers();
  });

  it('is in the stored summary\'s schema, which an older row without outcomes still parses, and never on the status route', async () => {
    const r = rig();
    const id = await ran(r, async (run) => {
      await run.step('look', call);
      await run.note('patterns', { code: 'no-pattern-defined' });
      return 'finished';
    });
    const stored = JSON.parse(JSON.stringify(rowOf(r, id).summary)) as unknown;
    expect(z.array(agentRunStepSchema).parse(stored)).toEqual(rowOf(r, id).summary);
    expect(agentRunStepSchema.safeParse({ key: 'look', producesLeads: false, state: 'done' }).success).toBe(true);
    expect(agentRunStepSchema.safeParse({ key: 'look', producesLeads: false, state: 'done', outcomes: Array.from({ length: AGENT_STEP_OUTCOMES_MAX + 1 }, () => ({ code: 'declined' })) }).success).toBe(false);
    const route = createAgentRunStatusRoute({ store: r.store, currentBinding: () => ({ policyVersion: 'p1', mappingVersion: 'm1', mask: false }) });
    const status = await route.handler({ principalId: PERSON, policyMasks: async () => false, params: { id: INVESTIGATION, runId: id }, investigation: { id: INVESTIGATION, sourceId: 'src-1' }, sourceGranted: async () => true } as never);
    expect(agentRunStatusResponseSchema.parse(status)).toEqual(status);
    expect(JSON.stringify(status)).not.toContain('outcomes');
  });

  it('cannot be read while the run is in progress', async () => {
    vi.useFakeTimers();
    const r = rig();
    const started = await r.agent.start({ request: request(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: async (run) => (await run.note('patterns', { code: 'no-pattern-defined' }), new Promise<'finished'>(() => undefined)) });
    if (!started.ok) throw new Error('start');
    await vi.advanceTimersByTimeAsync(0);
    const reader = createRunRecordReader({ store: r.store, planVersion: 'plan.1', resolveScope: () => Promise.resolve(SCOPE) });
    expect(await reader(request(), INVESTIGATION, started.runId)).toEqual({ ok: false, code: 'NOT_FOUND' });
    await r.agent.cancel(started.runId);
    vi.useRealTimers();
  });
});

describe('the link of a pattern call', () => {
  it('is written by the run with the call\'s own entry, from the position tag of the step', async () => {
    const r = rig();
    const id = await ran(r, async (run) => {
      await run.step('patterns', call, { position: 0 });
      r.outcome.value = 'not-offered';
      await run.step('patterns', call, { position: 2 });
      return 'finished';
    });
    expect(outcomesOf(rowOf(r, id), 'patterns')).toEqual([{ code: 'pattern-called', position: 0, stepId: 'step-1' }, { code: 'pattern-called', position: 2, stepId: 'step-2' }]);
    expect(rowOf(r, id).entries.map((entry) => entry.stepId)).toEqual(['step-1', 'step-2']);
  });

  it('is kept when the call ends the run at a limit, with the retained partial result', async () => {
    const r = rig();
    r.outcome.limit = 'run-reads';
    const id = await ran(r, async (run) => {
      await run.step('patterns', call, { position: 1 });
      return 'finished';
    }).catch(() => undefined);
    const [row] = [...r.store.rows.values()];
    if (row === undefined) throw new Error('no run');
    void id;
    expect(row).toMatchObject({ state: 'limit-reached', cause: 'reads' });
    expect(outcomesOf(row, 'patterns')).toEqual([{ code: 'pattern-called', position: 1, stepId: 'step-1' }]);
    expect(row.entries.map((entry) => entry.stepId)).toEqual(['step-1']);
  });

  it('refuses a tag outside the descriptor\'s count, or with another member, before any call', async () => {
    const r = rig();
    const answers: unknown[] = [];
    const id = await ran(r, async (run) => {
      answers.push(await run.step('patterns', call, { position: 3 }));
      answers.push(await run.step('patterns', call, { position: 0, label: 'x' } as never));
      return 'finished';
    });
    expect(answers).toEqual([{ ok: false, code: 'invalid-outcome' }, { ok: false, code: 'invalid-outcome' }]);
    expect(rowOf(r, id).entries).toEqual([]);
  });
});

describe('the plan over a pack larger than its limit', () => {
  const selection: PlanSelection = { entities: [{ sourceId: 'src-1', entityType: 'thing', stableId: 'T-1' }], relationships: [] };
  const patterns = (count: number): PackPattern[] =>
    Array.from({ length: count }, (_, at) => ({ id: `p${at}`, label: `Pattern ${at}`, anchorType: 'thing', form: { kind: 'preset', template: 'linked-entities', parameters: { anchor: 'thing', target: 'thing', via: 'LINKS' } } }));

  it.each([
    ['P + 1 patterns', PLAN_CONSTANTS.patternsMax + 1],
    ['a pack of 3P patterns', PLAN_CONSTANTS.patternsMax * 3],
  ])('notes one over-plan-limit with no position and the exact count of the patterns skipped, for %s, within the bound', async (_name, count) => {
    const r = rig({ ...DEFAULT_RUN_LIMITS, steps: 100 });
    const descriptor: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'read-selection', producesLeads: false }, { key: 'run-patterns', producesLeads: false }], patterns: PLAN_CONSTANTS.patternsMax };
    r.outcome.value = 'ok';
    const plan = lookForMePlan(selection, patterns(count), PLAN_CONSTANTS);
    const id = await ran(r, async (run) => {
      // the selection read succeeds, and every pattern call is one the run does not offer yet
      const original = run.step.bind(run);
      const wrapped: RunHandle = { ...run, signal: run.signal, note: run.note.bind(run), setLeads: run.setLeads.bind(run), step: async (key, request, tag) => {
        r.outcome.value = key === 'run-patterns' ? 'not-offered' : 'ok';
        const answer = await original(key, request, tag);
        // the selection read returns the selected entity, so each pattern has its start
        return key === 'read-selection' && answer.ok ? { ...answer, references: selection.entities.map((entity) => JSON.stringify(['node', entity.sourceId, entity.entityType, entity.stableId])) } : answer;
      } };
      return plan(wrapped);
    }, descriptor);
    const noted = outcomesOf(rowOf(r, id), 'run-patterns');
    const over = noted.filter((outcome) => outcome.code === 'over-plan-limit');
    expect(over).toEqual([{ code: 'over-plan-limit', count: { quality: 'exact', value: count - PLAN_CONSTANTS.patternsMax } }]);
    expect(noted[0]).toEqual(over[0]);
    expect(noted.filter((outcome) => outcome.code === 'pattern-called')).toHaveLength(PLAN_CONSTANTS.patternsMax);
    expect(noted.filter((outcome) => outcome.code === 'not-offered').map((outcome) => outcome.position)).toEqual(Array.from({ length: PLAN_CONSTANTS.patternsMax }, (_, at) => at));
    expect(noted.length).toBeLessThanOrEqual(AGENT_STEP_OUTCOMES_MAX);
  });

  it('fits the pattern step\'s outcomes within the bound: a call for each start and one note for each pattern, and one over-plan-limit', () => {
    expect((PLAN_CONSTANTS.anchorsPerPattern + 1) * PLAN_CONSTANTS.patternsMax + 1).toBeLessThanOrEqual(AGENT_STEP_OUTCOMES_MAX);
    expect(PLAN_CONSTANTS.patternsMax).toBeLessThanOrEqual(AGENT_PLAN_PATTERNS_MAX);
  });
});

describe('the pattern list a run is bound to', () => {
  it('makes the record no longer valid when the list\'s version changes, and a start whose plan was built from another list is not available', async () => {
    const r = rig();
    const id = await ran(r, async (run) => (await run.step('look', call), 'finished'));
    expect(rowOf(r, id).patternListVersion).toBe('list-1');
    const reader = (version: string) => createRunRecordReader({ store: r.store, planVersion: 'plan.1', resolveScope: () => Promise.resolve({ status: 'ok', scope: { ...(SCOPE as { scope: object }).scope, patternListVersion: version } } as ScopeResolution) });
    expect((await reader('list-1')(request(), INVESTIGATION, id)).ok).toBe(true);
    expect(await reader('list-2')(request(), INVESTIGATION, id)).toEqual({ ok: false, code: 'RECORD_NO_LONGER_VALID', madeMasked: false });
    const other = rig();
    expect(await other.agent.start({ request: request(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: async () => 'finished', patternListVersion: 'list-0' })).toEqual({ ok: false, code: 'NOT_AVAILABLE' });
  });

  it('ends a run as access lost when the list changes while it runs', async () => {
    const r = rig();
    const id = await ran(r, async (run) => {
      await run.step('look', call);
      r.scope.current = { status: 'ok', scope: { ...(SCOPE as { scope: object }).scope, patternListVersion: 'list-2' } } as ScopeResolution;
      await run.step('look', call).catch(() => undefined);
      return 'finished';
    }).catch(() => undefined);
    void id;
    expect([...r.store.rows.values()][0]).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
  });
});
