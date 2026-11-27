// @vitest-environment node
import type { GraphProperty } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { propertyFilterKind } from './filter-kind.js';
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

describe('the filter kind of a property column', () => {
  const valued = (value: unknown, dataClass: GraphProperty['dataClass']): GraphProperty => ({ key: 'p', value, dataClass, masked: false });

  it('is a number range for a declared number, or for loaded values that are all numbers when none is declared', () => {
    expect(propertyFilterKind(['number'], [])).toBe('number');
    expect(propertyFilterKind([undefined], [valued(1, 'number'), valued('2', 'number')])).toBe('number');
  });

  it('is a date range only when every listing type declares a calendar kind', () => {
    expect(propertyFilterKind(['date', 'dateTime'], [])).toBe('date');
    expect(propertyFilterKind(['date', undefined], [])).toBe('values');
  });

  it('is a choice of values otherwise, also for mixed loaded classes and times of day', () => {
    expect(propertyFilterKind([undefined], [valued(1, 'number'), valued('x', 'text')])).toBe('values');
    expect(propertyFilterKind(['time'], [])).toBe('values');
    expect(propertyFilterKind(['boolean'], [])).toBe('values');
  });
});
