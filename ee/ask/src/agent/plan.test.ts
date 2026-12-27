import { AGENT_RUN_SELECTION_MAX, type PackPattern } from '@neburyx/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { RunHandle, RunPlan } from '../agent-run/lifecycle.js';
import { descriptorFault, type PlanStep } from '../agent-run/model.js';
import { AGENT_PLAN_DESCRIPTOR, lookForMePlan, packPatternToolName, PLAN_CONSTANTS, planVersionOf, RANKING_VERSION, selectionOf, type PlanConstants, type PlanPattern, type PatternBound, type PlanSelection, type WidenScope } from './plan.js';

const selection: PlanSelection = { entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], relationships: [] };

describe('the plan of a start', () => {
  it('is built by a factory of the selection, the patterns, the constants, the widening, the bounds, the heavy share and whether the selection is counted by what was read, and the plan takes the run handle as its only parameter', () => {
    expectTypeOf(lookForMePlan).parameters.toEqualTypeOf<[PlanSelection, readonly PlanPattern[], PlanConstants, (WidenScope | undefined)?, (((position: number) => PatternBound | undefined) | undefined)?, (number | undefined)?, (boolean | undefined)?]>();
    expectTypeOf(lookForMePlan).returns.toEqualTypeOf<RunPlan>();
    expectTypeOf<RunPlan>().parameters.toEqualTypeOf<[RunHandle]>();
    // the plan's constants hold no limit of the run, and the selection bound is the contract's
    expectTypeOf<keyof PlanConstants>().toEqualTypeOf<'selectionMax' | 'patternsMax' | 'widenHops' | 'widenPage' | 'widenWindowsDays' | 'widenReads' | 'readsReserve' | 'patternPage' | 'anchorsPerPattern' | 'cycleLength' | 'rankTop' | 'rankSeed' | 'flowWindow' | 'flowMinLinks' | 'flowMaxDelaySeconds' | 'leadsShown'>();
    expect(PLAN_CONSTANTS.selectionMax).toBe(AGENT_RUN_SELECTION_MAX);
    expect(lookForMePlan(selection, [], PLAN_CONSTANTS)).toHaveLength(1);
  });

  it('reaches the run only through its handle, and of the handle only its step, its notes, its signal and what it has left, with the selection as the read\'s arguments', async () => {
    const touched: string[] = [];
    const calls: unknown[] = [];
    const signal = new AbortController().signal;
    const handle = new Proxy({} as RunHandle, {
      get: (_target, name) => {
        touched.push(String(name));
        if (name === 'note') return async () => ({ ok: true });
        if (name === 'signal') return signal;
        if (name === 'remaining') return () => ({ reads: 40, entries: 20, references: 2000, held: 1, analyses: [] });
        return name === 'step' ? async (...given: unknown[]) => (calls.push(given), { ok: true, text: '', stepId: 's', outcome: 'ok', references: [], findings: [] }) : undefined;
      },
    });
    const plan = lookForMePlan(selection, [], PLAN_CONSTANTS);
    expect(await (plan as (...given: unknown[]) => Promise<unknown>)(handle, 'an extra argument')).toBe('finished');
    expect(new Set(touched)).toEqual(new Set(['step', 'note', 'signal', 'remaining']));
    expect(calls).toEqual([['read-selection', { callId: 'read-selection', name: 'get_elements', args: { entities: selection.entities, relationships: [] } }, undefined]]);
  });

  it('never declares found-nothing when the read of the selection did not complete: the check did not complete, so the run is finished', async () => {
    const refused = { signal: new AbortController().signal, step: async () => ({ ok: true, text: '', stepId: 's', outcome: 'refused', references: [], findings: [] }), note: async () => ({ ok: true }), remaining: () => ({ reads: 40, entries: 20, references: 2000, held: 0, analyses: [] }) } as unknown as RunHandle;
    expect(await lookForMePlan(selection, [], PLAN_CONSTANTS)(refused)).toBe('finished');
  });

  it('refuses an empty selection and one above its constant', () => {
    expect(() => lookForMePlan({ entities: [], relationships: [] }, [], PLAN_CONSTANTS)).toThrow(RangeError);
    expect(() => lookForMePlan(selection, [], { ...PLAN_CONSTANTS, selectionMax: 0 })).toThrow(RangeError);
  });

  it('reads the keys of a view into the selection, and none of a derived relationship, another source or a repeat', () => {
    const w1 = JSON.stringify(['node', 'demo', 'widget', 'W-1']);
    const w2 = JSON.stringify(['node', 'demo', 'widget', 'W-2']);
    expect(selectionOf([w1, JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'W-1', 'P-1', 'L-1']), JSON.stringify(['edge', 'demo', 'aggregate', 'MADE_FROM', w1, w2])], 'demo')).toEqual({
      entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }],
      relationships: [
        { form: 'stored', sourceId: 'demo', type: 'MADE_FROM', from: 'W-1', to: 'P-1', stableId: 'L-1' },
        { form: 'aggregate', sourceId: 'demo', type: 'MADE_FROM', from: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, to: { sourceId: 'demo', entityType: 'widget', stableId: 'W-2' } },
      ],
    });
    for (const keys of [[JSON.stringify(['edge', 'demo', 'derived', 'rule-1', w1, w2])], [JSON.stringify(['node', 'other', 'widget', 'W-1'])], [w1, w1]]) expect(selectionOf(keys, 'demo')).toBeUndefined();
  });
});

