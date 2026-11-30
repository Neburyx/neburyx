import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { useRef } from 'react';
import { describe, expect, it } from 'vitest';
import { groupRows, typeGroupCell } from '../table/row-groups.js';
import { RowTable, type Column } from '../table/row-table.js';
import type { TableGroups } from '../table/table-lines.js';
import { READ_TABLE_SETS, type TableSets } from './table-readout.js';

interface Item {
  readonly key: string;
  readonly kind: string;
}

const COLUMNS: readonly Column<Item>[] = [{ id: 'name', header: 'Name', names: true, cell: (item) => <span className="table-value">{item.key}</span> }];
const LAST: Column<Item> = { id: 'end', header: '', cell: () => null };
const SHOWN = [{ id: 'name', label: 'Name', width: 200, shownByDefault: true }];

function Table({ items, groups }: { readonly items: readonly Item[]; readonly groups?: TableGroups<Item> }) {
  const scroller = useRef<HTMLDivElement>(null);
  return (
    <div ref={scroller} data-testid="scroller">
      <RowTable label="Items" layout="table-entities" columns={COLUMNS} inspect={LAST} shown={SHOWN} compact={false} rows={items} scroller={scroller} groups={groups} />
    </div>
  );
}

const read = (): TableSets => {
  const grid = document.querySelector<HTMLElement>('[aria-rowcount]');
  const reader: unknown = grid === null ? undefined : Reflect.get(grid, READ_TABLE_SETS);
  if (typeof reader !== 'function') throw new Error('NO_TABLE_READOUT');
  return reader() as TableSets;
};

describe('the table readout of a development build', () => {
  const items: Item[] = Array.from({ length: 400 }, (_, at) => ({ key: `item ${String(at).padStart(3, '0')}`, kind: at % 3 === 0 ? 'one' : 'two' }));

  it('gives every listed key in order, all drawn and carried, and the window the grid draws, whose rows are the slice at its offset', () => {
    render(<Table items={items} />);
    const scroller = screen.getByTestId('scroller');
    act(() => {
      scroller.scrollTop = 200 * 35;
      fireEvent.scroll(scroller);
    });
    const sets = read();
    expect(sets.listed).toEqual(items.map((item) => item.key));
    expect(sets.drawn).toEqual(sets.listed);
    expect(sets.carried).toEqual(sets.listed);
    expect(sets.window.start).toBeGreaterThan(150);
    // the first row holds the grid's one tab stop, so it stays drawn above the window
    expect(sets.window.kept).toBe(0);
    const places = [sets.window.kept ?? -1, ...Array.from({ length: sets.window.end - sets.window.start }, (_, at) => sets.window.start + at)].filter((place) => place >= 0);
    const rows = within(screen.getByRole('grid')).getAllByRole('row').slice(1);
    expect(rows.map((row) => row.dataset.item)).toEqual(places.map((place) => sets.lines[place]));
    expect(rows.map((row) => Number(row.getAttribute('aria-rowindex')))).toEqual(places.map((place) => place + 2));
  });

  it('while grouped, keeps a folded group’s rows listed but neither drawn nor carried, and lays out the group rows as lines', () => {
    const grouped = groupRows(items.slice(0, 6), (item) => typeGroupCell(item.kind, item.kind));
    const [first] = grouped;
    render(<Table items={items.slice(0, 6)} groups={{ id: 'type', groups: grouped, folded: new Set([first?.key ?? '']), summaries: new Map(), onFold: () => undefined }} />);
    const sets = read();
    expect(sets.listed).toEqual(items.slice(0, 6).map((item) => item.key));
    expect(sets.drawn).toEqual(['item 001', 'item 002', 'item 004', 'item 005']);
    expect(sets.carried).toEqual(sets.drawn);
    expect(sets.lines).toEqual([first?.key, grouped[1]?.key, ...sets.drawn]);
  });
});
