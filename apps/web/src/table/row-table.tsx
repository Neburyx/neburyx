import { useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { gridColumns, type ColumnSpec } from './columns.js';
import { Heading } from './heading.js';
import type { SortKey } from './sort-keys.js';
import type { TableSort } from '../state/presentation-state.js';
import { HEADING_ROW } from './grid-keys.js';
import { ShowRowContext } from './row-openers.js';
import { COMPACT_ROW_HEIGHT, ROW_HEIGHT, rowWindow, scrollShowing, UNMEASURED_HEIGHT } from './row-window.js';
import { useGridFocus } from './use-grid-focus.js';
import type { RowMarks } from './use-row-selection.js';

export interface Column<Row> {
  readonly id: string;
  readonly header: string;
  /** What a screen reader calls the column when the visible heading says less. */
  readonly headerName?: string;
  readonly className?: string;
  /** A sentence the heading shows on hover and focus, marked "ⓘ". */
  readonly tip?: string;
  /** The column that names the row. */
  readonly names?: true;
  readonly cell: (row: Row) => ReactNode;
  /** What the column orders its rows by; absent for a column that does not sort. */
  readonly sortKey?: ((row: Row) => SortKey) | undefined;
  /** The column offers no sort because it holds a masked value or personal data under the mask. */
  readonly masked?: true;
}

export interface TableProps<Row extends { readonly key: string }> {
  readonly label: string;
  /** Gives the table its column widths in the stylesheet. */
  readonly layout: string;
  /** Every data column the table can show; `shown` picks and orders them, and `inspect` closes the row. */
  readonly columns: readonly Column<Row>[];
  readonly inspect: Column<Row>;
  readonly shown: readonly ColumnSpec[];
  readonly compact: boolean;
  readonly rows: readonly Row[];
  readonly scroller: RefObject<HTMLElement | null>;
  /** Absent where rows cannot be selected. */
  readonly marks?: RowMarks;
  /** The tab's sort, and what a press on a sortable heading does with the column's ID and name; absent where the table does not sort. */
  readonly sort?: TableSort | undefined;
  readonly onSort?: ((column: string, name: string) => void) | undefined;
}

function useViewport(scroller: RefObject<HTMLElement | null>): { readonly scrollTop: number; readonly height: number } {
  const [view, setView] = useState({ scrollTop: 0, height: UNMEASURED_HEIGHT });
  // an effect that runs after the commit: the scroller is the table's parent, whose ref is not set yet when a layout effect of the table runs
  useEffect(() => {
    const box = scroller.current;
    if (box === null) return undefined;
    const read = (): void => setView((held) => {
      const height = box.clientHeight || UNMEASURED_HEIGHT;
      return held.scrollTop === box.scrollTop && held.height === height ? held : { scrollTop: box.scrollTop, height };
    });
    read();
    box.addEventListener('scroll', read, { passive: true });
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(read);
    sizes?.observe(box);
    return () => {
      box.removeEventListener('scroll', read);
      sizes?.disconnect();
    };
  }, [scroller]);
  return view;
}

/** The columns as they sort: one that holds a masked value offers no sort and says so in its heading. */
export function withMask<Row>(columns: readonly Column<Row>[], masked: ReadonlySet<string>): readonly Column<Row>[] {
  return columns.map((column) => (masked.has(column.id) ? { ...column, sortKey: undefined, masked: true } : column));
}

const cellClass = (column: Column<never>): string => (column.className === undefined ? 'table-cell' : `table-cell ${column.className}`);

/** A Shift-click adds a row; without this the browser would select the text between two rows as well, and the focus the press gives is given here instead. */
function holdTextSelection(event: MouseEvent<HTMLElement>): void {
  if (!event.shiftKey || !(event.target instanceof Element)) return;
  event.preventDefault();
  const place = event.target.closest<HTMLElement>('[data-column]') ?? event.currentTarget;
  place.focus({ preventScroll: true });
}

export function RowTable<Row extends { readonly key: string }>({ label, layout, columns: every, inspect, shown, compact, rows, scroller, marks, sort, onSort }: TableProps<Row>) {
  const rowHeight = compact ? COMPACT_ROW_HEIGHT : ROW_HEIGHT;
  const columns = [...shown.flatMap((spec) => every.filter((column) => column.id === spec.id)), inspect];
  const { scrollTop, height } = useViewport(scroller);
  const focus = useGridFocus({ keys: rows.map((row) => row.key), columns: columns.map((column) => column.id), scroller, height, rowHeight });
  const { start, end } = rowWindow(rows.length, scrollTop, height, rowHeight);
  const showRow = useContext(ShowRowContext);
  useLayoutEffect(() => {
    showRow.current = (key) => {
      if (rows.length === 0) return null;
      const index = Math.max(0, rows.findIndex((row) => row.key === key));
      flushSync(() => focus.point(index));
      const box = scroller.current;
      // measured now: what took height from the list is on the page before the list's own size is read again
      if (box !== null) box.scrollTop = scrollShowing(index, box.scrollTop, box.clientHeight || height, rowHeight);
      return focus.grid.current?.querySelector<HTMLElement>(`[data-row="${index}"]`) ?? null;
    };
  });
  // a change of density moves every row, so the scroll is carried over and the focused row kept in view
  const drawnHeight = useRef(rowHeight);
  useLayoutEffect(() => {
    const before = drawnHeight.current;
    drawnHeight.current = rowHeight;
    const box = scroller.current;
    if (before === rowHeight || box === null) return;
    const carried = (box.scrollTop / before) * rowHeight;
    box.scrollTop = focus.spot.row >= 0 ? scrollShowing(focus.spot.row, carried, height, rowHeight) : carried;
  }, [rowHeight, scroller, focus.spot.row, height]);
  // the row that holds the focus stays in the document when it is scrolled away, or the focus would be lost with it
  const drawn = Array.from({ length: end - start }, (_, at) => start + at);
  if (focus.spot.row >= end) drawn.push(focus.spot.row);
  if (focus.spot.row >= 0 && focus.spot.row < start) drawn.unshift(focus.spot.row);
  const stop = (row: number, column: number | undefined): 0 | -1 => (focus.spot.row === row && focus.spot.column === column ? 0 : -1);
  return (
    <div role="grid" aria-label={label} aria-multiselectable={marks === undefined ? undefined : true} aria-rowcount={rows.length + 1} aria-colcount={columns.length} className={`table-grid ${layout}`} data-density={compact ? 'compact' : undefined} style={gridColumns(shown)} ref={focus.grid} onKeyDown={focus.onKeyDown} onBlur={(event) => focus.release(event.relatedTarget)}>
      <div role="rowgroup" className="table-head">
        <div role="row" aria-rowindex={1} className="table-row table-row-head">
          {columns.map((column, at) => (
            <Heading key={column.id} tip={column.tip} className={cellClass(column)} label={column.headerName} heading={at} colIndex={at + 1} tabIndex={stop(HEADING_ROW, at)} onFocus={() => focus.hold({ row: HEADING_ROW, column: at })} sort={column.sortKey === undefined || onSort === undefined ? undefined : { direction: sort?.column === column.id ? sort.direction : undefined, onSort: () => onSort(column.id, column.headerName ?? column.header) }} masked={column.masked}>
              {column.header}
            </Heading>
          ))}
        </div>
      </div>
      <div role="rowgroup" className="table-rows" style={{ height: rows.length * rowHeight }}>
        {drawn.map((index) => {
          const row = rows[index];
          if (row === undefined) return null;
          return (
            <div
              key={row.key}
              role="row"
              aria-rowindex={index + 2}
              className="table-row"
              style={{ top: index * rowHeight }}
              data-row={index}
              data-item={row.key}
              aria-selected={marks?.selection.has(row.key)}
              tabIndex={stop(index, undefined)}
              onClick={marks === undefined ? undefined : (event) => marks.click(row.key, event)}
              onMouseDown={marks === undefined ? undefined : holdTextSelection}
              onContextMenu={marks === undefined ? undefined : (event) => marks.menu(row.key, event)}
              onKeyDown={marks === undefined ? undefined : (event) => marks.press(row.key, event)}
              onFocus={(event) => {
                if (event.target === event.currentTarget) focus.hold({ row: index, column: undefined });
              }}
            >
              {columns.map((column, at) => (
                <span key={column.id} role={column.names === true ? 'rowheader' : 'gridcell'} className={cellClass(column)} aria-colindex={at + 1} data-column={at} tabIndex={stop(index, at)} onFocus={() => focus.hold({ row: index, column: at })}>
                  {column.cell(row)}
                </span>
              ))}
            </div>
          );
        })}
      </div>
    </div>
  );
}
