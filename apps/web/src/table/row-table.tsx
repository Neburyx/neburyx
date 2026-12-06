import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import { flushSync } from 'react-dom';
import { gridColumns, type ColumnSpec } from './columns.js';
import { Heading } from './heading.js';
import { columnFocusKey } from './grid-keys.js';
import type { SortKey } from './sort-keys.js';
import type { CellReading, FilterKind } from './filter-model.js';
import type { TableSort } from '../state/presentation-state.js';
import { HEADING_ROW } from './grid-keys.js';
import { ShowRowContext } from './row-openers.js';
import { COMPACT_ROW_HEIGHT, ROW_HEIGHT, rowWindow, scrollShowing, UNMEASURED_HEIGHT, type RowLayout } from './row-window.js';
import { GROUP_COPY, groupCount } from './group-copy.js';
import type { RowGroup } from './row-groups.js';
import { drawnSummaries, tableLines, type TableBand, type TableGroups, type TableLines } from './table-lines.js';
import { keyboardFocused, useCutTip } from './cut-tip.js';
import { publishTableSets } from '../dev/table-readout.js';
import { treeLevel, treeRowCount, treeRowIndex } from './group-tree.js';
import { useGridFocus } from './use-grid-focus.js';
import type { RowMarks } from './use-row-selection.js';
import { UiIcon } from '../shell/ui-icon.js';

export interface Column<Row> {
  readonly id: string;
  readonly header: string;
  /** What a screen reader calls the column when the visible heading says less. */
  readonly headerName?: string;
  readonly className?: string;
  /** A sentence the heading shows on hover and focus, marked with the info icon. */
  readonly tip?: string;
  /** The column that names the row. */
  readonly names?: true;
  readonly cell: (row: Row) => ReactNode;
  /** What the column orders its rows by; absent for a column that does not sort. */
  readonly sortKey?: ((row: Row) => SortKey) | undefined;
  /** The column offers no sort because it holds a masked value or personal data under the mask. */
  readonly masked?: true;
  /** What the search and the filters read in a cell when it is not what the column sorts by, as an origin chosen by its kind; else they read `sortKey`, kept here when the mask takes the sort away. */
  readonly cellKey?: ((row: Row) => CellReading) | undefined;
  /** How the column is filtered; absent where its heading offers no funnel. */
  readonly filter?: ColumnFilterSpec | undefined;
}

/** How a column is filtered: its kind, what its popover says of the values, and whether the funnel stays once the column holds a masked value. */
export interface ColumnFilterSpec {
  readonly kind: FilterKind;
  /** A number column's unit, in its popover's title. */
  readonly unit?: string | undefined;
  /** How a date column's times are read, beside **Clear**. */
  readonly note?: string;
  /** A built-in column keeps its funnel under the mask, since a masked cell is never matched; a property column gives it up. */
  readonly keptUnderMask?: true;
}

/** What a column's cell holds for the search and the filters: the key sort orders it by, or why it holds none. */
export const cellReading = <Row,>(column: Column<Row>, row: Row): CellReading => (column.cellKey ?? column.sortKey)?.(row) ?? { blank: 'empty' };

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
  /** A sorted table with cut values: the band that stands before the first of them, among the rows. */
  readonly band?: TableBand | undefined;
  readonly scroller: RefObject<HTMLElement | null>;
  /** Absent where rows cannot be selected. */
  readonly marks?: RowMarks;
  /** The tab's sort, and what a press on a sortable heading does with the column's ID and name; absent where the table does not sort. */
  readonly sort?: TableSort | undefined;
  readonly onSort?: ((column: string, name: string) => void) | undefined;
  /** The tab's filters as the headings show them; absent where the table does not filter. */
  readonly funnels?: Funnels | undefined;
  /** A row held the focus and no row is left: puts the focus somewhere else and says so, or leaves it to the headings. */
  readonly onEmptied?: (() => boolean) | undefined;
  /** The tab's grouping; absent while its rows are not grouped. */
  readonly groups?: TableGroups<Row> | undefined;
}

