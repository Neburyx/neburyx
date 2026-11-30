// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { columnsOfTab } from './columns.js';
import type { ColumnFilter, TabNarrowing } from './filter-model.js';
import { narrowingDrops } from './narrowing-drops.js';

const values: ColumnFilter = { kind: 'values', chosen: [{ value: 'a' }] };
const narrowing = (search: string, ...columns: string[]): TabNarrowing => ({ search, filters: new Map(columns.map((column) => [column, values])) });
const property = { key: 'property-a' };
const offered = columnsOfTab('entities', [property]);
const names = new Map(offered.map((spec) => [spec.id, spec.label]));
const shown = offered.filter((spec) => spec.id !== 'source');
const filterable = new Set(shown.map((spec) => spec.id));
const input = { tab: 'entities' as const, names, shown, filterable, choices: { entities: {}, relationships: {} }, unsure: false, mask: undefined };

describe('what the search and the filters of a tab lose', () => {
  it('keeps everything while every filtered column is shown and offers its funnel', () => {
    const kept = narrowing('a', 'type', 'property:property-a');
    expect(narrowingDrops({ ...input, narrowing: kept })).toEqual({ narrowing: kept, note: undefined, toldSort: false });
  });

  it('drops the filter of a column turned off and names it', () => {
    const drops = narrowingDrops({ ...input, narrowing: narrowing('', 'type', 'property:property-a'), choices: { entities: { 'property:property-a': false }, relationships: {} } });
    expect([...drops.narrowing.filters.keys()]).toEqual(['type']);
    expect(drops.note).toBe('property-a was turned off, so its filter was cleared.');
  });

  it('drops without a word the filter of a property that left the tab, but not while the graph is read again', () => {
    const left = narrowing('', 'property:property-b');
    expect(narrowingDrops({ ...input, narrowing: left })).toEqual({ narrowing: narrowing(''), note: undefined, toldSort: false });
    expect(narrowingDrops({ ...input, narrowing: left, unsure: true }).narrowing).toBe(left);
  });

  it('drops the filter of a column that took a masked value and lost its funnel', () => {
    const drops = narrowingDrops({ ...input, narrowing: narrowing('', 'property:property-a'), filterable: new Set(['type']) });
    expect(drops.narrowing.filters.size).toBe(0);
    expect(drops.note).toBe('Masking is on, so the filter on property-a was cleared.');
  });

  it('drops, as the mask turns on, the filters on personal data, listed or not, and a search that matched it, counting the sort', () => {
    const drops = narrowingDrops({ ...input, narrowing: narrowing('holder', 'entity', 'property:property-a', 'type'), shown: shown.filter((spec) => spec.property === undefined), unsure: true, mask: { personal: new Set(['entity', 'property:property-a']), searchMatched: true, sortCleared: true } });
    expect([...drops.narrowing.filters.keys()]).toEqual(['type']);
    expect(drops.narrowing.search).toBe('');
    expect(drops.note).toBe('Masking is on, so 2 filters, the search and the sort were cleared.');
    expect(drops.toldSort).toBe(true);
  });

  it('keeps a search that matched no personal data as the mask turns on', () => {
    const kept = narrowing('a');
    expect(narrowingDrops({ ...input, narrowing: kept, mask: { personal: new Set(['entity']), searchMatched: false, sortCleared: false } })).toEqual({ narrowing: kept, note: undefined, toldSort: false });
  });
});
