import { describe, expect, it } from 'vitest';
import type { FilterKind, GraphProperty } from '@neburyx/contracts';
import { aggregateOrigin } from './copy.js';
import { isNumericColumn } from './property-cells.js';
import { blankKey, instantKey, numberKey, partsKey, propertySortKind, sortRows, sortUnderMask, textKey, wordsKey, type SortKey } from './sort-keys.js';
import type { SortDirection } from '../state/presentation-state.js';
import { PACKS, packOf } from './table-kit.js';

interface Row {
  readonly id: string;
  readonly key: SortKey;
}

const rows = (...keys: readonly SortKey[]): readonly Row[] => keys.map((key, at) => ({ id: `r${at}`, key }));
const sorted = (list: readonly Row[], direction: SortDirection): string[] => sortRows(list, (row) => row.key, direction).map((row) => row.id);
const property = (key: string, value: unknown, dataClass: GraphProperty['dataClass']): GraphProperty => ({ key, value, dataClass, masked: false });

describe('ordering cells by their words', () => {
  it('ignores case, reads digits as numbers, and lets the exact text decide between two that read the same', () => {
    const list = rows(textKey('AC-10'), textKey('ac-2'), textKey('AC-2'), textKey('b'), textKey('A'));
    expect(sorted(list, 'ascending')).toEqual(['r4', 'r2', 'r1', 'r0', 'r3']);
    expect(sorted(list, 'descending')).toEqual(['r3', 'r0', 'r1', 'r2', 'r4']);
  });

  it('keeps rows that compare equal in the order they came, in both directions', () => {
    const list = rows(textKey('same'), textKey('other'), textKey('same'), textKey('same'));
    expect(sorted(list, 'ascending')).toEqual(['r1', 'r0', 'r2', 'r3']);
    expect(sorted(list, 'descending')).toEqual(['r0', 'r2', 'r3', 'r1']);
  });
});

describe('ordering cells by their numbers', () => {
  it('compares whole numbers beyond the safe range exactly, decimals by value, and JavaScript numbers with decimal text', () => {
    const list = rows(numberKey('9007199254740993', ''), numberKey('9007199254740992', ''), numberKey(-1.5, ''), numberKey('10', ''), numberKey(2, ''), numberKey('-1.25', ''));
    expect(sorted(list, 'ascending')).toEqual(['r2', 'r5', 'r4', 'r3', 'r1', 'r0']);
    expect(sorted(list, 'descending')).toEqual(['r0', 'r1', 'r3', 'r4', 'r5', 'r2']);
  });

  it('orders instants by time', () => {
    const list = rows(instantKey(Date.parse('2026-01-02T00:00:00Z'), ''), instantKey(Date.parse('2025-12-31T23:59:59Z'), ''));
    expect(sorted(list, 'ascending')).toEqual(['r1', 'r0']);
  });

  it('puts a value that cannot be read as the column kind after the readable ones, by its words, and before the blanks', () => {
    const list = rows({ kind: 'number', value: 'n/a', text: 'n/a' }, blankKey('empty'), numberKey(3, '3'), numberKey(1, '1'));
    expect(sorted(list, 'ascending')).toEqual(['r3', 'r2', 'r0', 'r1']);
    expect(sorted(list, 'descending')).toEqual(['r2', 'r3', 'r0', 'r1']);
  });
});

describe('ordering dates, times and booleans', () => {
  const at = (kind: FilterKind, value: string): SortKey => ({ kind, value, text: value });

  it('orders zoned times as instants across offsets, and local dates and times by their written moment', () => {
    expect(sorted(rows(at('dateTime', '2026-01-01T10:00:00+02:00'), at('dateTime', '2026-01-01T09:00:00Z')), 'ascending')).toEqual(['r0', 'r1']);
    expect(sorted(rows(at('date', '2026-03-01'), at('date', '2026-02-28')), 'ascending')).toEqual(['r1', 'r0']);
    expect(sorted(rows(at('localTime', '10:00:00.5'), at('localTime', '10:00:00.25')), 'ascending')).toEqual(['r1', 'r0']);
  });

  it('puts false before true', () => {
    const list = rows({ kind: 'boolean', value: true, text: 'true' }, { kind: 'boolean', value: false, text: 'false' });
    expect(sorted(list, 'ascending')).toEqual(['r1', 'r0']);
    expect(sorted(list, 'descending')).toEqual(['r0', 'r1']);
  });
});

describe('blank cells', () => {
  it('stand after the values in both directions, empty, unavailable, not mapped and masked in turn, each kind in the order it came', () => {
    const list = rows(blankKey('masked'), textKey('b'), blankKey('notMapped'), blankKey('empty'), textKey('a'), blankKey('unavailable'), blankKey('empty'));
    expect(sorted(list, 'ascending')).toEqual(['r4', 'r1', 'r3', 'r6', 'r5', 'r2', 'r0']);
    expect(sorted(list, 'descending')).toEqual(['r1', 'r4', 'r3', 'r6', 'r5', 'r2', 'r0']);
  });
});

