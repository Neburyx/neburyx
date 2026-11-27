/** The heights of the table as its frames draw them; the stylesheet's tokens hold the same figures. */
export const ROW_HEIGHT = 35;
export const COMPACT_ROW_HEIGHT = 28;
export const HEAD_HEIGHT = 28;
/** Rows drawn above and below those in view, so a scroll shows no gap before the next draw. */
export const EXTRA_ROWS = 6;
/** What a scroller shows before it has been measured, and where nothing measures it. */
export const UNMEASURED_HEIGHT = 332;

export interface RowWindow {
  readonly start: number;
  /** One past the last row drawn. */
  readonly end: number;
}

/** The rows to draw of `count` rows `rowHeight` high, for a scroller `height` high whose first `HEAD_HEIGHT` pixels the headings cover. */
export function rowWindow(count: number, scrollTop: number, height: number, rowHeight = ROW_HEIGHT): RowWindow {
  const first = Math.floor(Math.max(0, scrollTop) / rowHeight);
  const inView = Math.ceil(Math.max(0, height - HEAD_HEIGHT) / rowHeight) + 1;
  const start = Math.max(0, Math.min(first, count - inView) - EXTRA_ROWS);
  return { start, end: Math.min(count, start + inView + EXTRA_ROWS * 2) };
}

export const pageRows = (height: number, rowHeight = ROW_HEIGHT): number => Math.max(1, Math.floor((height - HEAD_HEIGHT) / rowHeight));

/** The scroll position that shows row `index` whole, moving as little as it can. */
export function scrollShowing(index: number, scrollTop: number, height: number, rowHeight = ROW_HEIGHT): number {
  const top = index * rowHeight;
  const bottom = top + rowHeight;
  const view = height - HEAD_HEIGHT;
  if (top < scrollTop) return top;
  return bottom > scrollTop + view ? Math.max(0, bottom - view) : scrollTop;
}
