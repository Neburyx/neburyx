import { describe, expect, it } from 'vitest';
import { CANVAS_CAUSES, gaps, PAIRS, TABLE_CAUSES, type Pair } from './pair-matrix.ts';

describe('the pair matrix of the table checks', () => {
  it('holds every pair of two canvas causes, of a canvas and a table cause and of two table causes, each once', () => {
    const required: Pair[] = [];
    for (const one of CANVAS_CAUSES) for (const other of CANVAS_CAUSES) if (one < other) required.push([one, other]);
    for (const one of CANVAS_CAUSES) for (const other of TABLE_CAUSES) required.push([one, other]);
    for (const one of TABLE_CAUSES) for (const other of TABLE_CAUSES) if (one < other) required.push([one, other]);
    expect(gaps(required, PAIRS)).toEqual({ missing: [], repeated: [] });
    expect(PAIRS).toHaveLength(45 + 50 + 10);
  });

  it('holds the table pairs the plan names: sort with filter, search, grouping and drill; filter with search, grouping and drill; search with grouping and drill; grouping with drill', () => {
    const named: Pair[] = [
      ['sort', 'column filter'], ['sort', 'search'], ['sort', 'grouping with a fold'], ['sort', 'drill'],
      ['column filter', 'search'], ['column filter', 'grouping with a fold'], ['column filter', 'drill'],
      ['search', 'grouping with a fold'], ['search', 'drill'], ['grouping with a fold', 'drill'],
    ];
    expect(gaps(named, PAIRS).missing).toEqual([]);
  });

  it('(canary) names a pair left out and a pair held twice', () => {
    const [first, second] = PAIRS;
    if (first === undefined || second === undefined) throw new Error('NO_PAIRS');
    expect(gaps(PAIRS, PAIRS.slice(1)).missing).toEqual([[...first].sort().join(' + ')]);
    expect(gaps(PAIRS, [...PAIRS, second]).repeated).toEqual([[...second].sort().join(' + ')]);
  });
});
