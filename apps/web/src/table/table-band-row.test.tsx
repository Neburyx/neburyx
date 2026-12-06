import { CanvasCommandsProvider } from '../canvas/canvas-commands.js';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { useMemo, useRef } from 'react';
import { describe, expect, it } from 'vitest';
import type { ColumnSpec } from './columns.js';
import { type Column } from './row-table.js';
import { SelectableTable } from './selectable-table.js';
import { bandHeight, tableLines } from './table-lines.js';
import { ROW_HEIGHT } from './row-window.js';
import {
  KeyBindingsProvider,
  createKeyBindingRegistry,
} from '../workspace/key-binding-registry.js';
import { ClientStateProvider } from '../state/context.js';
import { createClientState } from '../state/client-state.js';

interface Row {
  readonly key: string;
}

const COLUMNS: readonly Column<Row>[] = [
  { id: 'first', header: 'First', names: true, cell: (row) => row.key },
];
const LAST: Column<Row> = { id: 'second', header: 'Second', cell: () => 'x' };
const SHOWN: readonly ColumnSpec[] = [
  {
    id: 'first',
    label: 'First',
    width: 220,
    always: true,
    shownByDefault: true,
  },
];
const rowsOf = (count: number): Row[] =>
  Array.from({ length: count }, (_, at) => ({ key: `item ${at}` }));
const BAND =
  'Cut values · 3 · exact · not compared with each other or with whole values';

function Harness({
  rows,
  before,
}: {
  readonly rows: readonly Row[];
  readonly before: number;
}) {
  const scroller = useRef<HTMLDivElement>(null);
  const state = useMemo(() => createClientState(), []);
  const registry = useMemo(() => createKeyBindingRegistry(), []);
  return (
    <ClientStateProvider state={state}>
      <KeyBindingsProvider registry={registry}>
        <CanvasCommandsProvider>
          <div ref={scroller} data-testid="scroller">
            <SelectableTable
              label="Items"
              layout="table-entities"
              columns={COLUMNS}
              inspect={LAST}
              shown={SHOWN}
              compact={false}
              rows={rows}
              scroller={scroller}
              band={{ before, text: BAND }}
            />
          </div>
        </CanvasCommandsProvider>
      </KeyBindingsProvider>
    </ClientStateProvider>
  );
}

const focused = (): string => {
  const active = document.activeElement;
  if (!(active instanceof HTMLElement) || active === document.body)
    return 'nothing';
  return `row ${active.getAttribute('aria-rowindex')} ${active.querySelector('[role="rowheader"]')?.textContent}`;
};
const press = (key: string): void =>
  void fireEvent.keyDown(document.activeElement ?? document.body, { key });
const bandRow = (): HTMLElement | null => document.querySelector('[data-band]');
const rowFor = (title: string): HTMLElement => {
  const row = screen
    .getAllByRole('row')
    .find(
      (candidate) =>
        candidate.querySelector('[role="rowheader"]')?.textContent === title,
    );
  if (row === undefined) throw new Error(`no row ${title}`);
  return row;
};