/** A handle that records the plan's steps and notes, and answers each pattern call with the outcome the test gives it. */
function recorder(answerOf: (position: number) => string = () => 'not-offered') {
  const log: unknown[] = [];
  const handle: RunHandle = {
    signal: new AbortController().signal,
    wait: async () => ({ ok: false, code: 'invalid-wait' }),
    step: async (key, call, tag) => {
      log.push(['step', key, call.name, tag]);
      // the selection read returns the selected entity, so each pattern of its type has a start
      return { ok: true, text: '', stepId: `s${log.length}`, outcome: (tag === undefined ? 'ok' : answerOf(tag.position)) as 'ok', references: key === 'read-selection' ? [JSON.stringify(['node', 'demo', 'widget', 'W-1'])] : [], findings: [] };
    },
    // the notes of the steps before the analyses: the analysis step notes its own tools, which this recorder does not install
    note: async (key, outcome) => (key !== 'run-patterns' && key !== 'read-selection' && key !== 'widen' ? undefined : log.push(['note', key, outcome]), { ok: true }),
    setLeads: async () => ({ ok: true }),
    remaining: () => ({ reads: 40, entries: 20, references: 2000, held: 0, analyses: [] }),
  };
  return { handle, log };
}

const preset = (id: string, anchorType = 'widget'): PackPattern => ({ id, label: `Label ${id}`, anchorType, form: { kind: 'preset', template: 'shared-attribute', parameters: { anchor: anchorType, attribute: 'part', via: 'MADE_FROM' } } });
const definition = (id: string, steps: unknown[] = [{ direction: 'out', relationshipTypes: ['MADE_FROM'], arrivesAt: 'part' }]): PackPattern => ({ id, label: `Label ${id}`, anchorType: 'widget', form: { kind: 'definition', definition: { anchorType: 'widget', steps } as never } });

describe('the version of the plan', () => {
  const steps: readonly PlanStep[] = AGENT_PLAN_DESCRIPTOR.steps;

  it('fits the descriptor\'s version rule and is the descriptor\'s', () => {
    expect(AGENT_PLAN_DESCRIPTOR.version).toBe(planVersionOf(steps, PLAN_CONSTANTS, RANKING_VERSION));
    expect(descriptorFault(AGENT_PLAN_DESCRIPTOR, 20)).toBeUndefined();
    expect(AGENT_PLAN_DESCRIPTOR.version).toMatch(/^[A-Za-z0-9._:/-]{1,64}$/);
  });

  it('changes when the steps, a constant or the ranking function\'s version changes', () => {
    const base = planVersionOf(steps, PLAN_CONSTANTS, RANKING_VERSION);
    const changed = [
      planVersionOf([...steps, { key: 'rank', producesLeads: true }], PLAN_CONSTANTS, RANKING_VERSION),
      planVersionOf([...steps].reverse(), PLAN_CONSTANTS, RANKING_VERSION),
      planVersionOf(steps.map((step, at) => (at === 0 ? { ...step, producesLeads: true } : step)), PLAN_CONSTANTS, RANKING_VERSION),
      planVersionOf(steps, { ...PLAN_CONSTANTS, patternsMax: PLAN_CONSTANTS.patternsMax + 1 }, RANKING_VERSION),
      planVersionOf(steps, { ...PLAN_CONSTANTS, selectionMax: PLAN_CONSTANTS.selectionMax - 1 }, RANKING_VERSION),
      planVersionOf(steps, PLAN_CONSTANTS, `${RANKING_VERSION}.next`),
    ];
    for (const version of changed) expect(version).not.toBe(base);
    expect(new Set(changed).size).toBe(changed.length);
  });

  it('changes when any one of its constants changes', () => {
    const base = planVersionOf(steps, PLAN_CONSTANTS, RANKING_VERSION);
    const changedOf = (value: unknown): unknown => (typeof value === 'number' ? value + 1 : typeof value === 'string' ? `${value}.next` : Array.isArray(value) ? [...(value as readonly number[]), 1] : value);
    const keys = Object.keys(PLAN_CONSTANTS) as (keyof PlanConstants)[];
    const versions = keys.map((key) => planVersionOf(steps, { ...PLAN_CONSTANTS, [key]: changedOf(PLAN_CONSTANTS[key]) } as PlanConstants, RANKING_VERSION));
    for (const version of versions) expect(version).not.toBe(base);
    expect(new Set(versions).size).toBe(keys.length);
  });

  it('is pinned with its step keys, so no constant, step or ranking changes without this test, and is not the version of the first attempt', () => {
    expect(AGENT_PLAN_DESCRIPTOR.version).toBe('look-for-me:e56d72d7211ebfda28273b28');
    expect(AGENT_PLAN_DESCRIPTOR.version).not.toBe('look-for-me:5fbdfbcba8334b8954ca7bff');
    expect(steps.map((step) => [step.key, step.producesLeads])).toEqual([["read-selection", false], ["widen", false], ["run-patterns", false], ["find-cycles", false], ["rank-and-group", true], ["flow-summary", false], ["shared-identifiers", false]]);
  });

  it('is the same for two packs: no list of patterns goes into it', () => {
    const first = lookForMePlan(selection, [preset('a'), definition('b')], PLAN_CONSTANTS);
    const second = lookForMePlan(selection, [preset('c')], PLAN_CONSTANTS);
    expect(first).not.toBe(second);
    expect(planVersionOf(steps, PLAN_CONSTANTS, RANKING_VERSION)).toBe(AGENT_PLAN_DESCRIPTOR.version);
  });
});

