import { act, fireEvent, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { GraphEdge, GraphNode } from '@neburyx/contracts';
import type { ClientState } from '../state/client-state.js';
import { elementKey } from '../state/keys.js';
import { COMPACT_ROW_HEIGHT, evenLayout, ROW_HEIGHT, scrollShowing, UNMEASURED_HEIGHT } from './row-window.js';
import { PACKS, packEdge, packNode, packOf } from './table-kit.js';
import { open, rowTitles, settle, tableWorkspace } from './table-workspace-kit.js';

const grid = (): HTMLElement => screen.getByRole('grid');
const heading = (name: string): HTMLElement => within(grid()).getByRole('columnheader', { name: new RegExp(`^${name}`) });
const press = (name: string): void => void fireEvent.keyDown(heading(name), { key: 'Enter' });
const body = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('.table-body');
  if (found === null) throw new Error('no table body');
  return found;
};
const rowOf = (item: string): HTMLElement => {
  const found = [...grid().querySelectorAll<HTMLElement>('[role="row"][data-item]')].find((row) => row.dataset.item === item) ?? null;
  if (found === null) throw new Error(`no row for ${item}`);
  return found;
};
const ends = (column: 'From' | 'To'): string[] => {
  const at = within(grid()).getAllByRole('columnheader').indexOf(heading(column));
  return within(grid())
    .getAllByRole('row')
    .slice(1)
    .map((row) => row.querySelector(`[data-column="${at}"] .table-value`)?.textContent ?? '');
};

/** Loads `nodes` and `edges` in place of what is loaded, as a read that brings more items does. */
function reload(state: ClientState, nodes: readonly GraphNode[], edges: readonly GraphEdge[]): void {
  const { resultKeys } = state.investigation.getState();
  const [key] = resultKeys;
  if (key === undefined) throw new Error('nothing loaded');
  act(() => {
    state.putResult(key, { sourceId: 'a', nodes: [...nodes], edges: [...edges] });
    state.setLoaded(resultKeys, nodes.map((node) => node.ref), edges.map((edge) => edge.ref));
  });
}

describe.each(PACKS)('a sort as the rows change over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const five = packNode('e5', first.type);
  const three = packNode('e3', second.type);
  const eight = packNode('e8', first.type);

  it('puts arriving rows in their sorted place and keeps the focused row, its focus, its new aria-rowindex and the scroll', async () => {
    const { state } = await tableWorkspace(pack, [five, three, eight], []);
    open();
    press('Entity');
    expect(rowTitles()).toEqual(['Title e3', 'Title e5', 'Title e8']);
    rowOf(elementKey(eight.ref)).focus();
    body().scrollTop = 12;
    reload(state, [five, three, eight, packNode('e1', second.type), packNode('e9', first.type)], []);
    await settle();
    expect(rowTitles()).toEqual(['Title e1', 'Title e3', 'Title e5', 'Title e8', 'Title e9']);
    expect(document.activeElement).toBe(rowOf(elementKey(eight.ref)));
    expect(rowOf(elementKey(eight.ref)).getAttribute('aria-rowindex')).toBe('5');
    expect(body().scrollTop).toBe(12);
  });

  it('moves a row whose value changes, keeps ties in the loaded order, and returns to the current loaded order when the sort is removed', async () => {
    const { state } = await tableWorkspace(pack, [five, three, eight], [packEdge('r1', five, three, '2026-10-01T00:00:00Z')]);
    open();
    press('Type');
    const byType = rowTitles();
    // the two of one type keep their loaded order
    expect(byType.indexOf('Title e5')).toBeLessThan(byType.indexOf('Title e8'));
    press('Last observed');
    press('Last observed');
    expect(rowTitles()).toEqual(['Title e5', 'Title e3', 'Title e8']);
    reload(state, [five, three, eight], [packEdge('r1', five, three, '2026-10-01T00:00:00Z'), packEdge('r2', eight, eight, '2026-10-09T00:00:00Z')]);
    expect(rowTitles()).toEqual(['Title e8', 'Title e5', 'Title e3']);
    press('Last observed');
    expect(rowTitles()).toEqual(['Title e5', 'Title e3', 'Title e8']);
    reload(state, [eight, five, three, packNode('e0', first.type)], []);
    expect(rowTitles()).toEqual(['Title e8', 'Title e5', 'Title e3', 'Title e0']);
  });

  it.each([
    ['Comfortable', ROW_HEIGHT],
    ['Compact', COMPACT_ROW_HEIGHT],
  ] as const)('scrolls a selection made on the canvas to its row in the sorted order, %s', async (density, height) => {
    const many = Array.from({ length: 40 }, (_, at) => packNode(`e${String(at).padStart(2, '0')}`, first.type));
    const { state } = await tableWorkspace(pack, many, []);
    open();
    if (density === 'Compact') act(() => state.presentation.setTableDensity('compact'));
    press('Entity');
    press('Entity');
    // descending, e05 stands 35th
    act(() => state.presentation.select([elementKey(many[5]?.ref ?? five.ref)]));
    await settle();
    expect(body().scrollTop).toBe(scrollShowing(evenLayout(many.length, height), 34, 0, UNMEASURED_HEIGHT));
  });

  it('sorts the drilled rows and keeps the sort through entering and leaving the drill', async () => {
    const one = packNode('e1', second.type);
    const edges = [packEdge('r1', five, eight), packEdge('r2', five, one), packEdge('r3', three, one), packEdge('r4', five, three)];
    const { state } = await tableWorkspace(pack, [five, three, eight, one], edges);
    open();
    fireEvent.click(screen.getByRole('tab', { name: /^Relationships/ }));
    press('To');
    expect(ends('To')).toEqual(['Title e1', 'Title e1', 'Title e3', 'Title e8']);
    act(() => state.presentation.setTableDrill({ entity: elementKey(five.ref), name: undefined, gone: false, told: false }));
    await settle();
    expect(ends('To')).toEqual(['Title e1', 'Title e3', 'Title e8']);
    expect(heading('To').getAttribute('aria-sort')).toBe('ascending');
    act(() => state.presentation.setTableDrill(undefined));
    await settle();
    expect(ends('To')).toEqual(['Title e1', 'Title e1', 'Title e3', 'Title e8']);
    expect(grid().querySelectorAll('[role="row"][data-item]')).toHaveLength(4);
  });
});
