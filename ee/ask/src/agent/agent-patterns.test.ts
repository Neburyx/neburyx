import type { PackPattern } from '@neburyx/contracts';
import { EXPAND_GATE_READS, PACK_PATTERN_GATE_READS, PACK_PATTERN_MATCH_KEYS } from '@neburyx/ee-assistant-agent';
import { describe, expect, it } from 'vitest';
import type { RunHandle, StepAnswer } from '../agent-run/lifecycle.js';
import { lookForMePlan, packPatternToolName, PLAN_CONSTANTS, type PatternBound, type PlanSelection, type WidenScope } from './plan.js';

const SOURCE = 'demo';
const key = (type: string, id: string) => JSON.stringify(['node', SOURCE, type, id]);
const selection: PlanSelection = { entities: [{ sourceId: SOURCE, entityType: 'Alpha', stableId: 'alpha-1' }], relationships: [] };
const ENDS = ['LINKS'].flatMap((type) => ['Alpha', 'Beta'].flatMap((from) => ['Alpha', 'Beta'].map((to) => ({ type, from, to }))));
const widenToBeta: WidenScope = { neighbourTypes: ['Beta'], relationshipTypes: ['LINKS'], timedRelationshipTypes: [], ends: ENDS, mappedEnds: ENDS, today: '2026-03-31' };

const preset = (id: string, anchorType: string): PackPattern => ({ id, label: `Label ${id}`, anchorType, form: { kind: 'preset', template: 'shared-attribute', parameters: { anchor: anchorType, attribute: 'Gamma', via: 'LINKS' } } });

interface Left {
  reads: number;
  entries: number;
  references: number;
}

const plenty = (): Left => ({ reads: 400, entries: 200, references: 20_000 });
const BOUND = PLAN_CONSTANTS.patternPage * PACK_PATTERN_MATCH_KEYS + 1;

/**
 * A handle that charges each step as a run would and records the plan's calls and notes: the selection read returns the selected entity, an expansion returns the keys `widened` gives, and a pattern call answers as `patternAnswer`
 * says (an outcome, or a refusal of the run).
 */
function handleOf(left: Left, options: { readonly widened?: readonly string[]; readonly patternAnswer?: (call: number) => StepAnswer } = {}) {
  const calls: { name: string; args: unknown; tag: unknown }[] = [];
  const notes: [string, unknown][] = [];
  const controller = new AbortController();
  let patternCalls = 0;
  const handle: RunHandle = {
    signal: controller.signal,
    wait: async () => ({ ok: false, code: 'invalid-wait' }),
    step: async (stepKey, request, tag) => {
      left.entries -= 1;
      if (stepKey === 'read-selection') {
        left.reads -= 1;
        left.references -= 1;
        return { ok: true, text: '', stepId: 's0', outcome: 'ok', references: [key('Alpha', 'alpha-1')], findings: [] };
      }
      calls.push({ name: request.name, args: request.args, tag });
      if (request.name === 'expand') {
        left.reads -= EXPAND_GATE_READS;
        const keys = options.widened ?? [];
        left.references -= keys.length;
        return { ok: true, text: '', stepId: `s${calls.length}`, outcome: 'ok', references: keys, findings: [] };
      }
      left.reads -= PACK_PATTERN_GATE_READS;
      const answer = options.patternAnswer?.(patternCalls) ?? ({ ok: true, text: '', stepId: `s${calls.length}`, outcome: 'ok', references: [], findings: [] } as StepAnswer);
      patternCalls += 1;
      return answer;
    },
    // the notes of the pattern step only: the analysis step after it notes its own tools, which these tests do not install
    note: async (stepKey, outcome) => (stepKey === 'run-patterns' && notes.push([stepKey, outcome]), { ok: true }),
    setLeads: async () => ({ ok: true }),
    remaining: () => ({ ...left, held: 0, analyses: [] }),
  };
  return { handle, calls, notes, controller, left };
}

