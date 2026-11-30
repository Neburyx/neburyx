import { entryAt, entryOffsets } from './group-tree.js';

/** The heights of the table as its frames draw them; the stylesheet's tokens hold the same figures. */
export const ROW_HEIGHT = 35;
export const COMPACT_ROW_HEIGHT = 28;
export const HEAD_HEIGHT = 28;
/** Rows drawn above and below those in view, so a scroll shows no gap before the next draw. */
export const EXTRA_ROWS = 6;
/** What a scroller shows before it has been measured, and where nothing measures it. */
export const UNMEASURED_HEIGHT = 332;

/** Where the table's lines stand: rows of one height, or, while grouped, group rows that take a line more for each further summary line. */
export interface RowLayout {
  readonly count: number;
  /** The height of every line together. */
  readonly total: number;
  top(index: number): number;
  height(index: number): number;
  /** The line at a height from the top: the last that starts at or above it. */
  at(offset: number): number;
}

/** `count` lines, each `rowHeight` high. */
export function evenLayout(count: number, rowHeight: number): RowLayout {
  return {
    count,
    total: count * rowHeight,
    top: (index) => index * rowHeight,
    height: () => rowHeight,
    at: (offset) => Math.max(0, Math.min(count - 1, Math.floor(offset / rowHeight))),
  };
}

/** Lines of the heights given, in order, placed by one running sum of them. */
export function entryLayout(heights: readonly number[]): RowLayout {
  const offsets = entryOffsets(heights);
  return {
    count: heights.length,
    total: offsets.at(-1) ?? 0,
    top: (index) => offsets[index] ?? 0,
    height: (index) => heights[index] ?? 0,
    at: (offset) => entryAt(offsets, offset),
  };
}

export interface RowWindow {
  readonly start: number;
  /** One past the last row drawn. */
  readonly end: number;
}

const viewOf = (height: number): number => Math.max(0, height - HEAD_HEIGHT);

/** The lines to draw for a scroller `height` high whose first `HEAD_HEIGHT` pixels the headings cover: those in view and `EXTRA_ROWS` each side. */
export function rowWindow(layout: RowLayout, scrollTop: number, height: number): RowWindow {
  if (layout.count === 0) return { start: 0, end: 0 };
  const view = viewOf(height);
  // a scroll past the end shows the last lines, so the window is figured from the furthest the list can scroll
  const top = Math.min(Math.max(0, scrollTop), Math.max(0, layout.total - view));
  const first = layout.at(top);
  const last = layout.at(Math.max(0, scrollTop) + view);
  return { start: Math.max(0, first - EXTRA_ROWS), end: Math.min(layout.count, last + 1 + EXTRA_ROWS) };
}

/**
 * The line a page key moves to from `index`: down, the last line that starts within a view's height below it; up, the first that starts within a view's height above it; at
 * least one line either way.
 */
export function pageFrom(layout: RowLayout, index: number, down: boolean, height: number): number {
  if (layout.count === 0) return 0;
  const view = viewOf(height);
  const from = layout.top(index);
  if (down) return Math.min(layout.count - 1, Math.max(index + 1, layout.at(from + view)));
  const above = layout.at(Math.max(0, from - view));
  const first = layout.top(above) >= from - view ? above : above + 1;
  return Math.max(0, Math.min(index - 1, first));
}

/** The scroll position that shows line `index` whole, moving as little as it can. */
export function scrollShowing(layout: RowLayout, index: number, scrollTop: number, height: number): number {
  const top = layout.top(index);
  const bottom = top + layout.height(index);
  const view = viewOf(height);
  if (top < scrollTop) return top;
  return bottom > scrollTop + view ? Math.max(0, bottom - view) : scrollTop;
}
