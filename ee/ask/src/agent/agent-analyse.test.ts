import { MAX_READ_REFS } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { RunHandle, RunRemaining, StepAnswer } from '../agent-run/lifecycle.js';
import { AGENT_PLAN_DESCRIPTOR, lookForMePlan, PLAN_CONSTANTS, type PlanSelection, type WidenScope } from './plan.js';

const SOURCE = 'demo';
const key = (type: string, id: string) => JSON.stringify(['node', SOURCE, type, id]);
const selection: PlanSelection = { entities: [{ sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-1' }], relationships: [] };
const NO_WIDENING: WidenScope = { neighbourTypes: [], relationshipTypes: [], timedRelationshipTypes: [], ends: [], mappedEnds: [], today: '2026-03-31' };
const ALL = ['find_cycles', 'rank_and_group', 'flow_summary', 'shared_identifiers'] as const;
const KEYS = ['find-cycles', 'rank-and-group', 'flow-summary', 'shared-identifiers'];

const answered = (outcome: Extract<StepAnswer, { ok: true }>['outcome']): StepAnswer => ({ ok: true, text: '', stepId: 's', outcome, references: [], findings: [] });

/** A handle that records the analysis calls and the notes, with what the run has left as the test sets it; `answerOf` answers each analysis call by its tool. */
function handleOf(left: Partial<RunRemaining> = {}, answerOf: (name: string) => StepAnswer = () => answered('ok')) {
  const calls: { key: string; name: string; args: unknown }[] = [];
  const notes: [string, unknown][] = [];
  const controller = new AbortController();
  const handle: RunHandle = {
    signal: controller.signal,
    wait: async () => ({ ok: false, code: 'invalid-wait' }),
    step: async (stepKey, request) => {
      if (stepKey === 'read-selection') return { ok: true, text: '', stepId: 's0', outcome: 'ok', references: [key('Alpha', 'alpha-1')], findings: [] };
      calls.push({ key: stepKey, name: request.name, args: request.args });
      return answerOf(request.name);
    },
    note: async (stepKey, outcome) => (KEYS.includes(stepKey) && notes.push([stepKey, outcome]), { ok: true }),
    setLeads: async () => ({ ok: true }),
    remaining: () => ({ reads: 40, entries: 20, references: 2_000, held: 150, analyses: [...ALL], ...left }),
  };
  return { handle, calls, notes, controller };
}

const run = async (handle: RunHandle) => lookForMePlan(selection, [], PLAN_CONSTANTS, NO_WIDENING)(handle);

describe('the analysis step (failure cases first)', () => {
  it('notes not-mapped for each tool the run\'s dispatch did not install, makes no call for it and runs the others', async () => {
    const { handle, calls, notes } = handleOf({ analyses: ['find_cycles', 'rank_and_group'] });
    await run(handle);
    expect(calls.map((call) => call.name)).toEqual(['find_cycles', 'rank_and_group']);
    expect(notes).toEqual([['flow-summary', { code: 'not-mapped' }], ['shared-identifiers', { code: 'not-mapped' }]]);
  });

  it('notes not-mapped for all four and makes no call when none is installed', async () => {
    const { handle, calls, notes } = handleOf({ analyses: [] });
    expect(await run(handle)).toBe('finished');
    expect(calls).toEqual([]);
    expect(notes).toEqual(KEYS.map((stepKey) => [stepKey, { code: 'not-mapped' }]));
  });

  it('admits a call only with a read for each chunk of the input, an entry and the keys the input holds, and notes over-allowance otherwise', async () => {
    const held = 2 * MAX_READ_REFS + 1;
    const exact = handleOf({ held, reads: 3, entries: 1, references: held, analyses: ['find_cycles'] });
    await run(exact.handle);
    expect(exact.calls).toHaveLength(1);
    for (const short of [{ reads: 2 }, { entries: 0 }, { references: held - 1 }]) {
      const over = handleOf({ held, reads: 3, entries: 1, references: held, analyses: ['find_cycles'], ...short });
      await run(over.handle);
      expect(over.calls).toEqual([]);
      expect(over.notes.filter(([stepKey]) => stepKey === 'find-cycles')).toEqual([['find-cycles', { code: 'over-allowance' }]]);
    }
  });

  it('admits an analysis before the lead call only if the lead call\'s reads and entry are still left after it, so the lead call is never starved', async () => {
    const held = 2 * MAX_READ_REFS + 1;
    const short = handleOf({ held, reads: 5, entries: 2, references: held, analyses: ['find_cycles', 'rank_and_group'] });
    await run(short.handle);
    expect(short.calls.map((call) => call.name)).toEqual(['rank_and_group']);
    expect(short.notes.filter(([stepKey]) => stepKey === 'find-cycles')).toEqual([['find-cycles', { code: 'over-allowance' }]]);
    const oneEntry = handleOf({ held, reads: 6, entries: 1, references: held, analyses: ['find_cycles', 'rank_and_group'] });
    await run(oneEntry.handle);
    expect(oneEntry.calls.map((call) => call.name)).toEqual(['rank_and_group']);
    const both = handleOf({ held, reads: 6, entries: 2, references: held, analyses: ['find_cycles', 'rank_and_group'] });
    await run(both.handle);
    expect(both.calls.map((call) => call.name)).toEqual(['find_cycles', 'rank_and_group']);
  });

  it('notes result-not-used beside a result the analysis or the dispatch refused, and goes on to the next tool', async () => {
    for (const outcome of ['refused', 'denied', 'over-ceiling', 'invalid-arguments', 'not-offered'] as const) {
      const { handle, calls, notes } = handleOf({}, (name) => answered(name === 'find_cycles' ? outcome : 'ok'));
      await run(handle);
      expect(calls).toHaveLength(4);
      expect(notes).toEqual([['find-cycles', { code: 'result-not-used' }]]);
    }
  });

  it('notes nothing for a failed or partial result: the step\'s own state says it, and the next tool runs', async () => {
    const { handle, calls, notes } = handleOf({}, (name) => answered(name === 'find_cycles' ? 'failed' : 'partial'));
    await run(handle);
    expect(calls).toHaveLength(4);
    expect(notes).toEqual([]);
  });

  it('takes no further call once the run has ended or waits, or is cancelled', async () => {
    for (const code of ['run-stopped', 'run-waiting'] as const) {
      const { handle, calls } = handleOf({}, () => ({ ok: false, code }));
      await run(handle);
      expect(calls).toHaveLength(1);
    }
    const cancelled = handleOf({}, () => {
      cancelled.controller.abort();
      return answered('cancelled');
    });
    await run(cancelled.handle);
    expect(cancelled.calls).toHaveLength(1);
  });
});

describe('the analysis step', () => {
  it('calls each tool under its own declared step key in the plan\'s order, with the plan\'s constant arguments, the same for any input order', async () => {
    const { handle, calls } = handleOf();
    await run(handle);
    expect(calls.map((call) => call.key)).toEqual(KEYS);
    expect(AGENT_PLAN_DESCRIPTOR.steps.map((step) => step.key)).toEqual(expect.arrayContaining(KEYS));
    expect(calls.map((call) => call.args)).toEqual([
      { maxLength: PLAN_CONSTANTS.cycleLength, increasingTime: false },
      { measure: 'degree', top: PLAN_CONSTANTS.rankTop, seed: PLAN_CONSTANTS.rankSeed },
      { windowStart: '2025-03-31T00:00:00Z', windowEnd: '2026-03-31T00:00:00Z', minLinks: PLAN_CONSTANTS.flowMinLinks, maxDelaySeconds: PLAN_CONSTANTS.flowMaxDelaySeconds },
      {},
    ]);
    const again = handleOf({ held: 7 });
    await run(again.handle);
    expect(again.calls).toEqual(calls);
  });

  it('runs after the pattern step and before the run ends, and runs nothing once the pattern step left the run cancelled', async () => {
    const { handle, calls, controller } = handleOf();
    const stepped = handle.step.bind(handle);
    handle.step = async (stepKey, request, tag) => {
      if (stepKey === 'read-selection') controller.abort();
      return stepped(stepKey, request, tag);
    };
    await run(handle);
    expect(calls).toEqual([]);
  });
});
