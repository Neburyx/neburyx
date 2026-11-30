/** Where the focus stands in the grid: on a row (`column` undefined), on a cell of it, or on a heading (`row` -1). */
export interface Spot {
  readonly row: number;
  readonly column: number | undefined;
}

export const HEADING_ROW = -1;

interface Bounds {
  readonly rows: number;
  readonly columns: number;
  /** The row a page key moves to from a row, down or up. */
  readonly page: (row: number, down: boolean) => number;
}

const clamp = (value: number, low: number, high: number): number => Math.min(high, Math.max(low, value));

function vertical(spot: Spot, row: number): Spot {
  if (row === HEADING_ROW) return { row, column: spot.column ?? 0 };
  return { row, column: spot.column };
}

/** The spot a key leads to, or nothing when the grid does not take the key. Up from the first row reaches the headings; Left from the first cell returns to the row. */
export function nextSpot(spot: Spot, key: string, bounds: Bounds): Spot | undefined {
  const last = bounds.rows - 1;
  const heading = spot.row === HEADING_ROW;
  const down = (by: number): Spot => vertical(spot, clamp(Math.max(spot.row, heading ? HEADING_ROW : 0) + by, 0, Math.max(0, last)));
  switch (key) {
    case 'ArrowDown':
      return bounds.rows === 0 ? spot : down(1);
    case 'ArrowUp':
      return spot.row <= 0 ? vertical(spot, HEADING_ROW) : vertical(spot, spot.row - 1);
    case 'PageDown':
      // from the headings a page reaches as far as from the first row, less the one step to it
      return bounds.rows === 0 ? spot : vertical(spot, clamp(heading ? bounds.page(0, true) - 1 : bounds.page(spot.row, true), 0, last));
    case 'PageUp':
      return bounds.rows === 0 ? spot : vertical(spot, clamp(heading ? 0 : bounds.page(spot.row, false), 0, last));
    case 'Home':
      return bounds.rows === 0 ? spot : vertical(spot, 0);
    case 'End':
      return bounds.rows === 0 ? spot : vertical(spot, last);
    case 'ArrowRight':
      return { row: spot.row, column: spot.column === undefined ? 0 : Math.min(bounds.columns - 1, spot.column + 1) };
    case 'ArrowLeft':
      if (spot.column === undefined) return spot;
      if (spot.column > 0) return { row: spot.row, column: spot.column - 1 };
      return heading ? spot : { row: spot.row, column: undefined };
    default:
      return undefined;
  }
}

/** Where an arrow key moves the focus within the heading row's funnels, or nothing when the grid moves it: Right from a label to its funnel, Left from a funnel to its label, and Left from a label to the funnel of the column before. */
export function columnFocusKey(event: { readonly key: string; readonly target: EventTarget; readonly altKey: boolean; readonly ctrlKey: boolean; readonly metaKey: boolean; readonly shiftKey: boolean }, grid: HTMLElement | null): { readonly target: HTMLElement; readonly column: number | undefined } | undefined {
  if (grid === null || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || !(event.target instanceof HTMLElement)) return undefined;
  if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return undefined;
  const heading = event.target.closest<HTMLElement>('[role="columnheader"]');
  if (heading === null) return undefined;
  const onFunnel = event.target.closest('.table-funnel') !== null;
  if (onFunnel) return event.key === 'ArrowLeft' ? { target: heading, column: undefined } : undefined;
  if (event.key === 'ArrowRight') {
    const funnel = heading.querySelector<HTMLElement>('.table-funnel');
    return funnel === null ? undefined : { target: funnel, column: undefined };
  }
  const before = Number(heading.dataset.heading) - 1;
  const funnel = grid.querySelector<HTMLElement>(`[data-heading="${before}"] .table-funnel`);
  return funnel === null ? undefined : { target: funnel, column: before };
}