describe('the band of cut values in a sorted table', () => {
  it('stands among the rows as a row of its own that spans the columns, with the text of the band', () => {
    render(<Harness rows={rowsOf(5)} before={3} />);
    const band = bandRow();
    expect(band?.getAttribute('role')).toBe('row');
    expect(band?.textContent).toBe(BAND);
    expect(
      band?.querySelector('[role="gridcell"]')?.getAttribute('aria-colspan'),
    ).toBe('2');
    expect(
      screen
        .getAllByRole('row')
        .map((row) =>
          row.getAttribute('data-band') !== null
            ? 'band'
            : (row.querySelector('[role="rowheader"]')?.textContent ?? 'head'),
        ),
    ).toEqual([
      'head',
      'item 0',
      'item 1',
      'item 2',
      'band',
      'item 3',
      'item 4',
    ]);
  });

  it('counts in the row indexes and the row count, so the rows after it are one further down', () => {
    render(<Harness rows={rowsOf(5)} before={3} />);
    expect(
      screen.getByRole('grid', { name: 'Items' }).getAttribute('aria-rowcount'),
    ).toBe('7');
    expect(
      screen
        .getAllByRole('row')
        .map((row) => row.getAttribute('aria-rowindex')),
    ).toEqual(['1', '2', '3', '4', '5', '6', '7']);
  });

  it('is passed over by the arrow keys, Home, End and the paging keys, in both directions', () => {
    render(<Harness rows={rowsOf(5)} before={3} />);
    act(() => rowFor('item 2').focus());
    press('ArrowDown');
    expect(focused()).toBe('row 6 item 3');
    press('ArrowUp');
    expect(focused()).toBe('row 4 item 2');
    press('End');
    expect(focused()).toBe('row 7 item 4');
    press('Home');
    expect(focused()).toBe('row 2 item 0');
    press('PageDown');
    expect(focused()).toBe('row 7 item 4');
  });

  it('holds still when nothing but the band lies beyond: a band after the last row, or before the first, is not a place', () => {
    render(<Harness rows={rowsOf(3)} before={3} />);
    act(() => rowFor('item 2').focus());
    press('ArrowDown');
    expect(focused()).toBe('row 4 item 2');
  });

  it('is not a row to select: a click on it selects nothing, and the rows around it keep their selection', () => {
    render(<Harness rows={rowsOf(5)} before={3} />);
    const band = bandRow();
    if (band === null) throw new Error('no band');
    fireEvent.click(band);
    expect(document.querySelectorAll('[aria-selected="true"]')).toHaveLength(0);
    expect(band.getAttribute('aria-selected')).toBeNull();
  });

  it('is a little lower than a row, and the rows after it stand lower by that much', () => {
    const lines = tableLines(rowsOf(5), undefined, ROW_HEIGHT, {
      before: 3,
      text: BAND,
    });
    expect(lines.keys).toHaveLength(6);
    expect(lines.layout.height(3)).toBe(bandHeight(ROW_HEIGHT));
    expect(lines.layout.top(4)).toBe(3 * ROW_HEIGHT + bandHeight(ROW_HEIGHT));
    expect(lines.layout.total).toBe(5 * ROW_HEIGHT + bandHeight(ROW_HEIGHT));
  });

  it('is not drawn while it is off screen, and the rows that are drawn keep their places', () => {
    render(<Harness rows={rowsOf(5000)} before={4000} />);
    expect(bandRow()).toBeNull();
    const scroller = screen.getByTestId('scroller');
    act(() => {
      scroller.scrollTop = 4000 * ROW_HEIGHT;
      fireEvent.scroll(scroller);
    });
    expect(bandRow()).not.toBeNull();
    expect(
      screen
        .getByRole('row', { name: /item 4001x/ })
        .getAttribute('aria-rowindex'),
    ).toBe('4004');
  });

  it('scrolls to a focused row beyond the band by where the band puts it', () => {
    render(<Harness rows={rowsOf(5000)} before={10} />);
    act(() => rowFor('item 0').focus());
    press('End');
    expect(focused()).toBe('row 5002 item 4999');
    expect(screen.getByTestId('scroller').scrollTop).toBeGreaterThan(
      4900 * ROW_HEIGHT,
    );
  });

  it('is not where the one tab stop stands: with the band first, the first row has it', () => {
    render(<Harness rows={rowsOf(3)} before={0} />);
    const stops = screen.getAllByRole('row').filter((row) => row.getAttribute('tabindex') === '0');
    expect(stops.map((row) => row.querySelector('[role="rowheader"]')?.textContent)).toEqual(['item 0']);
  });

  it('puts the tab stop on a row, not the band, when the row it stood on goes next to the band', () => {
    const view = render(<Harness rows={rowsOf(4)} before={2} />);
    act(() => rowFor('item 1').focus());
    view.rerender(<Harness rows={[...rowsOf(4)].filter((row) => row.key !== 'item 1')} before={1} />);
    const stops = screen.getAllByRole('row').filter((row) => row.getAttribute('tabindex') === '0');
    expect(stops).toHaveLength(1);
    expect(stops[0]?.hasAttribute('data-band')).toBe(false);
  });
});
