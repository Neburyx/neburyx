import { describe, expect, it } from 'vitest';
import type { FilterKind, GraphProperty } from '@neburyx/contracts';
import { COLUMN_COPY } from './column-copy.js';
import { carriedRows, entryAt, entryHeight, entryOffsets, treeEntries, treeLevel, treeRowCount, treeRowIndex } from './group-tree.js';
import { summarisedColumns, summaryLine, summaryLines, type SummaryCell } from './group-summary.js';
import { maskedEntityColumns } from './sort-rules.js';
import { groupRows, propertyGroupCell, typeGroupCell, type GroupCell } from './row-groups.js';
import type { PropertyCell } from './property-cells.js';
import { PACKS, packNode, packOf } from './table-kit.js';

interface Row {
  readonly key: string;
  readonly cell: GroupCell;
}
const names = (groups: readonly { readonly name: string; readonly rows: readonly Row[] }[]): string[][] => groups.map((group) => [group.name, ...group.rows.map((row) => row.key)]);
const value = (text: string, masked = false): PropertyCell => ({ kind: 'value', value: { text, masked } });
const word = (text: string): PropertyCell => ({ kind: 'word', text });
const values = (...list: readonly unknown[]): SummaryCell[] => list.map((entry) => ({ kind: 'value', value: entry }));

