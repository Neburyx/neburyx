// @vitest-environment node
import type { GraphNode, GraphProperty, SourceProfile } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { testProfile } from '../dev/test-profile.js';
import { node, ref } from '../state/test-data.js';
import { entityPropertyCell } from './property-cells.js';
import { blankKey, cutKey, sortRows, textKey, valueKey, countCut, type SortKey } from './sort-keys.js';
import { keyPropertyKey, propertyCellKey } from './sort-rules.js';

const base = testProfile('a', ['one']);
const profile: SourceProfile = { ...base, entityTypes: base.entityTypes.map((entry) => ({ ...entry, properties: ['p'], keyProperties: ['p'] })) };
const item = (properties: readonly GraphProperty[]): GraphNode => ({ ...node('a', 'n1'), ref: ref('a', 'one', 'n1'), properties: [...properties] });
const plain = (value: unknown, masked = false): GraphProperty => ({ key: 'p', value, dataClass: 'text', masked });
const cut = (value: unknown, limit = 1024, masked = false): GraphProperty => ({ ...plain(value, masked), truncated: { limit } });

describe('the cell of a cut property', () => {
  it('carries the start with a "…", and the limit', () => {
    expect(entityPropertyCell(item([cut('Dear claims')]), profile, 'p')).toEqual({ kind: 'value', value: { text: 'Dear claims…', masked: false, cut: { limit: 1024 } } });
  });
  it('carries a left-out value as a cell that is never empty', () => {
    expect(entityPropertyCell(item([cut(undefined, 2048)]), profile, 'p')).toEqual({ kind: 'value', value: { text: '', masked: false, cut: { limit: 2048 }, leftOut: true } });
  });
  it('shows a masked cut value as the mask only, and a whole value as before', () => {
    expect(entityPropertyCell(item([cut('J•••', 1024, true)]), profile, 'p')).toEqual({ kind: 'value', value: { text: 'J•••', masked: true } });
    expect(entityPropertyCell(item([plain('x')]), profile, 'p')).toEqual({ kind: 'value', value: { text: 'x', masked: false } });
  });
});

type Row = { readonly id: string; readonly key: SortKey };
const rows = (...keys: readonly SortKey[]): readonly Row[] => keys.map((key, at) => ({ id: `r${at}`, key }));
const sorted = (list: readonly Row[], direction: 'ascending' | 'descending'): string[] => sortRows(list, (row) => row.key, direction).map((row) => row.id);

describe('sorting cut values', () => {
  const list = rows(textKey('b'), cutKey('x…', 1024), blankKey('empty'), textKey('a'), cutKey('x…', 1024), blankKey('masked'));
  it('puts whole values first, then the cut values in the order they came, then the blanks, in both directions', () => {
    expect(sorted(list, 'ascending')).toEqual(['r3', 'r0', 'r1', 'r4', 'r2', 'r5']);
    expect(sorted(list, 'descending')).toEqual(['r0', 'r3', 'r1', 'r4', 'r2', 'r5']);
  });
  it('counts only the cut values it holds', () => {
    expect(countCut(list, (row) => row.key)).toBe(2);
    expect(countCut(rows(textKey('a')), (row) => row.key)).toBe(0);
  });
  it('keys a cut cell as cut, a masked one as masked, and a left-out key property as cut', () => {
    const kind = 'text' as const;
    expect(propertyCellKey(entityPropertyCell(item([cut('abc')]), profile, 'p'), cut('abc'), kind)).toEqual(cutKey('abc…', 1024));
    expect(propertyCellKey(entityPropertyCell(item([cut('J•', 1024, true)]), profile, 'p'), cut('J•', 1024, true), kind)).toEqual(blankKey('masked'));
    expect(propertyCellKey(entityPropertyCell(item([plain('a')]), profile, 'p'), plain('a'), kind)).toEqual(valueKey(kind, 'a', 'a'));
    expect(keyPropertyKey(item([cut(undefined)]), profile, new Map([['p', kind]]))).toEqual({ parts: [cutKey('', 1024)] });
  });
});
