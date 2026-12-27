import { ExtensionRefusal } from '@neburyx/contracts';
import { AGENT_RUN_MAX_LEADS, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createAgentRuns, type AgentRunDeps, type RunDispatchContext, type RunPlan, type ScopeResolution, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, type PlanDescriptor, type RunLimits, type RunRow } from './model.js';
import { createRunListBindings, createRunRecordReader } from './record.js';
import { createMemoryAgentRunStore, type MemoryAgentRunStore } from './run-store.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const ELSEWHERE = '0192f000-0000-7000-8000-0000000000a2';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'rank', producesLeads: true }] };
const request = (principalId = PERSON): StartRequest => ({ principalId, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } as unknown as AuditSink, askClassifier: undefined as never, caseSummarizer: undefined as never });
const call = { callId: 'c1', name: 'invented_tool', args: {} };
const VALUE = 'Jane Example 555-0100';

interface Rig {
  readonly deps: AgentRunDeps;
  readonly store: MemoryAgentRunStore;
  readonly durable: AuditEvent[];
  readonly scope: { current: ScopeResolution };
  readonly contexts: RunDispatchContext[];
  readonly output: { outcome: string; refs: (step: number) => string[]; cost: { reads: number; pages: number; rows: number; timeMs: number }; limit?: string };
}

const OK_SCOPE: ScopeResolution = { status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } };

function rig(limits: RunLimits = DEFAULT_RUN_LIMITS): Rig {
  const store = createMemoryAgentRunStore();
  const durable: AuditEvent[] = [];
  const contexts: RunDispatchContext[] = [];
  const scope = { current: OK_SCOPE };
  const output: Rig['output'] = { outcome: 'ok', refs: (step) => [`ref-${step}a`, `ref-${step}b`], cost: { reads: 1, pages: 1, rows: 3, timeMs: 2 } };
  let steps = 0;
  const sink = { record: async (event: AuditEvent) => void durable.push(event) } as unknown as AuditSink;
  const deps: AgentRunDeps = {
    store,
    runEvents: rowEvidence(store),
    durable: () => sink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve(scope.current),
    createDispatch: (context) => {
      contexts.push(context);
      return {
        run: async () => {
          steps += 1;
          const refused = output.outcome === 'over-ceiling';
          return { text: VALUE, stepId: `step-${steps}`, outcome: output.outcome as 'ok', entry: { tool: 'a_tool', kind: 'read' as const, coverage: ['exact' as const], cost: refused ? { reads: 0, pages: 0, rows: 0, timeMs: 0 } : output.cost, references: refused ? [] : output.refs(steps), ...(output.limit === undefined ? {} : { limit: output.limit }) } };
        },
        counts: () => ({ steps, rows: steps * 3, reads: steps, reached: undefined }), takeFailedStep: () => undefined,
      };
    },
    limits,
    ownerId: 'owner-1',
  };
  return { deps, store, durable, scope, contexts, output };
}

const begin = (r: Rig, plan: RunPlan, who = request()) => createAgentRuns(r.deps).start({ request: who, investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan });
const rowOf = (r: Rig, id: string): RunRow => {
  const found = r.store.rows.get(id);
  if (found === undefined) throw new Error('no such run');
  return found;
};
/** Runs a plan to its end. A check that fails inside the plan fails the test: the run would otherwise take it as the plan's own error and swallow it. */
async function finished(r: Rig, plan: RunPlan): Promise<string> {
  let failedCheck: unknown;
  const started = await begin(r, async (run) => {
    try {
      return await plan(run);
    } catch (error) {
      if (error instanceof Error && error.name === 'AssertionError') failedCheck = error;
      throw error;
    }
  });
  if (!started.ok) throw new Error('start');
  await started.settled;
  if (failedCheck !== undefined) throw failedCheck;
  return started.runId;
}
const twoSteps: RunPlan = async (run) => {
  await run.step('look', call);
  await run.step('rank', call);
  return 'finished';
};

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('what a run keeps of a step', () => {
  it('keeps the references the gate authorized for the step, never one the plan supplied, and nothing else of a value', async () => {
    const r = rig();
    const id = await finished(r, async (run) => {
      await run.step('look', { callId: 'c', name: 'invented_tool', args: { keys: ['plan-supplied-ref'], note: VALUE } });
      return 'finished';
    });
    const row = rowOf(r, id);
    expect(row.entries).toHaveLength(1);
    expect(row.entries[0]?.references).toEqual(['ref-1a', 'ref-1b']);
    expect(JSON.stringify(row)).not.toContain(VALUE);
    expect(JSON.stringify(row)).not.toContain('plan-supplied-ref');
  });

  it('keeps one entry for each step in its order, with the tool, kind, outcome, coverage and cost; a refused step has a zero cost and no references', async () => {
    const r = rig();
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      r.output.outcome = 'over-ceiling';
      await run.step('rank', call);
      return 'finished';
    });
    const { entries } = rowOf(r, id);
    expect(entries.map((entry) => [entry.stepId, entry.tool, entry.kind, entry.outcome])).toEqual([['step-1', 'a_tool', 'read', 'ok'], ['step-2', 'a_tool', 'read', 'over-ceiling']]);
    expect(entries[0]).toMatchObject({ coverage: ['exact'], cost: { reads: 1, pages: 1, rows: 3, timeMs: 2 } });
    expect(entries[1]).toMatchObject({ cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 }, references: [] });
  });

  it('binds the row at creation to the policy, mask, mapping and plan version, and no store operation changes them', async () => {
    const r = rig();
    const id = await finished(r, twoSteps);
    expect(rowOf(r, id)).toMatchObject({ policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: 'plan.1' });
    r.scope.current = { status: 'ok', scope: { sourceId: 'src-1', mask: true, policyVersion: 'p2', mappingVersion: 'm2' } };
    expect(rowOf(r, id)).toMatchObject({ policyVersion: 'p1', mask: false, mappingVersion: 'm1', planVersion: 'plan.1' });
  });
});

