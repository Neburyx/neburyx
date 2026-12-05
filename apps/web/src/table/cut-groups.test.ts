// @vitest-environment node
import { describe, expect, it } from 'vitest';
import type { PropertyCell } from './property-cells.js';
import { groupRows, propertyGroupCell } from './row-groups.js';

const whole = (text: string): PropertyCell => ({ kind: 'value', value: { text, masked: false } });
const cut = (text: string, limit = 1024): PropertyCell => ({ kind: 'value', value: { text, masked: false, cut: { limit } } });
const leftOut = (limit = 1024): PropertyCell => ({ kind: 'value', value: { text: '', masked: false, cut: { limit }, leftOut: true } });
const property = (value: unknown) => ({ key: 'note', value, dataClass: 'text' as const, masked: false });

describe('grouping by a property that holds cut values', () => {
  const rows = [
    { id: 'r1', cell: cut('Dear…'), at: 'ACC-48291' },
    { id: 'r2', cell: cut('Dear…'), at: 'ACC-48292' },
    { id: 'r3', cell: whole('Dear…'), at: 'ACC-1' },
    { id: 'r4', cell: leftOut(), at: 'ACC-2' },
    { id: 'r5', cell: whole('Dear…'), at: 'ACC-3' },
  ];
  const groups = groupRows(rows, (row) => propertyGroupCell(row.cell, property('Dear'), 'text', false, { item: row.id, id: row.at }));

  it('gives each cut or left-out value a group of its own, named with its limit and its ID, never merged with another or with a whole value', () => {
    expect(groups.map((group) => [group.name, group.rows.map((row) => row.id)])).toEqual([
      ['Cut at 1,024 bytes (ACC-48291)', ['r1']],
      ['Cut at 1,024 bytes (ACC-48292)', ['r2']],
      ['Dear…', ['r3', 'r5']],
      ['Left out · over 1,024 bytes (ACC-2)', ['r4']],
    ]);
  });

  it('names a cut value without a row by its label alone', () => {
    expect(propertyGroupCell(cut('x…', 2048), property('x'), 'text')).toMatchObject({ kind: 'value', name: 'Cut at 2,048 bytes' });
  });

  it('still refuses to group by a masked value, which carries no cut wording', () => {
    const masked: PropertyCell = { kind: 'value', value: { text: 'J•••', masked: true } };
    expect(() => propertyGroupCell(masked, property('J•••'), 'text')).toThrow('MASKED_VALUE_GROUPED');
  });
});
