// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { NO_NARROWING, emptyFilter, forShownColumns, underMask, withFilter, withSearch, type CellReading, type ColumnFilter, type TabNarrowing } from './filter-model.js';
import { cellTest, dateRange, narrowRows, narrows, numberRange } from './filter-match.js';

const text = (shown: string): CellReading => ({ kind: 'text', value: shown, text: shown });
const number = (value: number | string): CellReading => ({ kind: 'number', value, text: String(value) });
const blank = (why: 'empty' | 'unavailable' | 'notMapped' | 'masked'): CellReading => ({ blank: why });
const masked: CellReading = blank('masked');

const passes = (filter: ColumnFilter, cell: CellReading): boolean => {
  const test = cellTest(filter);
  if (test === undefined) throw new Error('the filter narrows nothing');
  return test(cell);
};

describe('a range that cannot be used', () => {
  it('narrows nothing and says which bound is wrong when a number cannot be read', () => {
    expect(numberRange('ten', '')).toEqual({ state: 'bad', problem: 'unreadable', field: 'low' });
    expect(numberRange('', '1.2.3')).toEqual({ state: 'bad', problem: 'unreadable', field: 'high' });
    expect(cellTest({ kind: 'number', minimum: 'ten', maximum: '' })).toBeUndefined();
  });

  it('narrows nothing when the minimum is above the maximum, or From is after To', () => {
    expect(numberRange('5,000', '1,000')).toEqual({ state: 'bad', problem: 'order', field: 'low' });
    expect(dateRange('29 Oct 2026', '28 Oct 2026')).toEqual({ state: 'bad', problem: 'order', field: 'low' });
    expect(cellTest({ kind: 'date', from: '29 Oct 2026', to: '28 Oct 2026' })).toBeUndefined();
  });

  it('refuses a date that does not exist, an unknown month and a time past the hour', () => {
    expect(dateRange('31 Feb 2026', '')).toMatchObject({ state: 'bad', field: 'low' });
    expect(dateRange('3 Okt 2026', '')).toMatchObject({ state: 'bad' });
    expect(dateRange('', '2026-10-28T24:10')).toMatchObject({ state: 'bad', field: 'high' });
    expect(dateRange('yesterday', '')).toMatchObject({ state: 'bad' });
    expect(dateRange('28 Oct 2026 09:40:60', '')).toMatchObject({ state: 'bad' });
  });

  it('reads empty fields as no range', () => {
    expect(numberRange(' ', '')).toEqual({ state: 'none' });
    expect(dateRange('', '')).toEqual({ state: 'none' });
    expect(cellTest(emptyFilter('number'))).toBeUndefined();
  });
});

describe('a text filter', () => {
  it('never matches a masked value, a blank cell or a masked part of a key', () => {
    const filter: ColumnFilter = { kind: 'text', text: 'e' };
    expect(passes(filter, masked)).toBe(false);
    for (const why of ['empty', 'unavailable', 'notMapped'] as const) expect(passes(filter, blank(why))).toBe(false);
    expect(passes({ kind: 'text', text: 'secret' }, { parts: [text('open'), masked] })).toBe(false);
  });

  it('matches what the cell contains, ignoring case and width', () => {
    expect(passes({ kind: 'text', text: 'ac-' }, text('AC-0001234'))).toBe(true);
    expect(passes({ kind: 'text', text: 'ＡＣ' }, text('ac-1'))).toBe(true);
    expect(passes({ kind: 'text', text: 'zz' }, text('AC-1'))).toBe(false);
  });

  it('matches across the parts of a key as the table joins them', () => {
    expect(passes({ kind: 'text', text: 'open · high' }, { parts: [text('Open'), text('High')] })).toBe(true);
  });

  it('narrows nothing while its field holds only spaces', () => {
    expect(cellTest({ kind: 'text', text: '   ' })).toBeUndefined();
  });
});

describe('a values filter', () => {
  const filter: ColumnFilter = { kind: 'values', chosen: [{ value: 'Kind one' }, { blank: 'empty' }] };

  it('never matches a masked or unread cell', () => {
    expect(passes(filter, masked)).toBe(false);
    expect(passes(filter, blank('unavailable'))).toBe(false);
  });

  it('lists the rows holding a chosen value or a chosen blank', () => {
    expect(passes(filter, text('Kind one'))).toBe(true);
    expect(passes(filter, blank('empty'))).toBe(true);
    expect(passes(filter, text('Kind two'))).toBe(false);
    expect(passes(filter, blank('notMapped'))).toBe(false);
  });

  it('narrows nothing with nothing chosen', () => {
    expect(cellTest(emptyFilter('values'))).toBeUndefined();
  });
});

