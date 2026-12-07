import { agentCheckedListResponseSchema, type AgentCheckedListItem, type AgentRunEntry } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { checkedListOf } from './checked-list.js';
import { SOURCE, call, finishedRun, key, step } from './checked-list-test-support.js';
import type { RunRow } from './model.js';

const edge = (id: string): string => JSON.stringify(['edge', SOURCE, 'stored', 'LINKS', 'a', 'b', id]);
const lead = (position?: number): RunRow['leads'][number] => ({ reason: 'shared-connection', references: [key('l')], ...(position === undefined ? {} : { finding: { position, partial: false, notDone: [], size: { quality: 'exact', value: 1 } } }) });

/** The list as the route answers it: the contract's strict parser decides, so a figure it would refuse fails here too. */
const listOf = (row: RunRow): ReturnType<typeof checkedListOf> => agentCheckedListResponseSchema.parse(checkedListOf(row, undefined));
const item = (row: RunRow, checkId: string): AgentCheckedListItem | undefined => listOf(row).items.find((each) => each.checkId === checkId);

describe('a check carries only the figures its record holds, each with its kind and label', () => {
  it('puts no number where the record holds none: no fixed count of the patterns past the limit without one, no finding of an analysis', () => {
    const noCount = finishedRun({ summary: [step('run-patterns', 'done', [{ code: 'pattern-called', position: 0, stepId: 'step-4' }, { code: 'over-plan-limit' }])] });
    expect(item(noCount, 'run-patterns:past-limit')?.figures).toEqual([]);
    const counted = finishedRun({ summary: [step('run-patterns', 'done', [{ code: 'pattern-called', position: 0, stepId: 'step-4' }, { code: 'over-plan-limit', count: { quality: 'exact', value: 4 } }])] });
    expect(item(counted, 'run-patterns:past-limit')?.figures).toEqual([{ kind: 'fixed', unit: 'patterns', count: { quality: 'exact', value: 4 } }]);
    const analysed = finishedRun({ summary: [step('find-cycles', 'done', undefined)], entries: [call('step-5', 'find-cycles', 'ok', { kind: 'analysis', references: [key('x'), edge('e1')] })] });
    expect(item(analysed, 'find-cycles')).toMatchObject({ state: 'completed', figures: [] });
  });

  it('shows the counts of leads not shown and of findings dropped in no figure, and labels the leads shown lowerBound with leads-cut once some were not shown', () => {
    const cut = finishedRun({
      summary: [step('rank-and-group', 'done', [{ code: 'dropped-no-citable-element', count: { quality: 'exact', value: 37 } }, { code: 'leads-not-shown', count: { quality: 'exact', value: 41 } }], true)],
      entries: [call('step-6', 'rank-and-group', 'ok', { kind: 'analysis' })],
      leads: Array.from({ length: 10 }, () => lead()),
    });
    const ranked = item(cut, 'rank-and-group');
    expect(ranked).toMatchObject({ state: 'partial', notDone: ['leads-cut'], figures: [{ kind: 'finding', unit: 'leads', count: { quality: 'lowerBound', value: 10 }, withinInput: true }] });
    const values = JSON.stringify(listOf(cut));
    expect(values).not.toContain('37');
    expect(values).not.toContain('41');
    const whole = finishedRun({ summary: [step('rank-and-group', 'done', undefined, true)], entries: [call('step-6', 'rank-and-group', 'ok', { kind: 'analysis' })], leads: [lead(), lead()] });
    expect(item(whole, 'rank-and-group')).toMatchObject({ state: 'completed', figures: [{ kind: 'finding', unit: 'leads', count: { quality: 'exact', value: 2 }, withinInput: true }] });
  });

  it('gives no leads figure when the lead step returned no result', () => {
    const failed = finishedRun({ summary: [step('run-patterns', 'done', [{ code: 'pattern-called', position: 0, stepId: 'step-4' }]), step('rank-and-group', 'failed', undefined, true)], entries: [call('step-4', 'run-patterns', 'ok', { kind: 'pattern' }), call('step-6', 'rank-and-group', 'failed', { kind: 'analysis' })] });
    expect(item(failed, 'run-patterns:0')?.figures.some((figure) => figure.unit === 'leads')).toBe(false);
  });

  it('counts a read check\'s elements per kind from its keys, once each, and gives an analysis none', () => {
    const row = finishedRun({
      summary: [step('read-selection', 'done'), step('widen', 'done'), step('find-cycles', 'done')],
      entries: [
        call('step-1', 'read-selection', 'ok', { references: [key('a'), key('b')] }),
        call('step-2', 'widen', 'ok', { references: [key('a'), edge('e1'), edge('e2')] }),
        call('step-3', 'widen', 'ok', { references: [edge('e2'), edge('e3'), key('c')] }),
        call('step-5', 'find-cycles', 'ok', { kind: 'analysis', references: [key('a'), edge('e1')] }),
      ],
    });
    expect(item(row, 'read-selection')?.figures).toEqual([{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 2 } }]);
    expect(item(row, 'widen')?.figures).toEqual([
      { kind: 'read', unit: 'entities', count: { quality: 'exact', value: 2 } },
      { kind: 'read', unit: 'relationships', count: { quality: 'exact', value: 3 } },
      { kind: 'work', unit: 'calls', count: { quality: 'exact', value: 2 } },
    ]);
    expect(item(row, 'find-cycles')?.figures.some((figure) => figure.kind === 'read')).toBe(false);
  });
});

