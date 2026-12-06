import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { HEADING_ROW, nextSpot, type Spot } from './grid-keys.js';
import { pageFrom, scrollShowing, type RowLayout } from './row-window.js';

interface Held extends Spot {
  /** The item the row is of, so the focus follows it when the rows change. */
  readonly key: string | undefined;
  /** The column the place is in, so the focus stays in it when columns are turned on or off. */
  readonly columnId: string | undefined;
}

interface Options {
  readonly keys: readonly string[];
  /** The shown columns in their order. */
  readonly columns: readonly string[];
  readonly scroller: RefObject<HTMLElement | null>;
  readonly height: number;
  /** Where each line of `keys` stands. */
  readonly layout: RowLayout;
  /** A row held the focus and no row is left; true when the focus was put elsewhere, outside the grid. */
  readonly onEmptied?: (() => boolean) | undefined;
  /** Whether a line is a group row, which has no cell stops. */
  readonly isGroup?: ((row: number) => boolean) | undefined;
  /** A line that is no place of the grid: a step onto it goes on to the next line the same way. */
  readonly isBand?: ((row: number) => boolean) | undefined;
  /** The line that takes the place of a held line that is gone, by key, when there is one: a group row's first row as the grouping is removed. */
  readonly standIn?: ((key: string) => string | undefined) | undefined;
}

/** Where a held column is now; a column turned off takes its place with it, so the place moves to the nearest column of the earlier order still shown, the one after it first. */
function columnOf(id: string, shown: readonly string[], before: readonly string[]): number {
  const now = shown.indexOf(id);
  if (now >= 0) return now;
  const was = before.indexOf(id);
  for (let step = 1; was >= 0 && step < before.length; step += 1) {
    for (const near of [before[was + step], before[was - step]]) {
      const at = near === undefined ? -1 : shown.indexOf(near);
      if (at >= 0) return at;
    }
  }
  return Math.max(0, shown.length - 1);
}

/** Where a row whose item is gone stands now: at the next item of the earlier order still listed, else the one before it, else the nearest place. */
function rowAfterGone(key: string, keys: readonly string[], before: readonly string[], fallback: number): number {
  const was = before.indexOf(key);
  if (was < 0) return fallback;
  const now = new Map(keys.map((candidate, at) => [candidate, at]));
  for (let at = was + 1; at < before.length; at += 1) {
    const found = now.get(before[at] ?? '');
    if (found !== undefined) return found;
  }
  for (let at = was - 1; at >= 0; at -= 1) {
    const found = now.get(before[at] ?? '');
    if (found !== undefined) return found;
  }
  return fallback;
}

/**
 * The one place of the grid the Tab key reaches, and where the arrows move it. The place follows its item when rows change, and goes to the nearest row when the item is gone; if the grid held the focus, it keeps it.
 */