describe('a number range', () => {
  it('leaves out rows with no value and a masked value', () => {
    const filter: ColumnFilter = { kind: 'number', minimum: '0', maximum: '' };
    expect(passes(filter, blank('empty'))).toBe(false);
    expect(passes(filter, masked)).toBe(false);
    expect(passes(filter, text('12'))).toBe(false);
  });

  it('includes both bounds and reads separators of thousands, signs and decimals', () => {
    const filter: ColumnFilter = { kind: 'number', minimum: '1,000', maximum: '+5 000.50' };
    expect(passes(filter, number(1000))).toBe(true);
    expect(passes(filter, number('5000.5'))).toBe(true);
    expect(passes(filter, number(5000.51))).toBe(false);
    expect(passes(filter, number(999.99))).toBe(false);
    expect(passes({ kind: 'number', minimum: '-10', maximum: '-1' }, number(-3))).toBe(true);
  });

  it('compares whole numbers beyond the safe range exactly', () => {
    const filter: ColumnFilter = { kind: 'number', minimum: '9007199254740993', maximum: '' };
    expect(passes(filter, number('9007199254740993'))).toBe(true);
    expect(passes(filter, number('9007199254740992'))).toBe(false);
  });
});

describe('a date range', () => {
  const at = (iso: string): CellReading => ({ kind: 'number', value: Date.parse(iso), text: iso });
  const instant = (kind: string, value: string): CellReading => ({ kind, value, text: value });

  it('leaves out rows with no time', () => {
    expect(passes({ kind: 'date', from: '28 Oct 2026 00:00', to: '' }, blank('empty'))).toBe(false);
  });

  it('runs From from the start of its minute and To to the end of its minute, in UTC', () => {
    const filter: ColumnFilter = { kind: 'date', from: '28 Oct 2026 09:40', to: '28 Oct 2026, 09:41' };
    expect(passes(filter, at('2026-10-28T09:40:00.000Z'))).toBe(true);
    expect(passes(filter, at('2026-10-28T09:41:59.999Z'))).toBe(true);
    expect(passes(filter, at('2026-10-28T09:42:00.000Z'))).toBe(false);
    expect(passes(filter, at('2026-10-28T09:39:59.999Z'))).toBe(false);
  });

  it('spans one second for a bound typed with seconds, as the table writes times', () => {
    const filter: ColumnFilter = { kind: 'date', from: '28 Oct 2026, 09:40:12', to: '2026-10-28T09:40:12Z' };
    expect(passes(filter, at('2026-10-28T09:40:12.999Z'))).toBe(true);
    expect(passes(filter, at('2026-10-28T09:40:13.000Z'))).toBe(false);
    expect(passes(filter, at('2026-10-28T09:40:11.999Z'))).toBe(false);
  });

  it('takes a whole day for a bound typed without a time, and ISO-8601', () => {
    const filter: ColumnFilter = { kind: 'date', from: '2026-10-28', to: '2026-10-28' };
    expect(passes(filter, at('2026-10-28T23:59:59.999Z'))).toBe(true);
    expect(passes(filter, at('2026-10-29T00:00:00.000Z'))).toBe(false);
  });

  it('reads zoned times as instants and local ones as UTC', () => {
    const filter: ColumnFilter = { kind: 'date', from: '28 Oct 2026 09:00', to: '28 Oct 2026 09:59' };
    expect(passes(filter, instant('dateTime', '2026-10-28T11:30:00+02:00'))).toBe(true);
    expect(passes(filter, instant('dateTime', '2026-10-28T09:30:00-02:00'))).toBe(false);
    expect(passes(filter, instant('localDateTime', '2026-10-28T09:59:59.999999999'))).toBe(true);
    expect(passes(filter, instant('date', '2026-10-28'))).toBe(false);
    expect(passes({ kind: 'date', from: '2026-10-28', to: '' }, instant('date', '2026-10-28'))).toBe(true);
  });
});

