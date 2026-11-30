// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { propertyFilter } from './filter-kind.js';
import { NARROWING_COPY } from './narrowing-copy.js';
import type { CellReading } from './filter-model.js';
import { valueEntries } from './filter-values.js';

const text = (shown: string): CellReading => ({ kind: 'text', value: shown, text: shown });

describe('the choices of a values filter', () => {
  it('offers no masked or unread cell', () => {
    expect(valueEntries([{ blank: 'masked' }, { blank: 'unavailable' }], [])).toEqual([]);
  });

  it('counts each value, most rows first then by text, with "empty" and "not mapped" last', () => {
    const cells = [text('b'), { blank: 'notMapped' } as const, text('a'), text('c'), text('c'), { blank: 'empty' } as const, text('A10'), text('A9')];
    expect(valueEntries(cells, [])).toEqual([
      { choice: { value: 'c' }, count: 2 },
      { choice: { value: 'a' }, count: 1 },
      { choice: { value: 'A9' }, count: 1 },
      { choice: { value: 'A10' }, count: 1 },
      { choice: { value: 'b' }, count: 1 },
      { choice: { blank: 'empty' }, count: 1 },
      { choice: { blank: 'notMapped' }, count: 1 },
    ]);
  });

  it('keeps a chosen value no row holds any more, with a count of 0', () => {
    expect(valueEntries([text('a')], [{ value: 'gone' }])).toEqual([
      { choice: { value: 'a' }, count: 1 },
      { choice: { value: 'gone' }, count: 0 },
    ]);
  });
});

describe('the filter of a property column, from the kind sort reads for it', () => {
  it('is a number range with its unit for a number', () => {
    expect(propertyFilter('number', 'unit-a')).toEqual({ kind: 'number', unit: 'unit-a' });
  });

  it('is a date range in UTC for a zoned time, and on the value as written for a date or a local time', () => {
    expect(propertyFilter('dateTime', undefined)).toEqual({ kind: 'date', note: NARROWING_COPY.utc });
    expect(propertyFilter('date', undefined)).toEqual({ kind: 'date', note: NARROWING_COPY.asWritten });
    expect(propertyFilter('localDateTime', undefined)).toEqual({ kind: 'date', note: NARROWING_COPY.asWritten });
  });

  it('is a choice of values for words, true or false, and times of day', () => {
    for (const kind of ['text', 'boolean', 'time', 'localTime'] as const) expect(propertyFilter(kind, undefined)).toEqual({ kind: 'values' });
  });
});
