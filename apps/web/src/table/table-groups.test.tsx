import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { createRef, useRef, type RefObject } from 'react';
import { vi } from 'vitest';
import { ShowRowContext, type ShowRow } from './row-openers.js';
import { describe, expect, it } from 'vitest';
import { elementKey } from '../state/keys.js';
import { groupRows, typeGroupCell } from './row-groups.js';
import { RowTable, type Column } from './row-table.js';
import { COMPACT_ROW_HEIGHT, ROW_HEIGHT } from './row-window.js';
import type { TableGroups } from './table-lines.js';
import { PACKS, packNode, packOf } from './table-kit.js';
import { open, settle, tableWorkspace } from './table-workspace-kit.js';
import { drawnText } from '../test-utils.js';

const tree = (): HTMLElement => screen.getByRole('treegrid');
const groupRow = (name: string): HTMLElement => {
  const found = within(tree()).getAllByRole('row').find((row) => row.querySelector('.table-group-name')?.textContent === name);
  if (found === undefined) throw new Error(`no group row ${name}`);
  return found;
};
/** Each drawn line: a group row as "triangle-down name · count", a row by its title. */
const drawnLines = (): string[] =>
  within(tree())
    .getAllByRole('row')
    .slice(1)
    .map((row) => (row.dataset.group === undefined ? (row.querySelector('.table-value')?.textContent ?? '') : `${row.querySelector('.table-group-mark')?.getAttribute('data-icon')} ${row.querySelector('.table-group-name')?.textContent} · ${row.querySelector('.table-group-count')?.textContent}`));
const groupBy = (): HTMLElement => screen.getByRole('button', { name: /^Group by: / });
const choose = (name: string): void => {
  fireEvent.click(groupBy());
  fireEvent.click(within(screen.getByRole('menu', { name: 'Group by' })).getByRole('menuitemradio', { name }));
};
const groupStatus = (): string => document.querySelector('.table-group-status')?.textContent ?? '';

describe.each(PACKS)('grouping the Entities tab by Type over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const nodes = [packNode('e1', first.type), packNode('e2', second.type), packNode('e3', first.type)];

  it('opens the menu with None and Type, and groups the rows by type with counts, the control drawn active', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    expect(drawnText(groupBy())).toBe('Group by: None[triangle-down]');
    expect(groupBy().hasAttribute('data-active')).toBe(false);
    fireEvent.click(groupBy());
    const menu = screen.getByRole('menu', { name: 'Group by' });
    expect(within(menu).getAllByRole('menuitemradio').map((item) => item.textContent).slice(0, 2)).toEqual(['None✓', 'Type']);
    expect(menu.textContent).toContain('Properties with masked values are not offered.');
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: 'Type' }));
    expect(screen.queryByRole('menu')).toBeNull();
    expect(drawnText(groupBy())).toBe('Group by: Type[triangle-down]');
    expect(groupBy().hasAttribute('data-active')).toBe(true);
    expect(document.activeElement).toBe(groupBy());
    expect(drawnLines()).toEqual([`triangle-down ${first.label} · 2 loaded rows`, 'Title e1', 'Title e3', `triangle-down ${second.label} · 1 loaded row`, 'Title e2']);
    expect(groupStatus()).toBe('Grouped by Type, 2 groups.');
  });

  it('folds and unfolds a group by a press on its row, and None removes the grouping', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    choose('Type');
    fireEvent.click(groupRow(first.label));
    expect(groupRow(first.label).getAttribute('aria-expanded')).toBe('false');
    expect(drawnLines()).toEqual([`triangle-right ${first.label} · 2 loaded rows`, `triangle-down ${second.label} · 1 loaded row`, 'Title e2']);
    expect(groupStatus()).toBe(`${first.label} collapsed.`);
    fireEvent.click(groupRow(first.label));
    expect(drawnLines()).toEqual([`triangle-down ${first.label} · 2 loaded rows`, 'Title e1', 'Title e3', `triangle-down ${second.label} · 1 loaded row`, 'Title e2']);
    expect(groupStatus()).toBe(`${first.label} expanded.`);
    choose('None');
    expect(screen.queryByRole('treegrid')).toBeNull();
    expect(screen.getByRole('grid')).toBeTruthy();
    expect(groupStatus()).toBe('Grouping removed.');
  });

  it('moves the focus to the group row when the group that holds it is folded', async () => {
    await tableWorkspace(pack, nodes, []);
    open();
    choose('Type');
    const row = within(tree()).getAllByRole('row').find((candidate) => candidate.querySelector('.table-value')?.textContent === 'Title e3');
    act(() => row?.focus());
    fireEvent.click(groupRow(first.label));
    await settle();
    expect(document.activeElement).toBe(groupRow(first.label));
  });

  it('changes neither the canvas nor the selection, and makes no request', async () => {
    const { state, calls } = await tableWorkspace(pack, nodes, []);
    open();
    act(() => state.presentation.select([elementKey(nodes[1]?.ref ?? packNode('e2', second.type).ref)]));
    const { tableGrouping: _before, ...before } = state.presentation.view.getState();
    const graph = state.visibleGraph();
    const asked = calls.length;
    choose('Type');
    fireEvent.click(groupRow(second.label));
    const { tableGrouping: _after, ...after } = state.presentation.view.getState();
    expect(after).toEqual(before);
    expect(state.visibleGraph()).toEqual(graph);
    expect(calls.length).toBe(asked);
  });

  it('keeps the focused line in view across a density switch while grouped', async () => {
    const many = Array.from({ length: 60 }, (_, at) => packNode(`n${String(at).padStart(2, '0')}`, at % 2 === 0 ? first.type : second.type));
    const { state } = await tableWorkspace(pack, many, []);
    open();
    choose('Type');
    const body = document.querySelector<HTMLElement>('.table-body');
    if (body === null) throw new Error('no body');
    const last = within(tree()).getAllByRole('row').at(-1);
    act(() => last?.focus());
    const index = Number(last?.dataset.row);
    body.scrollTop = 1500;
    act(() => state.presentation.setTableDensity('compact'));
    await settle();
    const line = tree().querySelector<HTMLElement>(`[data-row="${index}"]`);
    const top = Number.parseFloat(line?.style.top ?? 'NaN');
    expect(top).toBeGreaterThanOrEqual(body.scrollTop);
    expect(top + COMPACT_ROW_HEIGHT).toBeLessThanOrEqual(body.scrollTop + 332 - 28);
  });
});