describe('the rows a tab lists', () => {
  interface Row {
    readonly id: string;
    readonly cells: Readonly<Record<string, CellReading>>;
  }
  const rows: readonly Row[] = [
    { id: 'r1', cells: { name: text('AC-0000001'), kind: text('Kind one'), size: number(10), secret: masked } },
    { id: 'r2', cells: { name: text('AC-0000002'), kind: text('Kind two'), size: number(20), secret: masked } },
    { id: 'r3', cells: { name: text('DV-0000003'), kind: text('Kind one'), size: blank('empty'), secret: masked } },
  ];
  const read = (row: Row, column: string): CellReading => row.cells[column] ?? blank('notMapped');
  const shown = ['name', 'kind', 'size', 'secret'];
  const ids = (narrowing: TabNarrowing, columns = shown, except?: string): readonly string[] => narrowRows(rows, narrowing, columns, read, except).map((row) => row.id);

  it('needs every search word in some shown cell, and no word matches a mask or a blank', () => {
    expect(ids(withSearch(NO_NARROWING, 'ac one'))).toEqual(['r1']);
    expect(ids(withSearch(NO_NARROWING, 'masked'))).toEqual([]);
    expect(ids(withSearch(NO_NARROWING, 'empty'))).toEqual([]);
  });

  it('searches the shown columns only', () => {
    expect(ids(withSearch(NO_NARROWING, 'kind'), ['name'])).toEqual([]);
  });

  it('combines filters and the search: a row is listed only when it passes all', () => {
    const narrowing = withSearch(withFilter(withFilter(NO_NARROWING, 'kind', { kind: 'values', chosen: [{ value: 'Kind one' }] }), 'size', { kind: 'number', minimum: '5', maximum: '' }), 'ac');
    expect(ids(narrowing)).toEqual(['r1']);
  });

  it('leaves one column out when asked, as a values list counts the rows the other filters leave', () => {
    const narrowing = withFilter(withFilter(NO_NARROWING, 'kind', { kind: 'values', chosen: [{ value: 'Kind two' }] }), 'name', { kind: 'text', text: 'ac' });
    expect(ids(narrowing, shown, 'kind')).toEqual(['r1', 'r2']);
  });

  it('applies no filter of a column that is not shown', () => {
    const narrowing = withFilter(NO_NARROWING, 'kind', { kind: 'values', chosen: [{ value: 'Kind two' }] });
    expect(ids(narrowing, ['name'])).toEqual(['r1', 'r2', 'r3']);
  });

  it('returns the same rows untouched when nothing narrows', () => {
    expect(narrowRows(rows, withFilter(NO_NARROWING, 'size', { kind: 'number', minimum: 'x', maximum: '' }), shown, read)).toBe(rows);
  });

  it('says whether a tab is narrowed, counting only filters that can be applied', () => {
    expect(narrows(NO_NARROWING)).toBe(false);
    expect(narrows(withSearch(NO_NARROWING, '  '))).toBe(false);
    expect(narrows(withFilter(NO_NARROWING, 'size', { kind: 'number', minimum: 'x', maximum: '' }))).toBe(false);
    expect(narrows(withSearch(NO_NARROWING, 'a'))).toBe(true);
  });
});

describe('what drops a filter', () => {
  const set = withSearch(withFilter(withFilter(NO_NARROWING, 'kind', { kind: 'text', text: 'one' }), 'holder', { kind: 'text', text: 'x' }), 'ac');

  it('drops the filter of a column that is turned off', () => {
    expect([...forShownColumns(set, new Set(['name', 'kind'])).filters.keys()]).toEqual(['kind']);
  });

  it('drops filters on personal data, and the search when it matched a personal-data cell, once the mask is on', () => {
    const result = underMask(set, (column) => column === 'holder', true);
    expect([...result.narrowing.filters.keys()]).toEqual(['kind']);
    expect(result.narrowing.search).toBe('');
    expect(result.dropped).toBe(true);
  });

  it('keeps the search when it matched no personal-data cell, and reports nothing dropped when nothing goes', () => {
    const narrowing = withSearch(withFilter(NO_NARROWING, 'kind', { kind: 'text', text: 'one' }), 'ac');
    expect(underMask(narrowing, () => false, false)).toEqual({ narrowing, dropped: false });
    expect(underMask(set, (column) => column === 'holder', false).narrowing.search).toBe('ac');
  });
});