/** Which columns' filters narrow, whose popover is open, and what a press on a funnel does. */
export interface Funnels {
  readonly active: ReadonlySet<string>;
  readonly open: string | undefined;
  readonly onToggle: (column: string) => void;
}

export interface Viewport {
  readonly scrollTop: number;
  readonly height: number;
  /** The width the scroller shows, which a group row spans while the drawer scrolls sideways. */
  readonly width: number;
}

/** Where the scroller is scrolled to and how much of the table it shows; measured where `measured` is not given. */
export function useViewport(scroller: RefObject<HTMLElement | null>, measured?: Viewport): Viewport {
  const [view, setView] = useState<Viewport>({ scrollTop: 0, height: UNMEASURED_HEIGHT, width: 0 });
  const own = measured === undefined;
  // an effect that runs after the commit: the scroller is the table's parent, whose ref is not set yet when a layout effect of the table runs
  useEffect(() => {
    const box = scroller.current;
    if (box === null || !own) return undefined;
    const read = (): void => setView((held) => {
      const height = box.clientHeight || UNMEASURED_HEIGHT;
      const width = box.clientWidth;
      return held.scrollTop === box.scrollTop && held.height === height && held.width === width ? held : { scrollTop: box.scrollTop, height, width };
    });
    read();
    box.addEventListener('scroll', read, { passive: true });
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(read);
    sizes?.observe(box);
    return () => {
      box.removeEventListener('scroll', read);
      sizes?.disconnect();
    };
  }, [scroller, own]);
  return measured ?? view;
}

/** The columns as they sort: one that holds a masked value offers no sort and says so in its heading. */
export function withMask<Row>(columns: readonly Column<Row>[], masked: ReadonlySet<string>): readonly Column<Row>[] {
  return columns.map((column) =>
    masked.has(column.id) ? { ...column, sortKey: undefined, cellKey: column.cellKey ?? column.sortKey, masked: true, filter: column.filter?.keptUnderMask === true ? column.filter : undefined } : column,
  );
}

const cellClass = (column: Column<never>): string => (column.className === undefined ? 'table-cell' : `table-cell ${column.className}`);

/** A Shift-click adds a row; without this the browser would select the text between two rows as well, and the focus the press gives is given here instead. */
function holdTextSelection(event: MouseEvent<HTMLElement>): void {
  if (!event.shiftKey || !(event.target instanceof Element)) return;
  event.preventDefault();
  const place = event.target.closest<HTMLElement>('[data-column]') ?? event.currentTarget;
  place.focus({ preventScroll: true });
}

/** Where the line at the top of the view stands after the lines move, by its place within it, so a change of density or of a group row's height keeps what was in view. */
function carriedScroll(before: RowLayout, after: RowLayout, scrollTop: number): number {
  if (before.count === 0 || after.count === 0) return scrollTop;
  const line = Math.min(before.at(scrollTop), after.count - 1);
  const within = scrollTop - before.top(line);
  return after.top(line) + (within * after.height(line)) / Math.max(1, before.height(line));
}

interface GroupRowProps<Row> {
  readonly group: RowGroup<Row>;
  readonly expanded: boolean;
  /** The summary lines as drawn; under 1100 px they stand under the name. */
  readonly summaries: readonly string[];
  readonly narrow: boolean;
  /** The selected rows inside a folded group. */
  readonly selected: number;
  readonly columns: number;
}

