import { describe, expect, it } from 'vitest';
import { AGENT_RUN_SELECTION_MAX, entityViewKey } from '@neburyx/contracts';
import { startSourceOf } from './run-start.js';

const node = (id: string, sourceId = 'a') => entityViewKey({ sourceId, entityType: 'T', stableId: id });
const derived = (from: string, to: string) => JSON.stringify(['edge', 'a', 'derived', 'rule', node(from), node(to)]);

describe('where a run starts from', () => {
  it('has nothing to start from when the canvas shows nothing', () => {
    expect(startSourceOf([], new Set(), 'a')).toEqual({ kind: 'nothing-loaded' });
  });

  it('has nothing to send when every element is a derived relationship or of another source', () => {
    expect(startSourceOf([derived('1', '2'), node('3', 'b')], new Set(), 'a')).toEqual({ kind: 'nothing-sendable', origin: 'loaded', selected: 0 });
    expect(startSourceOf([node('1'), derived('1', '2')], new Set([derived('1', '2')]), 'a')).toEqual({ kind: 'nothing-sendable', origin: 'selection', selected: 1 });
  });

  it('takes the selection in canvas order, each once, without derived relationships', () => {
    const drawn = [node('1'), derived('1', '2'), node('2'), node('3')];
    expect(startSourceOf(drawn, new Set([node('3'), derived('1', '2'), node('1')]), 'a')).toEqual({ kind: 'ready', origin: 'selection', keys: [node('1'), node('3')], sendable: 2 });
  });

  it('takes what the canvas shows when nothing is selected, and cuts at the most one run takes', () => {
    const drawn = Array.from({ length: AGENT_RUN_SELECTION_MAX + 5 }, (_, index) => node(String(index)));
    const source = startSourceOf([...drawn, drawn[0] ?? ''], new Set(['not-drawn']), 'a');
    expect(source.kind === 'ready' && source.keys).toEqual(drawn.slice(0, AGENT_RUN_SELECTION_MAX));
    expect(source.kind === 'ready' && source.sendable).toBe(AGENT_RUN_SELECTION_MAX + 5);
    expect(source.kind === 'ready' && source.origin).toBe('loaded');
  });
});