interface Item {
  readonly key: string;
  readonly type: string;
}

const COLUMNS: readonly Column<Item>[] = [{ id: 'name', header: 'Name', names: true, cell: (item) => <span className="table-value">{item.key}</span> }];
const LAST: Column<Item> = { id: 'end', header: '', cell: () => null };

function Grouped({ items, groups, compact, show }: { readonly items: readonly Item[]; readonly groups: TableGroups<Item>; readonly compact: boolean; readonly show?: RefObject<ShowRow | undefined> }) {
  const scroller = useRef<HTMLDivElement>(null);
  const own = useRef<ShowRow>(undefined);
  return (
    <ShowRowContext value={show ?? own}>
      <div ref={scroller}>
        <RowTable label="Items" layout="table-entities" columns={COLUMNS} inspect={LAST} shown={[{ id: 'name', label: 'Name', width: 200, shownByDefault: true }]} compact={compact} rows={items} scroller={scroller} groups={groups} />
      </div>
    </ShowRowContext>
  );
}

describe.each([
  ['Comfortable', false, ROW_HEIGHT],
  ['Compact', true, COMPACT_ROW_HEIGHT],
] as const)('group rows of one, two and three lines in %s', (_density, compact, rowHeight) => {
  const items: Item[] = Array.from({ length: 9 }, (_, at) => ({ key: `item ${at}`, type: ['one', 'two', 'three'][at % 3] ?? 'one' }));
  const groups = groupRows(items, (item) => typeGroupCell(item.type, item.type));
  const summaries = new Map(groups.map((group, at) => [group.key, Array.from({ length: at + 1 }, (_, line) => `line ${line + 1}`)]));
  const grouping: TableGroups<Item> = { id: 'type', groups, folded: new Set(), summaries, onFold: () => undefined };

  it('stand each line right under the one before, a group row 17 px taller for each further line, the list as tall as all of them', () => {
    render(<Grouped items={items} groups={grouping} compact={compact} />);
    const lines = within(screen.getByRole('treegrid')).getAllByRole('row').slice(1);
    const tops = lines.map((line) => Number.parseFloat(line.style.top));
    const heights = lines.map((line) => (line.dataset.group === undefined ? rowHeight : Number.parseFloat(line.style.height)));
    expect(heights.filter((_, at) => lines[at]?.dataset.group !== undefined)).toEqual([rowHeight, rowHeight + 17, rowHeight + 34]);
    for (let at = 1; at < lines.length; at += 1) expect(tops[at]).toBe((tops[at - 1] ?? 0) + (heights[at - 1] ?? 0));
    const list = screen.getByRole('treegrid').querySelector<HTMLElement>('.table-rows');
    expect(Number.parseFloat(list?.style.height ?? '')).toBe(heights.reduce((sum, height) => sum + height, 0));
    expect(lines.filter((line) => line.dataset.group !== undefined).map((line) => line.querySelectorAll('.table-group-line').length)).toEqual([1, 2, 3]);
  });
});

describe('a group row as drawn', () => {
  const items: Item[] = [{ key: 'item 0', type: 'one' }, { key: 'item 1', type: 'one' }];
  const groups = groupRows(items, (item) => typeGroupCell(item.type, item.type));
  const key = groups[0]?.key ?? '';

  it('draws every summary line, two that read the same included, with no clash of keys', () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    render(<Grouped items={items} groups={{ id: 'type', groups, folded: new Set(), summaries: new Map([[key, ['1 empty', '1 empty']]]), onFold: () => undefined }} compact={false} />);
    expect([...document.querySelectorAll('.table-group-line')].map((line) => line.textContent)).toEqual(['1 empty', '1 empty']);
    expect(errors).not.toHaveBeenCalled();
  });

  it('opens a folded group once to show a row, and shows the row as any other when the opening did not draw it', () => {
    const reveal = vi.fn(() => true);
    const show = createRef<ShowRow>() as RefObject<ShowRow | undefined>;
    render(<Grouped items={items} groups={{ id: 'type', groups, folded: new Set([key]), summaries: new Map(), onFold: () => undefined, reveal }} compact={false} show={show} />);
    expect(() => act(() => void show.current?.('item 1'))).not.toThrow();
    expect(reveal).toHaveBeenCalledTimes(1);
  });
});
