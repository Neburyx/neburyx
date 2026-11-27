import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { HEADING_ROW, nextSpot, type Spot } from './grid-keys.js';
import { pageRows, scrollShowing } from './row-window.js';

interface Held extends Spot {
  /** The item the row is of, so the focus follows it when the rows change. */
  readonly key: string | undefined;
}

interface Options {
  readonly keys: readonly string[];
  readonly columns: number;
  readonly scroller: RefObject<HTMLElement | null>;
  readonly height: number;
  readonly rowHeight: number;
}

/**
 * The one place of the grid the Tab key reaches, and where the arrows move it. The place follows its item when rows change, and goes to the nearest row when the item is gone; if the grid held the focus, it keeps it.
 */
export function useGridFocus({ keys, columns, scroller, height, rowHeight }: Options) {
  const [held, setHeld] = useState<Held>({ row: 0, column: undefined, key: undefined });
  const grid = useRef<HTMLDivElement>(null);
  const within = useRef(false);
  const moved = useRef(false);

  const at = held.key === undefined ? -1 : keys.indexOf(held.key);
  // the place is kept up with the item, so that the nearest row is known when the item goes
  if (at >= 0 && held.row !== HEADING_ROW && held.row !== at) setHeld({ ...held, row: at });
  const row = held.row === HEADING_ROW ? HEADING_ROW : at >= 0 ? at : Math.max(0, Math.min(held.row, keys.length - 1));
  // a column turned off takes its place with it, so the place moves to the nearest column still shown
  const column = held.column === undefined ? undefined : Math.min(held.column, columns - 1);
  const spot: Spot = keys.length === 0 ? { row: HEADING_ROW, column: column ?? 0 } : { row, column };

  // a press anywhere else takes the focus away for good, also where nothing takes it
  useEffect(() => {
    const left = (event: Event): void => {
      if (event.target instanceof Node && grid.current !== null && !grid.current.contains(event.target)) within.current = false;
    };
    document.addEventListener('pointerdown', left, true);
    return () => document.removeEventListener('pointerdown', left, true);
  }, []);

  useLayoutEffect(() => {
    // the focus is put back only where the grid had it and nothing else has it since
    const active = document.activeElement;
    const lost = active === null || active === document.body || grid.current?.contains(active) === true;
    if (!moved.current && !(within.current && lost)) return;
    const selector = spot.row === HEADING_ROW ? `[data-heading="${spot.column ?? 0}"]` : spot.column === undefined ? `[data-row="${spot.row}"]` : `[data-row="${spot.row}"] [data-column="${spot.column}"]`;
    const target = grid.current?.querySelector<HTMLElement>(selector);
    if (target && target !== document.activeElement) target.focus({ preventScroll: true });
    // a cell reached by key is brought clear of the pinned columns, which the scroller's padding keeps it from under
    if (moved.current && spot.column !== undefined) target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    moved.current = false;
  });

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    const next = nextSpot(spot, event.key, { rows: keys.length, columns, page: pageRows(height, rowHeight) });
    if (next === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    moved.current = true;
    const box = scroller.current;
    if (box !== null && next.row !== HEADING_ROW) box.scrollTop = scrollShowing(next.row, box.scrollTop, height, rowHeight);
    setHeld({ ...next, key: keys[next.row] });
  };

  return {
    grid,
    spot,
    onKeyDown,
    /** Makes a row the grid's place, so that it is drawn wherever the list is scrolled. */
    point(index: number): void {
      setHeld({ row: index, column: undefined, key: keys[index] });
    },
    /** A pointer or Tab put the focus on a place of the grid. */
    hold(next: Spot): void {
      within.current = true;
      if (next.row !== spot.row || next.column !== spot.column || held.key !== keys[next.row]) setHeld({ ...next, key: keys[next.row] });
    },
    /** The focus left for something outside the grid. A row taken away by new rows names nowhere to go and keeps it. */
    release(to: EventTarget | null): void {
      if (to instanceof Node && grid.current !== null && !grid.current.contains(to)) within.current = false;
    },
  };
}