export function useGridFocus({ keys, columns, scroller, height, layout, onEmptied, isGroup, isBand, standIn }: Options) {
  const [held, setHeld] = useState<Held>({ row: 0, column: undefined, key: undefined, columnId: undefined });
  const shownBefore = useRef(columns);
  const keysBefore = useRef(keys);
  const grid = useRef<HTMLDivElement>(null);
  const within = useRef(false);
  const moved = useRef(false);

  // a held line that is gone hands the place to its stand-in, kept as the held item from then on
  const replaced = held.key === undefined || keys.includes(held.key) ? undefined : standIn?.(held.key);
  const placed = replaced === undefined ? -1 : keys.indexOf(replaced);
  if (replaced !== undefined && placed >= 0) setHeld({ row: placed, column: undefined, key: replaced, columnId: undefined });
  const at = held.key === undefined ? -1 : placed >= 0 ? placed : keys.indexOf(held.key);
  // the place is kept up with the item, so that the nearest row is known when the item goes
  if (at >= 0 && held.row !== HEADING_ROW && held.row !== at) setHeld({ ...held, row: at });
  const nearest = Math.max(0, Math.min(held.row, keys.length - 1));
  const landed = held.row === HEADING_ROW ? HEADING_ROW : at >= 0 ? at : held.key === undefined ? nearest : rowAfterGone(held.key, keys, keysBefore.current, nearest);
  // the band is no place: a place that lands on it is the next line, or the one before at the end
  const row = landed === HEADING_ROW || isBand?.(landed) !== true ? landed : isBand?.(landed + 1) !== true && landed + 1 < keys.length ? landed + 1 : Math.max(0, landed - 1);
  const column = held.columnId === undefined ? undefined : columnOf(held.columnId, columns, shownBefore.current);
  // the place is kept up with its column too: a column that went is replaced in the place by the one it moved to, so later renders keep it there
  if (held.columnId !== undefined && column !== undefined && columns[column] !== held.columnId) setHeld({ ...held, column, columnId: columns[column] });
  useLayoutEffect(() => {
    shownBefore.current = columns;
    // the order rows had while the held item was listed, so the row after it is known when it goes
    if (held.key === undefined || keys.includes(held.key)) keysBefore.current = keys;
  });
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
    if (!moved.current && keys.length === 0 && held.row !== HEADING_ROW && onEmptied?.() === true) {
      within.current = false;
      return;
    }
    const selector = spot.row === HEADING_ROW ? `[data-heading="${spot.column ?? 0}"]` : spot.column === undefined ? `[data-row="${spot.row}"]` : `[data-row="${spot.row}"] [data-column="${spot.column}"]`;
    const target = grid.current?.querySelector<HTMLElement>(selector);
    // a heading's funnel keeps the focus it holds; a cell gives it back to its row when the row is the place
    const inHeading = spot.row === HEADING_ROW && target?.contains(document.activeElement) === true && !moved.current;
    if (target && target !== document.activeElement && !inHeading) target.focus({ preventScroll: true });
    // a cell reached by key is brought clear of the pinned columns, which the scroller's padding keeps it from under
    if (moved.current && spot.column !== undefined) target?.scrollIntoView?.({ block: 'nearest', inline: 'nearest' });
    moved.current = false;
  });

  const onKeyDown = (event: KeyboardEvent): void => {
    if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
    let step = nextSpot(spot, event.key, { rows: keys.length, columns: columns.length, page: (from, down) => pageFrom(layout, from, down, height) });
    if (step === undefined) return;
    if (step.row !== HEADING_ROW && isBand?.(step.row) === true) {
      const direction = spot.row !== HEADING_ROW && step.row < spot.row ? -1 : 1;
      const beyond = step.row + direction;
      // nothing past the band on that side: the place stays where it is, and the key still does nothing else
      if (beyond < 0 || beyond >= keys.length || isBand?.(beyond) === true) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      step = { ...step, row: beyond };
    }
    // a group row is one stop: the focus rests on the row, never in a cell of it
    const next = step.row !== HEADING_ROW && isGroup?.(step.row) === true ? { row: step.row, column: undefined } : step;
    event.preventDefault();
    event.stopPropagation();
    moved.current = true;
    const box = scroller.current;
    if (box !== null && next.row !== HEADING_ROW) box.scrollTop = scrollShowing(layout, next.row, box.scrollTop, height);
    setHeld({ ...next, key: keys[next.row], columnId: next.column === undefined ? undefined : columns[next.column] });
  };

  return {
    grid,
    spot,
    onKeyDown,
    /** Moves the focus to a line, as a key does, scrolling it into view. */
    moveTo(index: number): void {
      moved.current = true;
      const box = scroller.current;
      if (box !== null) box.scrollTop = scrollShowing(layout, index, box.scrollTop, height);
      setHeld({ row: index, column: undefined, key: keys[index], columnId: undefined });
    },
    /** Makes a row the grid's place, so that it is drawn wherever the list is scrolled. */
    point(index: number): void {
      setHeld({ row: index, column: undefined, key: keys[index], columnId: undefined });
    },
    /** A pointer or Tab put the focus on a place of the grid. */
    hold(next: Spot): void {
      within.current = true;
      if (next.row !== spot.row || next.column !== spot.column || held.key !== keys[next.row]) setHeld({ ...next, key: keys[next.row], columnId: next.column === undefined ? undefined : columns[next.column] });
    },
    /** The focus left for something outside the grid. A row taken away by new rows names nowhere to go and keeps it. */
    release(to: EventTarget | null): void {
      if (to instanceof Node && grid.current !== null && !grid.current.contains(to)) within.current = false;
    },
  };
}