describe('the pack\'s patterns in the plan', () => {
  it('notes no-pattern-defined for a pack with none, makes no pattern call and still finishes', async () => {
    const { handle, log } = recorder();
    expect(await lookForMePlan(selection, [], PLAN_CONSTANTS)(handle)).toBe('finished');
    expect(log).toEqual([['step', 'read-selection', 'get_elements', undefined], ['note', 'widen', { code: 'nothing-to-widen-along' }], ['note', 'run-patterns', { code: 'no-pattern-defined' }]]);
  });

  it('calls each pattern in the pack\'s order with its position, and notes not-offered with the position for one the run does not offer', async () => {
    const { handle, log } = recorder((position) => (position === 1 ? 'not-offered' : 'ok'));
    await lookForMePlan(selection, [preset('a'), definition('b'), preset('c')], PLAN_CONSTANTS)(handle);
    expect(log.slice(1)).toEqual([
      ['note', 'widen', { code: 'nothing-to-widen-along' }],
      ['step', 'run-patterns', packPatternToolName(0), { position: 0 }],
      ['step', 'run-patterns', packPatternToolName(1), { position: 1 }],
      ['note', 'run-patterns', { code: 'not-offered', position: 1 }],
      ['step', 'run-patterns', packPatternToolName(2), { position: 2 }],
    ]);
    expect(JSON.stringify(log)).not.toMatch(/Label|widget|MADE_FROM/);
  });

  it('notes invalid-definition with the position for a definition outside its schema, a preset of no known template and a compile the gate refused, no-anchor-parameter for a preset with no start, and runs the others', async () => {
    const { handle, log } = recorder((position) => (position === 4 ? 'invalid-arguments' : 'ok'));
    const unknownTemplate: PackPattern = { ...preset('x'), form: { kind: 'preset', template: 'no-such-template' as never, parameters: { anchor: 'widget' } } };
    await lookForMePlan(selection, [definition('bad', []), unknownTemplate, preset('noStart', ''), preset('good'), definition('refused')], PLAN_CONSTANTS)(handle);
    const notes = log.filter((entry) => (entry as unknown[])[0] === 'note' && (entry as unknown[])[1] === 'run-patterns');
    expect(notes).toEqual([0, 1, 2, 4].map((position) => ['note', 'run-patterns', { code: position === 2 ? 'no-anchor-parameter' : 'invalid-definition', position }]));
    expect(log.filter((entry) => (entry as unknown[])[0] === 'step').map((entry) => (entry as unknown[])[3])).toEqual([undefined, { position: 3 }, { position: 4 }]);
  });

  it('holds no pattern name, anchor type or parameter value in its code', async () => {
    const { readFile } = await import('node:fs/promises');
    const code = await readFile(new URL('./plan.ts', import.meta.url), 'utf8');
    for (const word of ['shared-attribute', 'linked-entities', 'anchor:', 'via']) expect(code.includes(`'${word}'`)).toBe(false);
  });
});
