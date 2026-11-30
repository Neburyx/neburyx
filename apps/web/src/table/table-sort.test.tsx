import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { elementKey } from '../state/keys.js';
import { PACKS, packEdge, packNode, packOf } from './table-kit.js';
import { drawer, open, rowTitles, settle, tableWorkspace, toggle } from './table-workspace-kit.js';

// a heading also holds its column's filter funnel, named "Filter …"
const SORT_BUTTON = { name: (name: string) => !name.startsWith('Filter ') };

const grid = (): HTMLElement => screen.getByRole('grid');
const heading = (name: string): HTMLElement => within(grid()).getByRole('columnheader', { name: new RegExp(`^${name}`) });
const sortButton = (name: string): HTMLElement => within(heading(name)).getByRole('button', SORT_BUTTON);
const status = (): string => document.querySelector('.table-sort-status')?.textContent ?? '';
const firstRow = (): HTMLElement => within(grid()).getAllByRole('row')[1] as HTMLElement;

describe.each(PACKS)('sorting the Entities tab by its built-in columns over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const ten = packNode('e10', second.type);
  const two = packNode('e2', first.type);
  const three = packNode('e3', second.type);
  const nodes = [ten, two, three];
  // e2 was seen last, e10 before it, and e3 never
  const edges = [packEdge('r1', ten, two, '2026-10-01T00:00:00Z'), packEdge('r2', two, two, '2026-10-05T00:00:00Z')];
  const loadedOrder = ['Title e10', 'Title e2', 'Title e3'];

  it('cycles ascending, descending and the loaded order from the label button, with the mark after the label', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    expect(rowTitles()).toEqual(loadedOrder);
    fireEvent.click(sortButton('Entity'));
    expect(rowTitles()).toEqual(['Title e2', 'Title e3', 'Title e10']);
    expect(sortButton('Entity').querySelector('.table-sort-mark')?.textContent).toBe('↑');
    fireEvent.click(sortButton('Entity'));
    expect(rowTitles()).toEqual(['Title e10', 'Title e3', 'Title e2']);
    expect(sortButton('Entity').querySelector('.table-sort-mark')?.textContent).toBe('↓');
    fireEvent.click(sortButton('Entity'));
    expect(rowTitles()).toEqual(loadedOrder);
    expect(sortButton('Entity').querySelector('.table-sort-mark')?.textContent).toBe('');
    expect(sortButton('Entity').hasAttribute('data-sorted')).toBe(false);
  });

  it('cycles from Enter and Space on the heading, and sorting another column replaces the sort', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.keyDown(heading('Type'), { key: 'Enter' });
    expect(heading('Type').getAttribute('aria-sort')).toBe('ascending');
    fireEvent.keyDown(heading('Type'), { key: ' ' });
    expect(heading('Type').getAttribute('aria-sort')).toBe('descending');
    fireEvent.keyDown(heading('Entity'), { key: 'Enter' });
    expect(heading('Type').getAttribute('aria-sort')).toBeNull();
    expect(heading('Entity').getAttribute('aria-sort')).toBe('ascending');
  });

  it('orders Last observed by time, the entity with no observed time last in both directions', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.click(sortButton('Last observed'));
    expect(rowTitles()).toEqual(['Title e10', 'Title e2', 'Title e3']);
    fireEvent.click(sortButton('Last observed'));
    expect(rowTitles()).toEqual(['Title e2', 'Title e10', 'Title e3']);
  });

  it('marks the heading, announces each step, renumbers the rows, and scrolls to the top with the focus kept on the heading', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    const body = document.querySelector<HTMLElement>('.table-body');
    if (body === null) throw new Error('no table body');
    body.scrollTop = 40;
    fireEvent.click(sortButton('Entity'));
    expect(heading('Entity').getAttribute('aria-sort')).toBe('ascending');
    expect(status()).toBe('Sorted by Entity, ascending.');
    expect(body.scrollTop).toBe(0);
    expect(document.activeElement).toBe(heading('Entity'));
    expect(firstRow().getAttribute('aria-rowindex')).toBe('2');
    expect(firstRow().querySelector('.table-value')?.textContent).toBe('Title e2');
    fireEvent.click(sortButton('Entity'));
    expect(status()).toBe('Sorted by Entity, descending.');
    fireEvent.click(sortButton('Entity'));
    expect(status()).toBe('Sort removed. Rows are in loaded order.');
    expect(heading('Entity').getAttribute('aria-sort')).toBeNull();
  });

  it('takes Down from the sorted heading to the first row of the new order', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.click(sortButton('Entity'));
    fireEvent.click(sortButton('Entity'));
    fireEvent.keyDown(heading('Entity'), { key: 'ArrowDown' });
    await settle();
    const focused = document.activeElement;
    expect(focused?.closest('[role="row"]')?.querySelector('.table-value')?.textContent).toBe('Title e10');
    expect(focused?.closest('[role="row"]')?.getAttribute('aria-rowindex')).toBe('2');
  });

  it('changes neither the canvas nor the selection, and makes no request', async () => {
    const { state, calls } = await tableWorkspace(pack, nodes, edges);
    open();
    act(() => state.presentation.select([elementKey(two.ref)]));
    const { tableSort: _before, ...before } = state.presentation.view.getState();
    const asked = calls.length;
    fireEvent.click(sortButton('Entity'));
    fireEvent.click(sortButton('Type'));
    const { tableSort: _after, ...after } = state.presentation.view.getState();
    expect(after).toEqual(before);
    expect(calls.length).toBe(asked);
  });

  it('keeps each tab its own sort across a tab switch and a closed drawer', async () => {
    const { state } = await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.click(sortButton('Entity'));
    fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
    fireEvent.click(screen.getByRole('tab', { name: /^Entities/ }));
    expect(heading('Entity').getAttribute('aria-sort')).toBe('ascending');
    fireEvent.click(toggle());
    expect(drawer()).toBeNull();
    open();
    expect(rowTitles()).toEqual(['Title e2', 'Title e3', 'Title e10']);
    expect(state.presentation.view.getState().tableSort.relationships).toBeUndefined();
  });

  it('drops the sort when another source takes the place', async () => {
    const { state } = await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.click(sortButton('Entity'));
    act(() => state.bindSource('b'));
    expect(state.presentation.view.getState().tableSort.entities).toBeUndefined();
  });

  it('does nothing more for a modified press than for a plain one', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.keyDown(heading('Entity'), { key: 'Enter', shiftKey: true });
    expect(heading('Entity').getAttribute('aria-sort')).toBe('ascending');
    fireEvent.keyDown(heading('Entity'), { key: ' ', metaKey: true });
    expect(heading('Entity').getAttribute('aria-sort')).toBe('descending');
    fireEvent.keyDown(heading('Entity'), { key: 'Enter', ctrlKey: true, altKey: true });
    expect(heading('Entity').getAttribute('aria-sort')).toBeNull();
    fireEvent.click(sortButton('Type'), { shiftKey: true, metaKey: true });
    expect(heading('Type').getAttribute('aria-sort')).toBe('ascending');
    expect(heading('Entity').getAttribute('aria-sort')).toBeNull();
  });

  it('still selects with Space on a row, and sorts nothing', async () => {
    const { state } = await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.keyDown(firstRow(), { key: ' ' });
    expect(state.presentation.view.getState().selection.size).toBe(1);
    expect(state.presentation.view.getState().tableSort.entities).toBeUndefined();
  });

  it('names a column in the announcement by its visible label', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.click(sortButton('Last observed'));
    expect(status()).toBe('Sorted by Last observed (UTC), ascending.');
  });

  it('says the same sentence again as a new announcement, and joins drops of both tabs into one', async () => {
    const { state } = await tableWorkspace(pack, nodes, edges);
    open();
    fireEvent.click(sortButton('Type'));
    const first = document.querySelector('.table-sort-status span');
    // descending, removed, then ascending again: the first sentence once more
    fireEvent.click(sortButton('Type'));
    fireEvent.click(sortButton('Type'));
    fireEvent.click(sortButton('Type'));
    expect(status()).toBe('Sorted by Type, ascending.');
    expect(document.querySelector('.table-sort-status span')).not.toBe(first);
    act(() => {
      state.presentation.setTableSort('entities', { column: 'property:gone-a', direction: 'ascending', name: 'gone-a' });
      state.presentation.setTableSort('relationships', { column: 'property:gone-b', direction: 'ascending', name: 'gone-b' });
    });
    expect(status()).toBe('Sort by gone-a removed: no loaded item has the column. Sort by gone-b removed: no loaded item has the column.');
  });

  it('sorts once for a held key on the focused sort button', async () => {
    await tableWorkspace(pack, nodes, edges);
    open();
    const button = sortButton('Entity');
    button.focus();
    const held = fireEvent.keyDown(button, { key: 'Enter', repeat: true });
    expect(held).toBe(false);
    expect(fireEvent.keyDown(button, { key: 'Enter' })).toBe(true);
  });
});