describe.each(PACKS)('the group engine over the %s pack', (packName) => {
  const pack = packOf(packName);
  const [first, second] = pack.types;
  const [key = ''] = first.keys;
  const property = (raw: unknown, dataClass: GraphProperty['dataClass']): GraphProperty => ({ key, value: raw, dataClass, masked: false });
  const cellOf = (raw: unknown, text: string, kind: FilterKind, dataClass: GraphProperty['dataClass'] = 'text', amount = false): GroupCell => propertyGroupCell(value(text), property(raw, dataClass), kind, amount);

  it('puts each row in exactly one group, named groups in the order of their first row, then empty, unavailable and not mapped', () => {
    const rows: Row[] = [
      { key: 'r1', cell: { kind: 'blank', blank: 'notMapped' } },
      { key: 'r2', cell: typeGroupCell(second.type, second.label) },
      { key: 'r3', cell: { kind: 'blank', blank: 'empty' } },
      { key: 'r4', cell: typeGroupCell(first.type, first.label) },
      { key: 'r5', cell: typeGroupCell(second.type, second.label) },
      { key: 'r6', cell: { kind: 'blank', blank: 'unavailable' } },
    ];
    const groups = groupRows(rows, (row) => row.cell);
    expect(names(groups)).toEqual([[second.label, 'r2', 'r5'], [first.label, 'r4'], [COLUMN_COPY.empty, 'r3'], [COLUMN_COPY.unavailable, 'r6'], [COLUMN_COPY.notMapped, 'r1']]);
    expect(groups.flatMap((group) => group.rows)).toHaveLength(rows.length);
    expect(new Set(groups.map((group) => group.key)).size).toBe(groups.length);
    expect(groups.map((group) => group.key).every((groupKey) => groupKey.startsWith('group:'))).toBe(true);
  });

  // a number cell carries separators only in a column with a unit, so a group is named as its cells write it
  it.each([
    ['an amount, with separators', true, ['1,250', '7', '9,007,199,254,740,993']],
    ['a number without a unit, as its cell writes it', false, ['1250', '7', '9007199254740993']],
  ] as const)(`groups ${key} numbers by value (1, 1.0, 1.00 and the text "1.00" together), named as the first row writes it: %s`, (_case, amount, named) => {
    const rows: Row[] = [
      { key: 'a', cell: cellOf(1250, '1250', 'number', 'number', amount) },
      { key: 'b', cell: cellOf('1250.00', '1250.00', 'number', 'number', amount) },
      { key: 'c', cell: cellOf(7, '7', 'number', 'number', amount) },
      { key: 'd', cell: cellOf('9007199254740993', '9007199254740993', 'number', 'number', amount) },
    ];
    expect(names(groupRows(rows, (row) => row.cell))).toEqual([[named[0], 'a', 'b'], [named[1], 'c'], [named[2], 'd']]);
  });

  it('groups words by their exact text, moments by instant, booleans by true and false, and a value of another kind by its words', () => {
    const words = groupRows<Row>(
      [
        { key: 'a', cell: cellOf('AC-1', 'AC-1', 'text') },
        { key: 'b', cell: cellOf('ac-1', 'ac-1', 'text') },
        { key: 'c', cell: cellOf('AC-1', 'AC-1', 'text') },
      ],
      (row) => row.cell,
    );
    expect(names(words)).toEqual([['AC-1', 'a', 'c'], ['ac-1', 'b']]);
    const moments = groupRows<Row>(
      [
        { key: 'a', cell: cellOf('2026-10-28T09:40:12Z', '28 Oct 2026, 09:40:12', 'dateTime', 'dateTime') },
        { key: 'b', cell: cellOf('2026-10-28T11:40:12+02:00', '28 Oct 2026, 09:40:12', 'dateTime', 'dateTime') },
      ],
      (row) => row.cell,
    );
    expect(names(moments)).toEqual([['28 Oct 2026, 09:40:12', 'a', 'b']]);
    const flags = groupRows<Row>(
      [
        { key: 'a', cell: cellOf(true, 'true', 'boolean', 'boolean') },
        { key: 'b', cell: cellOf(false, 'false', 'boolean', 'boolean') },
        { key: 'c', cell: cellOf('true', 'true', 'boolean') },
      ],
      (row) => row.cell,
    );
    expect(flags.map((group) => group.rows.map((row) => row.key))).toEqual([['a'], ['b'], ['c']]);
    expect(cellOf('n/a', 'n/a', 'number')).toEqual({ kind: 'value', key: 'text:n/a', name: 'n/a' });
  });

  it('puts the words a cell shows for no value in their blank groups, and refuses a masked value', () => {
    expect(propertyGroupCell(word(COLUMN_COPY.empty), undefined, 'text')).toEqual({ kind: 'blank', blank: 'empty' });
    expect(propertyGroupCell(word(COLUMN_COPY.unavailable), undefined, 'text')).toEqual({ kind: 'blank', blank: 'unavailable' });
    expect(propertyGroupCell(word(COLUMN_COPY.notMapped), undefined, 'text')).toEqual({ kind: 'blank', blank: 'notMapped' });
    expect(() => propertyGroupCell(value('•••', true), { ...property('x', 'name'), masked: true }, 'text')).toThrow('MASKED_VALUE_GROUPED');
  });

  it(`sums ${key} exactly: 0.1 + 0.2 is 0.3, every digit beyond 2^53, to the places of the most precise value, with minimum and maximum as the cells write them`, () => {
    const unit = { name: key, unit: 'u1' };
    expect(summaryLine(unit, values(0.1, 0.2))).toBe(`${key} (u1): sum 0.3 · min 0.1 · max 0.2 · 2 of 2 rows have a value`);
    expect(summaryLine(unit, values('9007199254740991.99', '9007199254740991.99'))).toBe(`${key} (u1): sum 18,014,398,509,481,983.98 · min 9,007,199,254,740,991.99 · max 9,007,199,254,740,991.99 · 2 of 2 rows have a value`);
    expect(summaryLine(unit, values('0.1000', 0.2001))).toBe(`${key} (u1): sum 0.3001 · min 0.1000 · max 0.2001 · 2 of 2 rows have a value`);
    expect(summaryLine(unit, values(8740.2, '3410'))).toBe(`${key} (u1): sum 12,150.2 · min 3,410 · max 8,740.2 · 2 of 2 rows have a value`);
    expect(summaryLine(unit, values(-5, 2))).toBe(`${key} (u1): sum -3 · min -5 · max 2 · 2 of 2 rows have a value`);
  });

  it('counts the rows that map the column, each reason for the rest, in the singular and the plural', () => {
    const unit = { name: key, unit: 'u1' };
    expect(summaryLine(unit, [...values(8740.2), { kind: 'empty' }, { kind: 'unavailable' }, { kind: 'notMapped' }])).toBe(`${key} (u1): sum 8,740.2 · min 8,740.2 · max 8,740.2 · 1 of 3 rows has a value · 1 empty · 1 unavailable`);
    expect(summaryLine(unit, [{ kind: 'empty' }])).toBe(`${key} (u1): no value to sum · 0 of 1 row has one · 1 empty`);
    expect(summaryLine(unit, [{ kind: 'empty' }, { kind: 'empty' }, { kind: 'unavailable' }])).toBe(`${key} (u1): no value to sum · 0 of 3 rows have one · 2 empty · 1 unavailable`);
    expect(summaryLine(unit, values(1))).toBe(`${key} (u1): sum 1 · min 1 · max 1 · 1 of 1 row has a value`);
  });

  it('gives a column with no agreed unit the count only', () => {
    const plain = { name: key, unit: undefined };
    expect(summaryLine(plain, [{ kind: 'empty' }])).toBe(`${key}: 0 of 1 row has a value · 1 empty`);
    expect(summaryLine(plain, [...values(72), { kind: 'empty' }])).toBe(`${key}: 1 of 2 rows has a value · 1 empty`);
  });

  it('says "no exact sum", with no minimum or maximum, when a value cannot be read exactly', () => {
    const unit = { name: key, unit: 'u1' };
    expect(summaryLine(unit, values(2 ** 53, 1))).toBe(`${key} (u1): no exact sum · 2 of 2 rows have a value`);
    expect(summaryLine(unit, values('NaN', 1))).toBe(`${key} (u1): no exact sum · 2 of 2 rows have a value`);
    expect(summaryLine(unit, values(Number.MAX_SAFE_INTEGER, 1))).toBe(`${key} (u1): sum 9,007,199,254,740,992 · min 1 · max 9,007,199,254,740,991 · 2 of 2 rows have a value`);
  });

  it('makes no summary and no count over a column with a masked value in a listed row, or over personal data while the mask is on', () => {
    const profile = { ...pack.profile, entityTypes: pack.profile.entityTypes.map((type, at) => ({ ...type, properties: [...type.properties, 'p-amount', 'p-secret'], pii: at === 0 ? ['p-secret'] : [] })) };
    const columns = [{ id: 'property:p-amount' }, { id: 'property:p-secret' }];
    const node = (id: string, masked: boolean) => packNode(id, first.type, [{ key: 'p-amount', value: masked ? '•' : 3, dataClass: 'number', masked }]);
    expect(summarisedColumns(columns, maskedEntityColumns([node('n1', false)], profile, false))).toEqual(columns);
    expect(summarisedColumns(columns, maskedEntityColumns([node('n1', false)], profile, true))).toEqual([{ id: 'property:p-amount' }]);
    expect(summarisedColumns(columns, maskedEntityColumns([node('n1', false), node('n2', true)], profile, true))).toEqual([]);
  });

  it('writes a line for each column a row of the group maps, and one "not mapped for these rows" line when no row maps any', () => {
    const columns = [
      { name: key, unit: 'u1' },
      { name: `${key}-2`, unit: undefined },
    ];
    const cells: SummaryCell[][] = [values(3), [{ kind: 'notMapped' }]];
    expect(summaryLines(columns, (at) => cells[at] ?? [])).toEqual([`${key} (u1): sum 3 · min 3 · max 3 · 1 of 1 row has a value`]);
    expect(summaryLines(columns, () => [{ kind: 'notMapped' }])).toEqual([`${key}: not mapped for these rows`]);
    expect(summaryLines([], () => values(1))).toEqual([]);
  });
});

