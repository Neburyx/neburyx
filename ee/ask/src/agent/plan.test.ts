import { AGENT_RUN_SELECTION_MAX } from '@neburyx/contracts';
import { describe, expect, expectTypeOf, it } from 'vitest';
import type { RunHandle, RunPlan } from '../agent-run/lifecycle.js';
import { lookForMePlan, PLAN_CONSTANTS, selectionOf, type PlanConstants, type PlanPattern, type PlanSelection } from './plan.js';

const selection: PlanSelection = { entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }], relationships: [] };

describe('the plan of a start', () => {
  it('is built by a factory of the selection, the patterns and the constants, and the plan takes the run handle as its only parameter', () => {
    expectTypeOf(lookForMePlan).parameters.toEqualTypeOf<[PlanSelection, readonly PlanPattern[], PlanConstants]>();
    expectTypeOf(lookForMePlan).returns.toEqualTypeOf<RunPlan>();
    expectTypeOf<RunPlan>().parameters.toEqualTypeOf<[RunHandle]>();
    // the plan's constants hold no limit of the run, and the selection bound is the contract's
    expectTypeOf<keyof PlanConstants>().toEqualTypeOf<'selectionMax'>();
    expect(PLAN_CONSTANTS.selectionMax).toBe(AGENT_RUN_SELECTION_MAX);
    expect(lookForMePlan(selection, [], PLAN_CONSTANTS)).toHaveLength(1);
  });

  it('reaches the run only through its handle, and of the handle only its step, with the selection as the read\'s arguments', async () => {
    const touched: string[] = [];
    const calls: unknown[] = [];
    const handle = new Proxy({} as RunHandle, {
      get: (_target, name) => {
        touched.push(String(name));
        return name === 'step' ? async (...given: unknown[]) => (calls.push(given), { ok: true, text: '', stepId: 's', outcome: 'ok' }) : undefined;
      },
    });
    const plan = lookForMePlan(selection, [], PLAN_CONSTANTS);
    expect(await (plan as (...given: unknown[]) => Promise<unknown>)(handle, 'an extra argument')).toBe('finished');
    expect(touched).toEqual(['step']);
    expect(calls).toEqual([['read-selection', { callId: 'read-selection', name: 'get_elements', args: { entities: selection.entities, relationships: [] } }]]);
  });

  it('declares found-nothing when the read of the selection did not complete', async () => {
    const refused = { step: async () => ({ ok: true, text: '', stepId: 's', outcome: 'refused' }) } as unknown as RunHandle;
    expect(await lookForMePlan(selection, [], PLAN_CONSTANTS)(refused)).toBe('found-nothing');
  });

  it('refuses an empty selection and one above its constant', () => {
    expect(() => lookForMePlan({ entities: [], relationships: [] }, [], PLAN_CONSTANTS)).toThrow(RangeError);
    expect(() => lookForMePlan(selection, [], { selectionMax: 0 })).toThrow(RangeError);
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
