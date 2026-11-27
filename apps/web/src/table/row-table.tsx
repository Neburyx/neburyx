import { useContext, useEffect, useLayoutEffect, useState, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { HEADING_ROW } from './grid-keys.js';
import { ShowRowContext } from './row-openers.js';
import { ROW_HEIGHT, rowWindow, scrollShowing, UNMEASURED_HEIGHT } from './row-window.js';
import { useGridFocus } from './use-grid-focus.js';
import type { RowMarks } from './use-row-selection.js';

export interface Column<Row> {
  readonly header: string;
  /** What a screen reader calls the column when the visible heading says less. */
  readonly headerName?: string;
  readonly className?: string;
  /** The column that names the row. */
  readonly names?: true;
  readonly cell: (row: Row) => ReactNode;
}

export interface TableProps<Row extends { readonly key: string }> {
  readonly label: string;
  /** Gives the table its column widths in the stylesheet. */
  readonly layout: string;
  readonly columns: readonly Column<Row>[];
  readonly rows: readonly Row[];
  readonly scroller: RefObject<HTMLElement | null>;
  /** Absent where rows cannot be selected. */
  readonly marks?: RowMarks;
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

const cellClass = (column: Column<never>): string => (column.className === undefined ? 'table-cell' : `table-cell ${column.className}`);

/** A Shift-click adds a row; without this the browser would select the text between two rows as well, and the focus the press gives is given here instead. */
function holdTextSelection(event: MouseEvent<HTMLElement>): void {
  if (!event.shiftKey || !(event.target instanceof Element)) return;
  event.preventDefault();
  const place = event.target.closest<HTMLElement>('[data-column]') ?? event.currentTarget;
  place.focus({ preventScroll: true });
}

export function RowTable<Row extends { readonly key: string }>({ label, layout, columns, rows, scroller, marks }: TableProps<Row>) {
  const { scrollTop, height } = useViewport(scroller);
  const focus = useGridFocus({ keys: rows.map((row) => row.key), columns: columns.length, scroller, height });
  const { start, end } = rowWindow(rows.length, scrollTop, height);
  const showRow = useContext(ShowRowContext);
  useLayoutEffect(() => {
    showRow.current = (key) => {
      if (rows.length === 0) return null;
      const index = Math.max(0, rows.findIndex((row) => row.key === key));
      flushSync(() => focus.point(index));
      const box = scroller.current;
      // measured now: what took height from the list is on the page before the list's own size is read again
      if (box !== null) box.scrollTop = scrollShowing(index, box.scrollTop, box.clientHeight || height);
      return focus.grid.current?.querySelector<HTMLElement>(`[data-row="${index}"]`) ?? null;
    };
  });
  // the row that holds the focus stays in the document when it is scrolled away, or the focus would be lost with it
  const drawn = Array.from({ length: end - start }, (_, at) => start + at);
  if (focus.spot.row >= end) drawn.push(focus.spot.row);
  if (focus.spot.row >= 0 && focus.spot.row < start) drawn.unshift(focus.spot.row);
  const stop = (row: number, column: number | undefined): 0 | -1 => (focus.spot.row === row && focus.spot.column === column ? 0 : -1);
  return (
    <div role="grid" aria-label={label} aria-multiselectable={marks === undefined ? undefined : true} aria-rowcount={rows.length + 1} className={`table-grid ${layout}`} ref={focus.grid} onKeyDown={focus.onKeyDown} onBlur={(event) => focus.release(event.relatedTarget)}>
      <div role="rowgroup" className="table-head">
        <div role="row" aria-rowindex={1} className="table-row table-row-head">
          {columns.map((column, at) => (
            <span
              key={column.header}
              role="columnheader"
              className={cellClass(column)}
              aria-label={column.headerName}
              data-heading={at}
              tabIndex={stop(HEADING_ROW, at)}
              onFocus={() => focus.hold({ row: HEADING_ROW, column: at })}
            >
              {column.header}
            </span>
          ))}
        </div>
      </div>
      <div role="rowgroup" className="table-rows" style={{ height: rows.length * ROW_HEIGHT }}>
        {drawn.map((index) => {
          const row = rows[index];
          if (row === undefined) return null;
          return (
            <div
              key={row.key}
              role="row"
              aria-rowindex={index + 2}
              className="table-row"
              style={{ top: index * ROW_HEIGHT }}
              data-row={index}
              data-item={row.key}
              aria-selected={marks?.selection.has(row.key)}
              tabIndex={stop(index, undefined)}
              onClick={marks === undefined ? undefined : (event) => marks.click(row.key, event)}
              onMouseDown={marks === undefined ? undefined : holdTextSelection}
              onKeyDown={marks === undefined ? undefined : (event) => marks.press(row.key, event)}
              onFocus={(event) => {
                if (event.target === event.currentTarget) focus.hold({ row: index, column: undefined });
              }}
            >
              {columns.map((column, at) => (
                <span key={column.header} role={column.names === true ? 'rowheader' : 'gridcell'} className={cellClass(column)} data-column={at} tabIndex={stop(index, at)} onFocus={() => focus.hold({ row: index, column: at })}>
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