describe('the tree of a grouped table', () => {
  const rows = (...keys: string[]): { key: string }[] => keys.map((key) => ({ key }));
  const groups = [
    { key: 'group:value:a', name: 'A', rows: rows('a1', 'a2') },
    { key: 'group:value:b', name: 'B', rows: rows('b1') },
    { key: 'group:blank:empty', name: 'empty', blank: 'empty' as const, rows: rows('e1') },
  ];

  it('draws each group row, then its rows when it is expanded, and numbers the lines after the headings', () => {
    const entries = treeEntries(groups, new Set(['group:value:b']));
    expect(entries.map((entry) => `${entry.kind}:${entry.key}`)).toEqual(['group:group:value:a', 'row:a1', 'row:a2', 'group:group:value:b', 'group:group:blank:empty', 'row:e1']);
    expect(entries.map(treeLevel)).toEqual([1, 2, 2, 1, 1, 2]);
    expect(entries.filter((entry) => entry.kind === 'group').map((entry) => entry.kind === 'group' && entry.expanded)).toEqual([true, false, true]);
    expect(treeRowCount(entries)).toBe(7);
    expect(entries.map((_, place) => treeRowIndex(place))).toEqual([2, 3, 4, 5, 6, 7]);
  });

  it('carries the drawn rows in order without the group rows, and none of a folded group', () => {
    expect(carriedRows(groups, new Set()).map((row) => row.key)).toEqual(['a1', 'a2', 'b1', 'e1']);
    expect(carriedRows(groups, new Set(['group:value:a', 'group:blank:empty'])).map((row) => row.key)).toEqual(['b1']);
  });

  it('makes a group row 17 px taller for each further line, and finds the line at any height', () => {
    expect([entryHeight(35, 1), entryHeight(35, 2), entryHeight(35, 4), entryHeight(28, 2)]).toEqual([35, 52, 86, 45]);
    const offsets = entryOffsets([52, 35, 35, 86]);
    expect(offsets).toEqual([0, 52, 87, 122, 208]);
    expect([0, 51, 52, 86, 87, 207, 500].map((top) => entryAt(offsets, top))).toEqual([0, 0, 1, 1, 2, 3, 3]);
    expect(entryAt(entryOffsets([]), 10)).toBe(0);
  });
});