/** A group row: one cell over the columns with the fold mark, the group's name and count, and its summary lines. */
function GroupCell<Row>({ group, expanded, summaries, narrow, selected, columns }: GroupRowProps<Row>) {
  return (
    <span role="gridcell" aria-colspan={columns} className="table-group" data-narrow={narrow ? '' : undefined}>
      <UiIcon name={expanded ? 'triangle-down' : 'triangle-right'} className="table-group-mark" />
      <span className="table-group-head">
        <span className="table-group-name" data-blank={group.blank === undefined ? undefined : ''}>
          {group.name}
        </span>
        <span className="table-group-count">{groupCount(group.rows.length, expanded ? 0 : selected)}</span>
      </span>
      {summaries.length === 0 ? null : (
        <span className="table-group-lines">
          {summaries.map((line, at) => (
            // two lines may read the same, as two wrapped columns' counts can, so a line is known by its place
            <span key={at} className="table-group-line">
              {line}
            </span>
          ))}
        </span>
      )}
    </span>
  );
}

export function RowTable<Row extends { readonly key: string }>({ label, layout: columnsLayout, columns: every, inspect, shown, compact, rows, groups: grouping, lines: given, view: measured, scroller, marks, sort, onSort, funnels, onEmptied }: TableProps<Row> & { readonly lines?: TableLines<Row>; readonly view?: Viewport }) {
  const own = useMemo(() => given ?? tableLines(rows, grouping, compact ? COMPACT_ROW_HEIGHT : ROW_HEIGHT), [given, rows, grouping, compact]);
  const { lines, keys, layout, groups } = own;
  const columns = [...shown.flatMap((spec) => every.filter((column) => column.id === spec.id)), inspect];
  const { scrollTop, height, width } = useViewport(scroller, measured);
  // a group row that is gone hands the focus on: to its first row as the grouping is removed, to the first line as it changes
  // a group row that goes while the grouping holds, as a filter empties it, gives the focus to the nearest line instead, as any line that goes does
  const before = useRef<{ readonly id: string | undefined; readonly firstRows: ReadonlyMap<string, string | undefined> }>({ id: undefined, firstRows: new Map() });
  useLayoutEffect(() => {
    before.current = { id: groups?.id, firstRows: new Map((groups?.groups ?? []).map((group) => [group.key, group.rows[0]?.key])) };
  });
  const standIn = (key: string): string | undefined => {
    const { id, firstRows } = before.current;
    if (!firstRows.has(key)) return undefined;
    if (groups === undefined) return firstRows.get(key);
    return groups.id === id ? undefined : keys[0];
  };
  const focus = useGridFocus({ keys, columns: columns.map((column) => column.id), scroller, height, layout, onEmptied, isGroup: (row) => lines[row]?.kind === 'group', isBand: (row) => lines[row]?.kind === 'band', standIn });
  const { start, end } = rowWindow(layout, scrollTop, height);
  const showRow = useContext(ShowRowContext);
  const revealing = useRef(false);
  useLayoutEffect(() => {
    // development builds: the table's sets for a browser check, as the canvas gives its drawing
    if (__DEV_TOOLS__ && focus.grid.current !== null) {
      publishTableSets(focus.grid.current, () => {
        const drawnRows = lines.flatMap((line) => (line.kind === 'row' ? [line.key] : []));
        const kept = focus.spot.row >= 0 && (focus.spot.row < start || focus.spot.row >= end) ? focus.spot.row : undefined;
        return { listed: rows.map((row) => row.key), lines: keys, drawn: drawnRows, carried: drawnRows, window: { start, end, kept } };
      });
    }
    const show = (key: string): HTMLElement | null => {
      if (keys.length === 0) return null;
      const index = Math.max(0, keys.indexOf(key));
      flushSync(() => focus.point(index));
      const box = scroller.current;
      // measured now: what took height from the list is on the page before the list's own size is read again
      if (box !== null) box.scrollTop = scrollShowing(layout, index, box.scrollTop, box.clientHeight || height);
      return focus.grid.current?.querySelector<HTMLElement>(`[data-row="${index}"]`) ?? null;
    };
    showRow.current = (key) => {
      // a row inside a folded group opens its group first, once, and is then shown by the table drawn again; a row its group's opening did not draw is shown as any other
      if (keys.includes(key) || groups?.reveal === undefined || revealing.current) return show(key);
      let opened = false;
      flushSync(() => {
        opened = groups.reveal?.(key) === true;
      });
      if (!opened) return show(key);
      revealing.current = true;
      try {
        return showRow.current?.(key) ?? null;
      } finally {
        revealing.current = false;
      }
    };
  });
  // a change of density moves every line, as a change of width moves the lines after a group row whose summaries wrap again, so the scroll is carried over and the focused line kept in view
  const drawnLayout = useRef({ layout, compact, width });
  useLayoutEffect(() => {
    const before = drawnLayout.current;
    drawnLayout.current = { layout, compact, width };
    const box = scroller.current;
    const moved = before.compact !== compact || (groups !== undefined && before.width !== width && before.layout.total !== layout.total);
    if (!moved || box === null) return;
    const carried = carriedScroll(before.layout, layout, box.scrollTop);
    box.scrollTop = focus.spot.row >= 0 ? scrollShowing(layout, focus.spot.row, carried, height) : carried;
  }, [layout, compact, width, groups, scroller, focus.spot.row, height]);
  // the row that holds the focus stays in the document when it is scrolled away, or the focus would be lost with it
  const drawn = Array.from({ length: end - start }, (_, at) => start + at);
  if (focus.spot.row >= end) drawn.push(focus.spot.row);
  if (focus.spot.row >= 0 && focus.spot.row < start) drawn.unshift(focus.spot.row);
  const stop = (row: number, column: number | undefined): 0 | -1 => (focus.spot.row === row && focus.spot.column === column ? 0 : -1);
  // folding the group of the focused row gives the focus to the group row, which stays
  const fold = (group: RowGroup<Row>, folded: boolean): void => {
    if (groups === undefined) return;
    const held = lines[focus.spot.row];
    if (folded && held?.kind === 'row' && held.group?.key === group.key) focus.point(keys.indexOf(group.key));
    groups.onFold(group, folded);
  };
  // a group row folds by key: Enter and Space toggle it, → expands and ← collapses it; Shift+F10 and the menu key do nothing on it
  const onGroupKey = (event: KeyboardEvent<HTMLDivElement>, group: RowGroup<Row>, expanded: boolean): void => {
    if (event.target !== event.currentTarget || event.altKey || event.ctrlKey || event.metaKey) return;
    const menu = event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey);
    const toggle = !event.shiftKey && (event.key === 'Enter' || event.key === ' ');
    const unfold = !event.shiftKey && event.key === 'ArrowRight';
    const foldUp = !event.shiftKey && event.key === 'ArrowLeft';
    if (!menu && !toggle && !unfold && !foldUp) return;
    event.preventDefault();
    event.stopPropagation();
    if (menu || (toggle && event.repeat)) return;
    if (toggle) fold(group, expanded);
    else if (unfold && !expanded) fold(group, false);
    else if (foldUp && expanded) fold(group, true);
  };
  // in the heading row the arrows step through each label and then its funnel
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // ← on a row of a group, the row itself focused, goes to its group row
    const held = lines[focus.spot.row];
    if (event.key === 'ArrowLeft' && !event.altKey && !event.ctrlKey && !event.metaKey && !event.shiftKey && held?.kind === 'row' && held.group !== undefined && focus.spot.column === undefined) {
      event.preventDefault();
      event.stopPropagation();
      focus.moveTo(keys.indexOf(held.group.key));
      return;
    }
    const step = columnFocusKey(event, focus.grid.current);
    if (step === undefined) {
      focus.onKeyDown(event);
      return;
    }
    event.preventDefault();
    event.stopPropagation();
    if (step.column !== undefined) focus.hold({ row: HEADING_ROW, column: step.column });
    step.target.focus({ preventScroll: true });
  };
  const grouped = groups !== undefined;
  // a group name cut before its count shows in full in a tip
  const nameTip = useCutTip();
  return (
    <div role={grouped ? 'treegrid' : 'grid'} aria-label={label} aria-multiselectable={marks === undefined ? undefined : true} aria-rowcount={treeRowCount(lines)} aria-colcount={columns.length} className={`table-grid ${columnsLayout}`} data-density={compact ? 'compact' : undefined} style={width > 0 ? ({ ...gridColumns(shown), '--table-view-width': `${width}px` } as CSSProperties) : gridColumns(shown)} ref={focus.grid} onKeyDown={onKeyDown} onBlur={(event) => focus.release(event.relatedTarget)}>
      <div role="rowgroup" className="table-head">
        <div role="row" aria-rowindex={1} className="table-row table-row-head">
          {columns.map((column, at) => (
            <Heading key={column.id} tip={column.tip} className={cellClass(column)} label={column.headerName} heading={at} colIndex={at + 1} tabIndex={stop(HEADING_ROW, at)} onFocus={() => focus.hold({ row: HEADING_ROW, column: at })} sort={column.sortKey === undefined || onSort === undefined ? undefined : { direction: sort?.column === column.id ? sort.direction : undefined, onSort: () => onSort(column.id, column.header) }} masked={column.masked} column={column.id} funnel={column.filter === undefined || funnels === undefined ? undefined : { name: column.headerName ?? column.header, active: funnels.active.has(column.id), open: funnels.open === column.id, onToggle: () => funnels.onToggle(column.id) }}>
              {column.header}
            </Heading>
          ))}
        </div>
      </div>
      <div role="rowgroup" className="table-rows" style={{ height: layout.total }}>
        {drawn.map((index) => {
          const line = lines[index];
          if (line === undefined) return null;
          if (line.kind === 'band') {
            return (
              <div key={line.key} role="row" aria-rowindex={treeRowIndex(index)} className="table-row table-band-row" style={{ top: layout.top(index), height: layout.height(index) }} data-band="">
                <div role="gridcell" aria-colspan={columns.length} className="table-band-cell">
                  {line.text}
                </div>
              </div>
            );
          }
          if (line.kind === 'group') {
            const { group, expanded } = line;
            return (
              <div
                key={line.key}
                role="row"
                aria-rowindex={treeRowIndex(index)}
                aria-level={treeLevel(line)}
                aria-expanded={expanded}
                className="table-row table-group-row"
                style={{ top: layout.top(index), height: layout.height(index) }}
                data-row={index}
                data-group={line.key}
                tabIndex={stop(index, undefined)}
                onClick={() => fold(group, expanded)}
                onKeyDown={(event) => onGroupKey(event, group, expanded)}
                onFocus={(event) => {
                  if (event.target !== event.currentTarget) return;
                  focus.hold({ row: index, column: undefined });
                  if (keyboardFocused(event.currentTarget)) nameTip.above(event.currentTarget, event.currentTarget.querySelector('.table-group-name'), group.name);
                }}
                onBlur={nameTip.hide}
                onMouseEnter={(event) => nameTip.above(event.currentTarget, event.currentTarget.querySelector('.table-group-name'), group.name)}
                onMouseLeave={nameTip.hide}
              >
                <GroupCell group={group} expanded={expanded} summaries={groups === undefined ? [] : drawnSummaries(groups, line.key)} narrow={groups?.narrow === true} selected={marks === undefined ? 0 : group.rows.filter((member) => marks.selection.has(member.key)).length} columns={columns.length} />
              </div>
            );
          }
          const { row } = line;
          return (
            <div
              key={row.key}
              role="row"
              aria-rowindex={treeRowIndex(index)}
              aria-level={grouped ? treeLevel(line) : undefined}
              className="table-row"
              style={{ top: layout.top(index) }}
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
      {nameTip.tip}
    </div>
  );
}