describe('a partial check says what it did not do; a failed check has no result', () => {
  it('names the page limit and the read budget, and leaves the amount unread unknown, never exact', () => {
    const row = finishedRun({
      summary: [step('widen', 'partial', [{ code: 'widening-stopped-at-budget', count: { quality: 'exact', value: 3 } }])],
      entries: [call('step-2', 'widen', 'ok', { reached: 'pages' })],
    });
    const widen = item(row, 'widen');
    expect(widen?.state).toBe('partial');
    expect(widen?.notDone).toEqual(['page-limit', 'read-budget']);
    expect(widen?.figures.filter((figure) => figure.kind === 'source')).toEqual([{ kind: 'source', unit: 'unread', count: { quality: 'unknown' } }]);
  });

  it('says how many of a pattern\'s starting points it searched when the plan could not afford the rest', () => {
    const row = finishedRun({
      summary: [step('run-patterns', 'partial', [
        { code: 'pattern-called', position: 0, stepId: 'p1' },
        { code: 'pattern-called', position: 0, stepId: 'p2' },
        { code: 'pattern-called', position: 0, stepId: 'p3' },
        { code: 'over-allowance', position: 0, count: { quality: 'exact', value: 1 } },
      ])],
      entries: ['p1', 'p2', 'p3'].map((id) => call(id, 'run-patterns', 'ok', { kind: 'pattern' })),
    });
    const pattern = item(row, 'run-patterns:0');
    expect(pattern).toMatchObject({ state: 'partial', notDone: ['over-limit'] });
    expect(pattern?.figures).toContainEqual({ kind: 'work', unit: 'starts', count: { quality: 'exact', value: 3 }, of: 4 });
  });

  it('names a stopped analysis and a deadline from the tool\'s codes', () => {
    const row = finishedRun({ summary: [step('find-cycles', 'partial')], entries: [call('step-5', 'find-cycles', 'partial', { kind: 'analysis', codes: ['limit-cycles', 'deadline'] })] });
    expect(item(row, 'find-cycles')?.notDone).toEqual(['deadline', 'stopped']);
  });

  it('carries only the tool\'s code on a failed check, no figure and no partial result', () => {
    const row = finishedRun({ summary: [step('widen', 'failed')], entries: [call('step-2', 'widen', 'failed', { codes: ['unexpected-error'], references: [key('a')] })] });
    expect(item(row, 'widen')).toEqual({ checkId: 'widen', version: { plan: 'plan.1' }, state: 'failed', failure: 'unexpected-error', figures: [] });
    const unnamed = finishedRun({ summary: [step('widen', 'failed')], entries: [call('step-2', 'widen', 'failed')] });
    expect(item(unnamed, 'widen')?.failure).toBe('unknown');
  });

  it('lists a failed call among a partial check\'s not-done codes, and never says there is no result', () => {
    const row = finishedRun({ summary: [step('widen', 'partial')], entries: [call('step-2', 'widen'), call('step-3', 'widen', 'failed', { codes: ['unexpected-error'] })] });
    const widen = item(row, 'widen');
    expect(widen?.state).toBe('partial');
    expect(widen?.notDone).toContain('call-failed');
    expect(widen?.failure).toBeUndefined();
  });

  it('says a cut widening left part of the neighbours unread, and never names a budget the record does not carry', () => {
    const row = finishedRun({ summary: [step('widen', 'partial', [{ code: 'widening-cut' }])], entries: [call('step-2', 'widen')] });
    expect(item(row, 'widen')?.notDone).toEqual(['part-not-read']);
  });

  it('keeps a pattern whose wait ended with no call not run, and partial only beside a call of it that returned a result', () => {
    const waitOnly = finishedRun({ summary: [step('run-patterns', 'not run', [{ code: 'wait-not-held', position: 0 }])], entries: [] });
    expect(item(waitOnly, 'run-patterns:0')).toMatchObject({ state: 'not-run', reason: 'not-reached' });
    const afterCall = finishedRun({ summary: [step('run-patterns', 'done', [{ code: 'pattern-called', position: 0, stepId: 'p1' }, { code: 'wait-not-held', position: 0 }])], entries: [call('p1', 'run-patterns', 'ok', { kind: 'pattern' })] });
    expect(item(afterCall, 'run-patterns:0')).toMatchObject({ state: 'partial', notDone: ['wait-not-held'] });
  });

  it('says only that part was not done when the record names nothing more', () => {
    const row = finishedRun({ summary: [step('read-selection', 'partial')], entries: [call('step-1', 'read-selection', 'partial')] });
    expect(item(row, 'read-selection')?.notDone).toEqual(['incomplete']);
  });
});

describe('the header counts checks by state', () => {
  it('equals the number of items of each state and has no entry for a state with none, apart from the run\'s count of steps', () => {
    const run = finishedRun();
    const list = listOf(run);
    for (const state of ['completed', 'partial', 'failed', 'not-run'] as const) {
      const count = list.items.filter((each) => each.state === state).length;
      expect(list.counts[state]).toBe(count === 0 ? undefined : count);
    }
    const calls: AgentRunEntry[] = [call('step-1', 'read-selection')];
    const onlyDone = listOf(finishedRun({ summary: [step('read-selection', 'done')], entries: calls, usage: { ...run.usage, steps: 6 } }));
    expect(onlyDone.counts).toEqual({ completed: 1 });
  });
});