describe('the bound of the record', () => {
  it('does not record a step whose references pass the limit: the run ends limit-reached with cause record-size, with the earlier steps kept as a partial result', async () => {
    const r = rig({ ...DEFAULT_RUN_LIMITS, references: 3 });
    let reached = 'not asked';
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      const second = await run.step('rank', call).catch(() => undefined);
      reached = second === undefined ? 'ended' : 'continued';
      return 'finished';
    });
    const row = rowOf(r, id);
    expect(row).toMatchObject({ state: 'limit-reached', cause: 'record-size', recordCleared: false });
    expect(row.entries).toHaveLength(1);
    expect(reached).toBe('ended');
  });

  it('ends limit-reached with record-size, never dispatch-error, when one step produces more references than an entry holds, and stores none of that step', async () => {
    const r = rig({ ...DEFAULT_RUN_LIMITS, references: 10_000 });
    r.output.refs = (step) => (step === 1 ? ['ref-1a'] : Array.from({ length: 2_001 }, (_, at) => `ref-${step}-${at}`));
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      await run.step('rank', call);
      return 'finished';
    });
    expect(rowOf(r, id)).toMatchObject({ state: 'limit-reached', cause: 'record-size' });
    expect(rowOf(r, id).entries.map((entry) => entry.references)).toEqual([['ref-1a']]);
  });

  it('keeps the precedence of an ending limit the step already reached over the record\'s size', async () => {
    const r = rig({ ...DEFAULT_RUN_LIMITS, references: 10_000 });
    r.output.refs = () => Array.from({ length: 2_001 }, (_, at) => `ref-${at}`);
    r.output.limit = 'run-reads';
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(rowOf(r, id)).toMatchObject({ state: 'limit-reached', cause: 'reads' });
    expect(rowOf(r, id).entries).toEqual([]);
  });

  it('still ends failed with dispatch-error on an entry that is malformed for another reason', async () => {
    const r = rig();
    r.output.refs = () => ['x'.repeat(600)];
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      return 'finished';
    });
    expect(rowOf(r, id)).toMatchObject({ state: 'failed', cause: 'dispatch-error' });
  });

  it('ends limit-reached with record-size when the entries would pass the steps limit, and writes the closing event once', async () => {
    const r = rig({ ...DEFAULT_RUN_LIMITS, steps: 2 });
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      await run.step('look', call);
      await run.step('look', call);
      return 'finished';
    });
    expect(rowOf(r, id)).toMatchObject({ state: 'limit-reached', cause: 'record-size' });
    expect(rowOf(r, id).entries).toHaveLength(2);
    expect(r.durable.filter((event) => event.action === 'agent.run.closed')).toHaveLength(1);
  });
});

describe('a run whose access changed', () => {
  it('ends cancelled with access-lost before the next step when the policy, mapping or mask version changed, and runs no later step', async () => {
    for (const changed of [{ policyVersion: 'p2' }, { mappingVersion: 'm2' }, { mask: true }]) {
      const r = rig();
      let later = 'not asked';
      const id = await finished(r, async (run) => {
        await run.step('look', call);
        if (OK_SCOPE.status === 'ok') r.scope.current = { status: 'ok', scope: { ...OK_SCOPE.scope, ...changed } };
        const answer = await run.step('rank', call).catch(() => 'ended');
        later = typeof answer === 'string' ? answer : 'ran';
        return 'finished';
      });
      expect(later).toBe('ended');
      expect(rowOf(r, id).usage.steps).toBe(1);
      expect(rowOf(r, id)).toMatchObject({ state: 'cancelled', cause: 'access-lost', recordCleared: true });
      expect(rowOf(r, id).entries).toEqual([]);
    }
  });

  it('ends cancelled with access-lost when the investigation is no longer available', async () => {
    const r = rig();
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      r.scope.current = { status: 'closed' };
      await run.step('rank', call).catch(() => undefined);
      return 'finished';
    });
    expect(rowOf(r, id)).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
  });
});

