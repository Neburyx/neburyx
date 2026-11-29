import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { GraphProperty, SourceProfile } from '@neburyx/contracts';
import { propertyText } from '../inspector/property-text.js';
import { formatNumber } from '../workspace/scope-text.js';
import { groupedNumber } from './number-format.js';
import { entityPropertyCell } from './property-cells.js';
import { PACKS, packNode, packOf, type Pack } from './table-kit.js';
import { open, tableWorkspace } from './table-workspace-kit.js';

describe('the grouped number of a table cell', () => {
  it('puts a separator between groups of three, keeps every digit and the places the value came with, and writes no exponent', () => {
    expect(groupedNumber(8740.2)).toBe('8,740.2');
    expect(groupedNumber('8740.20')).toBe('8,740.20');
    expect(groupedNumber('9007199254740993')).toBe('9,007,199,254,740,993');
    expect(groupedNumber('-1234567.891')).toBe('-1,234,567.891');
    expect(groupedNumber('+1000')).toBe('1,000');
    expect(groupedNumber(0)).toBe('0');
    expect(groupedNumber(-0.5)).toBe('-0.5');
    expect(groupedNumber(123)).toBe('123');
    expect(groupedNumber(1e21)).toBe('1,000,000,000,000,000,000,000');
    expect(groupedNumber(1e-7)).toBe('0.0000001');
  });

  it('gives nothing for what is not a finite decimal', () => {
    for (const value of ['', 'abc', '1e5x', Number.NaN, Number.POSITIVE_INFINITY, null, undefined, true]) expect(groupedNumber(value)).toBeUndefined();
  });

  it('writes whole numbers up to 2^53 as the scope lines\' formatNumber does', () => {
    for (const value of [0, 7, 999, 1000, 65_536, 1_234_567, 2 ** 31, 2 ** 53 - 1, 2 ** 53]) expect(groupedNumber(value)).toBe(formatNumber(value));
  });
});

/** The pack's first type listing an amount with a unit and an identifier without one, both numbers. */
function withNumbers(pack: Pack): Pack {
  const entityTypes = pack.profile.entityTypes.map((type): SourceProfile['entityTypes'][number] => ({ ...type, properties: [...type.properties, 'p-amount', 'p-number'], propertyDisplay: { 'p-amount': { label: 'Amount', unit: 'u1' } }, filterKinds: { 'p-amount': 'number', 'p-number': 'number' } }));
  return { ...pack, profile: { ...pack.profile, entityTypes } };
}

describe.each(PACKS)('number cells over the %s pack', (name) => {
  const pack = withNumbers(packOf(name));
  const [first] = pack.types;
  const [key = ''] = first.keys;
  const amount: GraphProperty = { key: 'p-amount', value: 8740.2, dataClass: 'number', masked: false };
  const large: GraphProperty = { key: 'p-amount', value: '12345678901234567890', dataClass: 'number', masked: false };
  const masked: GraphProperty = { key: 'p-amount', value: '•••', dataClass: 'number', masked: true };
  const nodes = [
    packNode('e1', first.type, [amount, { key: 'p-number', value: 1234567, dataClass: 'number', masked: false }, { key, value: 9876543, dataClass: 'number', masked: false }]),
    packNode('e2', first.type, [large]),
    packNode('e3', first.type, [masked]),
  ];
  const column = (heading: RegExp): string[] => {
    const grid = screen.getByRole('grid');
    const at = within(grid).getAllByRole('columnheader').findIndex((cell) => heading.test(cell.textContent ?? ''));
    return within(grid)
      .getAllByRole('row')
      .slice(1)
      .map((row) => row.querySelector(`[data-column="${at}"]`)?.textContent ?? '');
  };
  const turn = (label: RegExp): void => {
    if (screen.queryByRole('dialog', { name: 'Columns' }) === null) fireEvent.click(screen.getByRole('button', { name: 'Table columns' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Columns' })).getByRole('checkbox', { name: label }));
  };

  it('writes an amount under a unit with separators, every digit exact, and leaves a number without a unit, the mask and Key property as they were', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    turn(/^Amount/);
    turn(/^p-number/);
    expect(column(/^Amount/)).toEqual(['8,740.2', '12,345,678,901,234,567,890', '•••masked']);
    expect(column(/^p-number/)).toEqual(['1234567', 'empty', 'empty']);
    expect(column(/^Key property/)[0]).toContain('9876543');
  });

  it('leaves the inspector\'s text and the cell value that copy and export read plain', () => {
    expect(propertyText(amount)).toBe('8740.2');
    const cell = entityPropertyCell(nodes[0] ?? packNode('x', first.type), pack.profile, 'p-amount');
    expect(cell).toEqual({ kind: 'value', value: { text: '8740.2', masked: false } });
  });
});
