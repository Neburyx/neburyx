import { describe, expect, it } from 'vitest';
import { chooseStarts, logStrings, modelCallSignals, searchableValues, startsOf, stringsOf, valuesFound, type StartCandidate, type StartEnd } from './agent-image-check.js';

const SPLIT = 'startId,stableId\ns-1,e-1\ns-2,e-2\ns-3,e-3\ns-4,e-4\n';

describe('the starts of a split', () => {
  it('refuses a row that has not two columns, and a header that has not two', () => {
    expect(() => startsOf('startId,stableId\ns-1\n')).toThrow('row 1');
    expect(() => startsOf('startId,stableId\ns-1,e-1,positive\n')).toThrow('row 1');
    expect(() => startsOf('startId,stableId,label\ns-1,e-1,x\n')).toThrow('header');
  });

  it('keeps the file order and carries no label', () => {
    const starts = startsOf(SPLIT);
    expect(starts.map((start) => start.startId)).toEqual(['s-1', 's-2', 's-3', 's-4']);
    expect(Object.keys(starts[0] ?? {}).sort()).toEqual(['position', 'stableId', 'startId']);
  });
});

describe('the choice of starts by how their runs end', () => {
  const judgeBy = (ends: Readonly<Record<string, StartEnd>>) => {
    const judged: string[] = [];
    return { judged, judge: (start: StartCandidate) => (judged.push(start.startId), Promise.resolve(ends[start.startId] ?? 'failed')) };
  };

  it('stops at the limit and chooses nothing when no run ends as asked', async () => {
    const { judged, judge } = judgeBy({});
    const chosen = await chooseStarts(startsOf(SPLIT), judge, 2);
    expect(judged).toEqual(['s-1', 's-2']);
    expect(chosen).toEqual({ ends: ['failed', 'failed'] });
  });

  it('takes the first finished and the first found-nothing in order, then stops', async () => {
    const { judged, judge } = judgeBy({ 's-1': 'skipped', 's-2': 'found-nothing', 's-3': 'finished', 's-4': 'finished' });
    const chosen = await chooseStarts(startsOf(SPLIT), judge, 50);
    expect(judged).toEqual(['s-1', 's-2', 's-3']);
    expect(chosen.positive?.startId).toBe('s-3');
    expect(chosen.empty?.startId).toBe('s-2');
    expect(chosen.ends).toEqual(['skipped', 'found-nothing', 'finished']);
  });
});

describe('the scan of the audit for a model call', () => {
  it('finds each planted sign of a model call', () => {
    const planted = [
      { action: 'ai.summary', detail: null },
      { action: 'assistant.route', detail: {} },
      { action: 'ask.question', detail: {} },
      { action: 'assistant.turn.closed', detail: { turn: {} } },
      { action: 'investigation.x', detail: { ai: { modelRef: 'm-1' } } },
      { action: 'assistant.turn.step', detail: { step: { kind: 'ai-summary' } } },
      { action: 'assistant.turn.step', detail: { step: { kind: 'template' } } },
      { action: 'assistant.turn.step', detail: { step: {} } },
      { action: 'agent.run.closed', detail: { run: { cost: { modelCalls: 1 } } } },
    ];
    for (const row of planted) expect(modelCallSignals([row]).length, row.action).toBeGreaterThan(0);
    expect(modelCallSignals(planted)).toContain('agent.run.closed: detail.run.cost.modelCalls = 1');
  });

  it('finds none in an agent run that made no model call', () => {
    const clean = [
      { action: 'agent.run.started', detail: { run: { phase: 'started' } } },
      { action: 'assistant.turn.step', detail: { step: { kind: 'pattern', outcome: 'ok' } } },
      { action: 'agent.run.closed', detail: { run: { phase: 'closed', cost: { reads: 3, modelCalls: 0 } } } },
      { action: 'investigation.delete', detail: null },
    ];
    expect(modelCallSignals(clean)).toEqual([]);
  });
});

describe('the search for a value of the source', () => {
  const properties = [
    { value: 'Value Alpha Seven', masked: false },
    { value: 'secret-name', masked: true },
    { value: '20190301', masked: false },
    { value: 'ab', masked: false },
    { value: 'K-100', masked: false },
    { value: 7, masked: false },
  ];

  it('looks for unmasked strings with a letter, never the stable ID, a number or a masked value', () => {
    expect(searchableValues(properties, 'K-100')).toEqual(['Value Alpha Seven']);
  });

  it('finds a value inside any string of a JSON log and counts it without naming it', () => {
    const log = ['{"event":"request.completed","route":"/v1/me","durationMs":20190301}', '{"event":"x","detail":{"note":"from Value Alpha Seven"}}', 'plain line'].join('\n');
    expect(logStrings(log)).toContain('from Value Alpha Seven');
    expect(logStrings(log)).toContain('plain line');
    expect(valuesFound(['Value Alpha Seven'], logStrings(log))).toBe(1);
    expect(valuesFound(['Value Alpha Seven'], stringsOf({ route: '/v1/me', at: 20190301 }))).toBe(0);
  });
});