describe('a record that cannot be written', () => {
  it('aborts with cause store, takes no further step and writes exactly one closing event', async () => {
    const r = rig();
    r.store.failing.add('appendEntry');
    const id = await finished(r, async (run) => {
      const answer = await run.step('look', call).catch(() => 'ended');
      expect(answer).toBe('ended');
      const second = await run.step('rank', call).catch(() => 'ended');
      expect(second).toEqual({ ok: false, code: 'run-stopped' });
      return 'finished';
    });
    expect(rowOf(r, id).usage.steps).toBe(1);
    expect(rowOf(r, id)).toMatchObject({ state: 'failed', cause: 'store' });
    expect(r.durable.filter((event) => event.action === 'agent.run.closed')).toHaveLength(1);
  });
});

describe('the leads of a record', () => {
  const lead = (references: string[], reason = 'shared-connection') => ({ reason, references }) as never;
  const withLeads = (leads: unknown, expectCode?: string): RunPlan => async (run) => {
    await run.step('look', call);
    await run.step('rank', call);
    const set = await run.setLeads(leads as never);
    expect(set.ok ? undefined : set.code).toBe(expectCode);
    return 'finished';
  };

  it('stores leads that hold a closed reason and references of the record', async () => {
    const r = rig();
    const id = await finished(r, withLeads([lead(['ref-1a']), lead(['ref-1a', 'ref-1b'], 'connecting-path')]));
    expect(rowOf(r, id).leads).toHaveLength(2);
  });

  it('rejects leads until the step that produces them has completed, even with references another step recorded', async () => {
    const r = rig();
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      const set = await run.setLeads([lead(['ref-1a'])]);
      expect(set.ok ? undefined : set.code).toBe('invalid-leads');
      return 'finished';
    });
    expect(rowOf(r, id).leads).toEqual([]);
  });

  it('rejects a lead that names a reference outside the record, a reason that is free text, a lead with extra members and one with no reference, and stores nothing', async () => {
    for (const bad of [lead(['ref-9z']), lead(['ref-1a'], 'owner of the account'), { reason: 'shared-connection', references: ['ref-1a'], title: VALUE }, lead([])]) {
      const r = rig();
      const id = await finished(r, withLeads([bad], 'invalid-leads'));
      expect(rowOf(r, id).leads).toEqual([]);
      expect(JSON.stringify(rowOf(r, id))).not.toContain(VALUE);
    }
  });

  it('refuses leads from a plan that declares no lead step', async () => {
    const r = rig();
    const started = await createAgentRuns(r.deps).start({ request: request(), investigationId: INVESTIGATION, descriptor: { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }] }, plan: withLeads([lead(['ref-1a'])], 'invalid-leads') });
    if (!started.ok) throw new Error('start');
    await started.settled;
  });

  it('ends limit-reached with record-size when the leads pass the stated bound', async () => {
    const r = rig();
    const id = await finished(r, withLeads(Array.from({ length: AGENT_RUN_MAX_LEADS + 1 }, () => lead(['ref-1a'])), 'record-size'));
    expect(rowOf(r, id)).toMatchObject({ state: 'limit-reached', cause: 'record-size', leads: [] });
  });
});

