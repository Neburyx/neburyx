import { fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { GraphProperty, SourceProfile } from '@neburyx/contracts';
import { packNode, packOf, textProperty, type Pack } from './table-kit.js';
import { open, rowTitles, tableWorkspace } from './table-workspace-kit.js';

const grid = (): HTMLElement => screen.getByRole('grid');
const heading = (name: string): HTMLElement => within(grid()).getByRole('columnheader', { name: new RegExp(`^${name}`) });
const columnsMenu = (): HTMLElement => {
  if (screen.queryByRole('dialog', { name: 'Columns' }) === null) fireEvent.click(screen.getByRole('button', { name: 'Table columns' }));
  return screen.getByRole('dialog', { name: 'Columns' });
};
const cutProperty = (value: unknown, limit = 1024): GraphProperty => ({ ...textProperty('p-note', value), truncated: { limit } });

function withNote(pack: Pack): Pack {
  const entityTypes = pack.profile.entityTypes.map((type, at): SourceProfile['entityTypes'][number] => ({ ...type, properties: [...type.properties, ...(at === 0 ? ['p-note'] : [])] }));
  return { ...pack, profile: { ...pack.profile, entityTypes } };
}

async function setup(withMask = false) {
  const pack = withNote(packOf('banking-fraud'));
  const [first] = pack.types;
  const nodes = [
    packNode('e1', first.type, [textProperty('p-note', 'Zulu')]),
    packNode('e2', first.type, [cutProperty('Bravo')]),
    packNode('e3', first.type, [textProperty('p-note', 'Apple')]),
    packNode('e4', first.type, [cutProperty(undefined, 2048)]),
    ...(withMask ? [packNode('e5', first.type, [{ ...textProperty('p-note', 'Mask•••', true), truncated: { limit: 1024 } }])] : []),
  ];
  await tableWorkspace(pack, nodes, []);
  open();
  fireEvent.click(within(columnsMenu()).getByRole('checkbox', { name: 'p-note' }));
  return grid();
}
const noteCells = (): string[] => {
  const at = within(grid()).getAllByRole('columnheader').indexOf(heading('p-note'));
  return within(grid()).getAllByRole('row').slice(1).filter((row) => !row.hasAttribute('data-band')).map((row) => row.querySelector(`[data-column="${at}"]`)?.textContent ?? '');
};

describe('cut values in the table', () => {
  it('shows the start with "…" and a Cut mark, a left-out value in words, a mask with no mark, a whole value as before', async () => {
    await setup(true);
    expect(noteCells()).toEqual(['Zulu', 'Bravo…Cut', 'Apple', 'Left out · over 2,048 bytes', 'Mask•••masked']);
  });

  it('sorts whole values first, then the cut and left-out values in their order, then the blanks, both ways, with the band and the count', async () => {
    await setup();
    expect(screen.queryByText(/^Cut values/)).toBeNull();
    fireEvent.keyDown(heading('p-note'), { key: 'Enter' });
    expect(noteCells()).toEqual(['Apple', 'Zulu', 'Bravo…Cut', 'Left out · over 2,048 bytes']);
    expect(screen.getByText('Cut values · 2 · exact · not compared with each other or with whole values')).toBeTruthy();
    expect(screen.getByText('2 with a cut value')).toBeTruthy();
    fireEvent.keyDown(heading('p-note'), { key: 'Enter' });
    expect(noteCells()).toEqual(['Zulu', 'Apple', 'Bravo…Cut', 'Left out · over 2,048 bytes']);
    expect(rowTitles()).toHaveLength(4);
  });

  it('draws the band as a row between the whole values and the cut ones, and not as a strip above the table', async () => {
    await setup();
    fireEvent.keyDown(heading('p-note'), { key: 'Enter' });
    const rows = within(grid()).getAllByRole('row').slice(1);
    expect(rows.map((row) => row.hasAttribute('data-band'))).toEqual([false, false, true, false, false]);
    expect(rows[2]?.textContent).toBe('Cut values · 2 · exact · not compared with each other or with whole values');
    expect(document.querySelector('.table-cut-band')).toBeNull();
  });

  it('shows the tip on focus of the Cut mark, and Escape closes it', async () => {
    await setup();
    const mark = within(grid()).getByText('Cut');
    fireEvent.focus(mark);
    const tip = screen.getByRole('tooltip');
    expect(tip.textContent).toContain('Cut at 1,024 bytes');
    expect(tip.textContent).toContain('The cell shows the start only. Hover or focus a Cut mark to read this.');
    fireEvent.keyDown(mark, { key: 'Escape' });
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('matches a search on the kept start, says so on the row, and counts the cut values it could not test', async () => {
    await setup();
    fireEvent.change(within(screen.getByRole('region', { name: 'Table' })).getByRole('textbox', { name: 'Search rows' }), { target: { value: 'Bravo' } });
    expect(noteCells()).toEqual(['Bravo…CutMatched in the first 1,024 bytes']);
    const counts = [...document.querySelectorAll('.table-count')].map((count) => count.textContent);
    expect(counts).toEqual(['1 of 4 loaded rows', '1 cut value not tested']);
  });

  it('shows no cut wording while nothing narrows, and none for a search whose word no cut start holds', async () => {
    await setup();
    expect(document.querySelector('.table-cut-matched')).toBeNull();
    expect(document.querySelector('.table-cut-untested')).toBeNull();
    fireEvent.change(within(screen.getByRole('region', { name: 'Table' })).getByRole('textbox', { name: 'Search rows' }), { target: { value: 'Zulu' } });
    expect(document.querySelector('.table-cut-matched')).toBeNull();
    expect(document.querySelector('.table-cut-untested')?.textContent).toBe('2 cut values not tested');
  });
});