const patternCallsOf = (calls: readonly { name: string; args: unknown; tag: unknown }[]) => calls.filter((call) => call.name.startsWith('pack_pattern_'));

describe('the pattern step', () => {
  it('runs each pattern from the selection\'s entities of its start type, then from the widening\'s, up to the plan\'s limit of starts, with only the start\'s type and ID', async () => {
    const widened = ['beta-1', 'alpha-2', 'alpha-3', 'alpha-4'].map((id) => key(id.startsWith('beta') ? 'Beta' : 'Alpha', id));
    const { handle, calls } = handleOf(plenty(), { widened });
    await lookForMePlan(selection, [preset('p', 'Alpha')], PLAN_CONSTANTS, { ...widenToBeta, neighbourTypes: ['Alpha', 'Beta'] })(handle);
    const made = patternCallsOf(calls);
    expect(made.map((call) => call.args)).toEqual(['alpha-1', 'alpha-2', 'alpha-3'].map((stableId) => ({ entity: { entityType: 'Alpha', stableId } })));
    expect(made).toHaveLength(PLAN_CONSTANTS.anchorsPerPattern);
    expect(new Set(made.map((call) => call.name))).toEqual(new Set([packPatternToolName(0)]));
    expect(made.every((call) => JSON.stringify(call.tag) === JSON.stringify({ position: 0 }))).toBe(true);
  });

  it('runs two patterns of different start types each from its own type only', async () => {
    const { handle, calls } = handleOf(plenty(), { widened: [key('Beta', 'beta-1')] });
    await lookForMePlan(selection, [preset('first', 'Beta'), preset('second', 'Alpha')], PLAN_CONSTANTS, widenToBeta)(handle);
    expect(patternCallsOf(calls).map((call) => [call.name, call.args])).toEqual([
      [packPatternToolName(0), { entity: { entityType: 'Beta', stableId: 'beta-1' } }],
      [packPatternToolName(1), { entity: { entityType: 'Alpha', stableId: 'alpha-1' } }],
    ]);
  });

  it('notes no-anchor-in-read with the position for a pattern whose start type nothing read holds, and runs the next', async () => {
    const { handle, calls, notes } = handleOf(plenty());
    await lookForMePlan(selection, [preset('first', 'Beta'), preset('second', 'Alpha')], PLAN_CONSTANTS)(handle);
    expect(notes).toEqual([['run-patterns', { code: 'no-anchor-in-read', position: 0 }]]);
    expect(patternCallsOf(calls).map((call) => call.name)).toEqual([packPatternToolName(1)]);
  });

  it('notes cost-unknown with the position for a pattern no bound states, and spends no read on it', async () => {
    const run = handleOf(plenty());
    const boundOf = (position: number): PatternBound | undefined => (position === 0 ? undefined : { reads: PACK_PATTERN_GATE_READS, keysPerPage: BOUND });
    await lookForMePlan(selection, [preset('first', 'Alpha'), preset('second', 'Alpha')], PLAN_CONSTANTS, undefined, boundOf)(run.handle);
    expect(run.notes).toEqual([['run-patterns', { code: 'cost-unknown', position: 0 }]]);
    expect(patternCallsOf(run.calls).map((call) => call.name)).toEqual([packPatternToolName(1)]);
    expect(run.left.reads).toBe(plenty().reads - 1 - PACK_PATTERN_GATE_READS);
  });

  it('admits a call only while the reads, the entries and the keys of one page fit beside what is reserved, and notes over-allowance once without trying the pattern\'s other starts', async () => {
    // at this boundary a pattern call is heavy under the default share: the test runs with the share at 100, so none is
    const enough = (): Left => ({ reads: 1 + PACK_PATTERN_GATE_READS + PLAN_CONSTANTS.readsReserve, entries: 1 + 1 + 4, references: 1 + BOUND });
    const exact = handleOf(enough());
    await lookForMePlan(selection, [preset('p', 'Alpha')], PLAN_CONSTANTS, undefined, undefined, 100)(exact.handle);
    expect(patternCallsOf(exact.calls)).toHaveLength(1);
    expect(exact.notes).toEqual([]);
    for (const short of ['reads', 'entries', 'references'] as const) {
      const left = enough();
      left[short] -= 1;
      const run = handleOf(left, { widened: [key('Alpha', 'alpha-2')] });
      await lookForMePlan(selection, [preset('p', 'Alpha'), preset('q', 'Alpha')], PLAN_CONSTANTS, undefined, undefined, 100)(run.handle);
      expect(patternCallsOf(run.calls)).toEqual([]);
      // the one starting point of each pattern was not tried: the note says how many
      expect(run.notes).toEqual([0, 1].map((position) => ['run-patterns', { code: 'over-allowance', position, count: { quality: 'exact', value: 1 } }]));
    }
  });

  it('notes a call the run does not offer once and tries none of the pattern\'s other starts, then runs the next pattern', async () => {
    const refused: StepAnswer = { ok: true, text: '', stepId: 's', outcome: 'not-offered', references: [], findings: [] };
    const { handle, calls, notes } = handleOf(plenty(), { widened: [key('Alpha', 'alpha-2')], patternAnswer: (call) => (call === 0 ? refused : { ...refused, outcome: 'ok' }) });
    await lookForMePlan(selection, [preset('p', 'Alpha'), preset('q', 'Alpha')], PLAN_CONSTANTS, { ...widenToBeta, neighbourTypes: ['Alpha'] })(handle);
    expect(notes).toEqual([['run-patterns', { code: 'not-offered', position: 0 }]]);
    expect(patternCallsOf(calls).map((call) => call.name)).toEqual([packPatternToolName(0), packPatternToolName(1), packPatternToolName(1)]);
  });

  it('takes no further call once the run has ended or waits', async () => {
    for (const code of ['run-stopped', 'run-waiting'] as const) {
      const { handle, calls, notes } = handleOf(plenty(), { patternAnswer: () => ({ ok: false, code }) });
      await lookForMePlan(selection, [preset('p', 'Alpha'), preset('q', 'Alpha')], PLAN_CONSTANTS)(handle);
      expect(patternCallsOf(calls)).toHaveLength(1);
      expect(notes).toEqual([]);
    }
  });

  it('takes no further call once the run is cancelled', async () => {
    const run = handleOf(plenty(), {
      patternAnswer: () => {
        run.controller.abort();
        return { ok: true, text: '', stepId: 's', outcome: 'ok', references: [], findings: [] };
      },
    });
    await lookForMePlan(selection, [preset('p', 'Alpha'), preset('q', 'Alpha')], PLAN_CONSTANTS, { ...widenToBeta, neighbourTypes: [] })(run.handle);
    expect(patternCallsOf(run.calls)).toHaveLength(1);
  });

  it('makes at most the plan\'s starts per pattern for every pattern it considers, so a run\'s pattern calls are bounded', async () => {
    const widened = Array.from({ length: 10 }, (_unused, index) => key('Alpha', `alpha-${index + 2}`));
    const patterns = Array.from({ length: PLAN_CONSTANTS.patternsMax + 2 }, (_unused, index) => preset(`p${index}`, 'Alpha'));
    const { handle, calls, notes } = handleOf({ reads: 10_000, entries: 10_000, references: 1_000_000 }, { widened });
    await lookForMePlan(selection, patterns, PLAN_CONSTANTS, { ...widenToBeta, neighbourTypes: ['Alpha'] })(handle);
    expect(patternCallsOf(calls)).toHaveLength(PLAN_CONSTANTS.patternsMax * PLAN_CONSTANTS.anchorsPerPattern);
    expect(notes).toContainEqual(['run-patterns', { code: 'over-plan-limit', count: { quality: 'exact', value: 2 } }]);
  });
});