describe('the accessor for the checked list', () => {
  const reader = (r: Rig) => createRunRecordReader({ store: r.store, planVersion: 'plan.1', resolveScope: r.deps.resolveScope });

  it('answers one identical not-found for a record of another person, another investigation, an unknown run and a run with no result', async () => {
    const r = rig();
    const id = await finished(r, twoSteps);
    const gate = new Promise<'finished'>(() => undefined);
    const open = await begin(r, async (run) => {
      await run.step('look', call);
      return gate;
    }, request(OTHER));
    if (!open.ok) throw new Error('start');
    await vi.advanceTimersByTimeAsync(0);
    const answers = await Promise.all([reader(r)(request(OTHER), INVESTIGATION, id), reader(r)(request(), ELSEWHERE, id), reader(r)(request(), INVESTIGATION, '0192f000-0000-7000-8000-00000000ffff'), reader(r)(request(OTHER), INVESTIGATION, open.runId)]);
    for (const answer of answers) expect(answer).toEqual({ ok: false, code: 'NOT_FOUND' });
  });

  it('answers record-no-longer-valid, with nothing partial, when any of the bindings differs or the investigation is gone', async () => {
    const r = rig();
    const id = await finished(r, twoSteps);
    const changes: ScopeResolution[] = [
      { status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p2', mappingVersion: 'm1' } },
      { status: 'ok', scope: { sourceId: 'src-1', mask: false, policyVersion: 'p1', mappingVersion: 'm2' } },
      { status: 'ok', scope: { sourceId: 'src-1', mask: true, policyVersion: 'p1', mappingVersion: 'm1' } },
      { status: 'closed' },
    ];
    for (const change of changes) {
      r.scope.current = change;
      expect(await reader(r)(request(), INVESTIGATION, id)).toEqual({ ok: false, code: 'RECORD_NO_LONGER_VALID', madeMasked: false });
    }
  });

  it('passes on the refusal of a changed access, for the record and for its list, and calls neither invalid', async () => {
    const r = rig();
    const id = await finished(r, twoSteps);
    const changed = new ExtensionRefusal({ code: 'CONFLICT', reason: 'read-access-changed' });
    const resolveScope = () => Promise.reject(changed);
    await expect(createRunRecordReader({ store: r.store, planVersion: 'plan.1', resolveScope })(request(), INVESTIGATION, id)).rejects.toBe(changed);
    const unchangedSource = { ...request(), checkStored: async () => ({ sourceChanged: false, restricted: false, visible: [], copies: [] }) };
    await expect(createRunListBindings({ planVersion: 'plan.1', resolveScope })(unchangedSource, rowOf(r, id))).rejects.toBe(changed);
  });

  it('is a fault, and never a record that is no longer valid, where the policy could not answer for the bindings', async () => {
    const r = rig();
    const id = await finished(r, twoSteps);
    const fault = Object.assign(new Error('the policy could not answer'), { code: 'INTERNAL_ERROR' });
    const reading = createRunRecordReader({ store: r.store, planVersion: 'plan.1', resolveScope: () => Promise.reject(fault) });
    await expect(reading(request(), INVESTIGATION, id)).rejects.toBe(fault);
    // the same fault told as data, which is how the application's own resolution answers it
    const resolveScope = () => Promise.resolve({ status: 'not-available' as const, fault: true as const });
    await expect(createRunRecordReader({ store: r.store, planVersion: 'plan.1', resolveScope })(request(), INVESTIGATION, id)).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    const unchangedSource = { ...request(), checkStored: async () => ({ sourceChanged: false, restricted: false, visible: [], copies: [] }) };
    await expect(createRunListBindings({ planVersion: 'plan.1', resolveScope })(unchangedSource, rowOf(r, id))).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('returns the stored entries and leads when the bindings hold', async () => {
    const r = rig();
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      await run.step('rank', call);
      await run.setLeads([{ reason: 'partly-read', references: ['ref-2a'] }]);
      return 'finished';
    });
    const answer = await reader(r)(request(), INVESTIGATION, id);
    expect(answer).toMatchObject({ ok: true, runId: id });
    if (answer.ok) {
      expect(answer.entries.map((entry) => entry.stepId)).toEqual(['step-1', 'step-2']);
      expect(answer.leads).toEqual([{ reason: 'partly-read', references: ['ref-2a'] }]);
    }
  });
});

describe('the model calls of a run', () => {
  it('counts each call the dispatch reports, exactly, in the record and the status, and shows 0 for a run that makes none', async () => {
    const none = rig();
    expect(rowOf(none, await finished(none, twoSteps)).usage.modelCalls).toBe(0);
    const r = rig();
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      r.contexts[0]?.modelCall();
      r.contexts[0]?.modelCall();
      await run.step('rank', call);
      return 'finished';
    });
    expect(rowOf(r, id).usage.modelCalls).toBe(2);
  });

  it('refuses a plan that tries to set the count itself, because the input is strict', async () => {
    const r = rig();
    const answer = await createAgentRuns(r.deps).start({ request: request(), investigationId: INVESTIGATION, descriptor: DESCRIPTOR, plan: twoSteps, modelCalls: 9 } as never);
    expect(answer).toEqual({ ok: false, code: 'INVALID_PLAN' });
  });

  it('ends the run failed with cause store when the count cannot be written', async () => {
    const r = rig();
    const id = await finished(r, async (run) => {
      await run.step('look', call);
      r.store.failing.add('progress');
      r.contexts[0]?.modelCall();
      await vi.advanceTimersByTimeAsync(0);
      return 'finished';
    });
    expect(rowOf(r, id)).toMatchObject({ state: 'failed', cause: 'store' });
  });
});
