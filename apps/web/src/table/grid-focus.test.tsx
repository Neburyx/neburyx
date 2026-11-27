import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useRef } from 'react';
import { describe, expect, it, vi } from 'vitest';
import type { ColumnSpec } from './columns.js';
import { RowTable, type Column } from './row-table.js';

interface Row {
  readonly key: string;
}

const COLUMNS: readonly Column<Row>[] = [{ id: 'first', header: 'First', names: true, cell: (row) => row.key }];
const LAST: Column<Row> = { id: 'second', header: 'Second', cell: () => 'x' };
const SHOWN: readonly ColumnSpec[] = [{ id: 'first', label: 'First', width: 220, always: true, shownByDefault: true }];
const rowsOf = (count: number, skip: ReadonlySet<number> = new Set()): Row[] => Array.from({ length: count }, (_, at) => at).filter((at) => !skip.has(at)).map((at) => ({ key: `item ${at}` }));

function Harness({ rows }: { readonly rows: readonly Row[] }) {
  const scroller = useRef<HTMLDivElement>(null);
  return (
    <>
      <button type="button">before</button>
      <div ref={scroller} data-testid="scroller">
        <RowTable label="Items" layout="table-entities" columns={COLUMNS} inspect={LAST} shown={SHOWN} compact={false} rows={rows} scroller={scroller} />
      </div>
      <p>plain text</p>
      <button type="button">after</button>
    </>
  );
}

const focused = (): string => {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body) return 'nothing';
  if (active.getAttribute('role') === 'row') return `row ${active.getAttribute('aria-rowindex')} ${active.querySelector('[role="rowheader"]')?.textContent}`;
  return `${active.getAttribute('role') ?? active.tagName.toLowerCase()} ${active.textContent}`;
};
const press = (key: string): void => void fireEvent.keyDown(document.activeElement ?? document.body, { key });
const first = (): HTMLElement => {
  const row = screen.getAllByRole('row')[1];
  if (row === undefined) throw new Error('no row');
  return row;
};

describe('the grid of the table', () => {
  it('says how many rows it has with the headings, and each drawn row its place', () => {
    render(<Harness rows={rowsOf(5000)} />);
    expect(screen.getByRole('grid', { name: 'Items' }).getAttribute('aria-rowcount')).toBe('5001');
    const rows = screen.getAllByRole('row');
    expect(rows.length).toBeLessThan(40);
    expect(rows.slice(0, 3).map((row) => row.getAttribute('aria-rowindex'))).toEqual(['1', '2', '3']);
  });

  it('reaches the first and the last row from anywhere and scrolls to them', () => {
    render(<Harness rows={rowsOf(5000)} />);
    act(() => first().focus());
    press('End');
    expect(focused()).toBe('row 5001 item 4999');
    expect(screen.getByTestId('scroller').scrollTop).toBeGreaterThan(0);
    press('Home');
    expect(focused()).toBe('row 2 item 0');
    expect(screen.getByTestId('scroller').scrollTop).toBe(0);
    press('PageDown');
    expect(focused()).toBe('row 10 item 8');
    press('ArrowUp');
    expect(focused()).toBe('row 9 item 7');
    press('PageUp');
    expect(focused()).toBe('row 2 item 0');
  });

  it('moves into the cells with Right, across them, and back to the row with Left, and up to the headings', () => {
    render(<Harness rows={rowsOf(3)} />);
    act(() => first().focus());
    press('ArrowRight');
    expect(focused()).toBe('rowheader item 0');
    press('ArrowRight');
    press('ArrowRight');
    expect(focused()).toBe('gridcell x');
    press('ArrowDown');
    expect(focused()).toBe('gridcell x');
    expect(document.activeElement?.closest('[role="row"]')?.getAttribute('aria-rowindex')).toBe('3');
    press('ArrowLeft');
    press('ArrowLeft');
    expect(focused()).toBe('row 3 item 1');
    press('ArrowUp');
    press('ArrowUp');
    expect(focused()).toBe('columnheader First');
    press('ArrowRight');
    expect(focused()).toBe('columnheader Second');
    press('ArrowDown');
    expect(document.activeElement?.closest('[role="row"]')?.getAttribute('aria-rowindex')).toBe('2');
  });

  it('is reached by one Tab and left by the next', async () => {
    render(<Harness rows={rowsOf(40)} />);
    const user = userEvent.setup();
    screen.getByRole('button', { name: 'before' }).focus();
    await user.tab();
    expect(focused()).toBe('row 2 item 0');
    await user.tab();
    expect(focused()).toBe('button after');
    await user.tab({ shift: true });
    expect(focused()).toBe('row 2 item 0');
  });

  it('draws the rows the table is scrolled to', () => {
    render(<Harness rows={rowsOf(5000)} />);
    const scroller = screen.getByTestId('scroller');
    act(() => {
      scroller.scrollTop = 35_000;
      fireEvent.scroll(scroller);
    });
    expect(screen.getByRole('row', { name: /item 1000x/ })).toBeTruthy();
    expect(screen.queryByRole('row', { name: /^item 100x/ })).toBeNull();
  });

  it('keeps the focus on a row that is scrolled out of view, and still draws it', () => {
    render(<Harness rows={rowsOf(5000)} />);
    act(() => first().focus());
    const scroller = screen.getByTestId('scroller');
    act(() => {
      scroller.scrollTop = 100_000;
      fireEvent.scroll(scroller);
    });
    expect(focused()).toBe('row 2 item 0');
    expect(screen.getAllByRole('row').length).toBeLessThan(40);
  });

  it('follows the item when rows change, and goes to the nearest row when the item is gone', () => {
    const view = render(<Harness rows={rowsOf(20)} />);
    act(() => first().focus());
    press('ArrowDown');
    press('ArrowDown');
    expect(focused()).toBe('row 4 item 2');
    view.rerender(<Harness rows={rowsOf(20, new Set([0]))} />);
    expect(focused()).toBe('row 3 item 2');
    view.rerender(<Harness rows={rowsOf(20, new Set([0, 2]))} />);
    expect(focused()).toBe('row 3 item 3');
  });

  it('does not take the focus back after it was taken elsewhere', async () => {
    const view = render(<Harness rows={rowsOf(20)} />);
    const user = userEvent.setup();
    act(() => first().focus());
    await user.click(screen.getByRole('button', { name: 'after' }));
    view.rerender(<Harness rows={rowsOf(19)} />);
    expect(focused()).toBe('button after');
    act(() => first().focus());
    await user.click(screen.getByText('plain text'));
    view.rerender(<Harness rows={rowsOf(18)} />);
    expect(focused()).toBe('nothing');
  });

  it('keeps the keys it takes from the page around it, and leaves the others alone', () => {
    const heard = vi.fn();
    render(
      <div onKeyDown={(event) => heard(event.key)}>
        <Harness rows={rowsOf(40)} />
      </div>,
    );
    act(() => first().focus());
    for (const key of ['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']) press(key);
    expect(heard).not.toHaveBeenCalled();
    press('a');
    fireEvent.keyDown(document.activeElement ?? document.body, { key: 'ArrowDown', ctrlKey: true });
    expect(heard.mock.calls.map(([key]) => key)).toEqual(['a', 'ArrowDown']);
  });
});