describe('a cell of several values', () => {
  it('compares its parts one after another, a blank or missing part after a value in both directions, and stands as blank only when every part is blank', () => {
    const list = rows(partsKey([textKey('a'), numberKey(2, '2')]), partsKey([textKey('a'), numberKey(1, '1')]), partsKey([blankKey('empty'), blankKey('empty')]), partsKey([textKey('a'), blankKey('empty')]), partsKey([textKey('a')]));
    expect(sorted(list, 'ascending')).toEqual(['r1', 'r0', 'r3', 'r4', 'r2']);
    expect(sorted(list, 'descending')).toEqual(['r0', 'r1', 'r3', 'r4', 'r2']);
  });

  it('stands with the empty cells, in the order it came, when it has no values at all', () => {
    const list = rows(blankKey('empty'), partsKey([]), partsKey([textKey('a')]), blankKey('notMapped'));
    expect(sorted(list, 'ascending')).toEqual(['r2', 'r0', 'r1', 'r3']);
    expect(sorted(list, 'descending')).toEqual(['r2', 'r0', 'r1', 'r3']);
  });
});

describe('an aggregate origin', () => {
  it('orders by its words alone, so a count that is only estimated or a lower bound is never placed by its number', () => {
    const origins = [aggregateOrigin({ value: 12, quality: 'lowerBound', scope: 'members' }), aggregateOrigin({ value: 9, quality: 'lowerBound', scope: 'members' }), aggregateOrigin({ value: 3, quality: 'estimated', scope: 'members' }), aggregateOrigin({ quality: 'unknown', scope: 'members' })];
    const list = rows(...origins.map(wordsKey));
    // "≥ 12" before "≥ 9" as words; read as numbers it would be the other way. The marks "~" and "≥" stand before letters, so the origin with no number comes last
    expect(sortRows(list, (row) => row.key, 'ascending').map((row) => origins[Number(row.id.slice(1))])).toEqual([origins[2], origins[0], origins[1], origins[3]]);
  });
});

describe.each(PACKS)('the kind a property column of the %s pack is ordered as', (name) => {
  const [first, second] = packOf(name).types;
  const [key = '', other = ''] = first.keys;
  const [third = ''] = second.keys;

  it('is the kind every listing type declares, else the one data class of every loaded value, else words', () => {
    expect(propertySortKind(['number', 'number'], [property(key, 'x', 'text')])).toBe('number');
    expect(propertySortKind(['number', 'date'], [property(key, 3, 'number'), property(key, 4, 'number')])).toBe('text');
    expect(propertySortKind(['number', undefined, 'unknown'], [property(key, 'x', 'text')])).toBe('number');
    expect(propertySortKind([undefined], [property(other, '2026-01-01', 'date'), undefined, { key: other, dataClass: 'unknown', masked: false }])).toBe('date');
    expect(propertySortKind([undefined], [property(third, 'x', 'text'), property(third, 2, 'number')])).toBe('text');
    expect(propertySortKind([], [property(third, 'a@b', 'email')])).toBe('text');
    expect(propertySortKind([], [property(third, 5, 'number'), { ...property(third, 'J•••', 'name'), masked: true }])).toBe('number');
  });

  it('sorts as numbers exactly the columns the table right-aligns as numbers', () => {
    const cases: readonly (readonly [readonly (string | undefined)[], readonly (GraphProperty | undefined)[]])[] = [
      [['number'], []],
      [['number', 'number'], [property(key, 'x', 'text')]],
      [['number', 'date'], [property(key, 1, 'number')]],
      [['unknown'], [property(key, 1, 'number')]],
      [[undefined], [property(key, 1, 'number'), property(key, '2', 'number')]],
      [[undefined], [property(key, 1, 'number'), property(key, 'x', 'text')]],
      [[undefined], [property(key, 1, 'number'), { ...property(key, 'J•••', 'name'), masked: true }]],
      [[], [{ key, dataClass: 'unknown', masked: false }]],
      [[], []],
    ];
    for (const [declared, properties] of cases) expect(propertySortKind(declared, properties) === 'number').toBe(isNumericColumn(declared, properties));
  });

  it('orders the pack\'s own property values by that kind', () => {
    const values = [property(key, '120', 'number'), property(key, 7, 'number'), property(key, '9007199254740993', 'number')];
    const kind = propertySortKind([undefined], values);
    const list = values.map((value, at) => ({ id: `r${at}`, key: { kind, value: value.value, text: String(value.value) } satisfies SortKey }));
    expect(sorted(list, 'ascending')).toEqual(['r1', 'r0', 'r2']);
  });
});

describe('the mask and a sort', () => {
  const personal = (column: string): boolean => column === 'property:secret';

  it('drops a sort on a column of personal data when the mask is on, and keeps any other', () => {
    expect(sortUnderMask({ column: 'property:secret', direction: 'ascending' }, true, personal)).toBeUndefined();
    expect(sortUnderMask({ column: 'property:secret', direction: 'ascending' }, false, personal)).toEqual({ column: 'property:secret', direction: 'ascending' });
    expect(sortUnderMask({ column: 'type', direction: 'descending' }, true, personal)).toEqual({ column: 'type', direction: 'descending' });
    expect(sortUnderMask(undefined, true, personal)).toBeUndefined();
  });
});
