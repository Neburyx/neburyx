// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPACT_ROW_HEIGHT, entryLayout, evenLayout, EXTRA_ROWS, HEAD_HEIGHT, pageFrom, ROW_HEIGHT, rowWindow as windowOf, scrollShowing as showing } from './row-window.js';

const rowWindow = (count: number, scrollTop: number, height: number, rowHeight: number) => windowOf(evenLayout(count, rowHeight), scrollTop, height);
const scrollShowing = (index: number, scrollTop: number, height: number, rowHeight: number): number => showing(evenLayout(100_000, rowHeight), index, scrollTop, height);
const pageRows = (height: number, rowHeight: number): number => pageFrom(evenLayout(100_000, rowHeight), 50, true, height) - 50;

const HEIGHT = 304;
const drawn = (count: number, scrollTop: number): number => {
  const { start, end } = rowWindow(count, scrollTop, HEIGHT, ROW_HEIGHT);
  return end - start;
};

describe('the rows the table draws', () => {
  it('are the heights the stylesheet gives them', () => {
    const tokens = readFileSync(join(import.meta.dirname, '../styles/tokens.css'), 'utf8');
    expect(tokens).toContain(`--table-row-height: ${ROW_HEIGHT}px;`);
    expect(tokens).toContain(`--table-head-height: ${HEAD_HEIGHT}px;`);
    expect(tokens).toContain(`--table-row-compact-height: ${COMPACT_ROW_HEIGHT}px;`);
  });

  it('are none for no row and the one for one', () => {
    expect(rowWindow(0, 0, HEIGHT, ROW_HEIGHT)).toEqual({ start: 0, end: 0 });
    expect(rowWindow(1, 0, HEIGHT, ROW_HEIGHT)).toEqual({ start: 0, end: 1 });
  });

  it('are as many at 20,000 rows as at 5,000, wherever the table is scrolled', () => {
    // a view that starts on a row's edge shows whole rows; one that starts inside a row shows one more, cut at both ends
    const inView = Math.ceil((HEIGHT - HEAD_HEIGHT) / ROW_HEIGHT);
    for (const scrollTop of [0, 1000, 5000 * ROW_HEIGHT]) expect(drawn(5000, scrollTop)).toBeLessThanOrEqual(inView + 1 + EXTRA_ROWS * 2);
    expect(drawn(20_000, 3000 * ROW_HEIGHT)).toBe(drawn(5000, 3000 * ROW_HEIGHT));
    expect(drawn(5000, 3000 * ROW_HEIGHT)).toBe(inView + EXTRA_ROWS * 2);
    expect(drawn(5000, 3000 * ROW_HEIGHT + 10)).toBe(inView + 1 + EXTRA_ROWS * 2);
  });

  it('cover what is in view at the top, in the middle and at the end', () => {
    expect(rowWindow(5000, 0, HEIGHT, ROW_HEIGHT).start).toBe(0);
    const middle = rowWindow(5000, 100 * ROW_HEIGHT, HEIGHT, ROW_HEIGHT);
    expect(middle.start).toBe(100 - EXTRA_ROWS);
    expect(middle.end).toBeGreaterThan(100 + (HEIGHT - HEAD_HEIGHT) / ROW_HEIGHT);
    expect(rowWindow(5000, 10 ** 9, HEIGHT, ROW_HEIGHT).end).toBe(5000);
  });

  it('grow with a taller table', () => {
    expect(rowWindow(5000, 0, 900, ROW_HEIGHT).end).toBeGreaterThan(rowWindow(5000, 0, HEIGHT, ROW_HEIGHT).end);
  });

  it('move a page by the whole rows in view, and at least one', () => {
    expect(pageRows(HEIGHT, ROW_HEIGHT)).toBe(7);
    expect(pageRows(0, ROW_HEIGHT)).toBe(1);
  });

  it('scroll as little as shows a row whole under the headings', () => {
    const view = HEIGHT - HEAD_HEIGHT;
    expect(scrollShowing(0, 400, HEIGHT, ROW_HEIGHT)).toBe(0);
    expect(scrollShowing(3, 0, HEIGHT, ROW_HEIGHT)).toBe(0);
    expect(scrollShowing(20, 0, HEIGHT, ROW_HEIGHT)).toBe(21 * ROW_HEIGHT - view);
    expect(scrollShowing(10, 10 * ROW_HEIGHT, HEIGHT, ROW_HEIGHT)).toBe(10 * ROW_HEIGHT);
  });

  it('in Compact are figured from the 28 px row: none, one, and as many at 20,000 as at 5,000 with the extra rows each side', () => {
    expect(rowWindow(0, 0, HEIGHT, COMPACT_ROW_HEIGHT)).toEqual({ start: 0, end: 0 });
    expect(rowWindow(1, 0, HEIGHT, COMPACT_ROW_HEIGHT)).toEqual({ start: 0, end: 1 });
    const inView = Math.ceil((HEIGHT - HEAD_HEIGHT) / COMPACT_ROW_HEIGHT);
    const middle = rowWindow(5000, 100 * COMPACT_ROW_HEIGHT, HEIGHT, COMPACT_ROW_HEIGHT);
    expect(middle).toEqual({ start: 100 - EXTRA_ROWS, end: 100 + inView + EXTRA_ROWS });
    const far = rowWindow(20_000, 3000 * COMPACT_ROW_HEIGHT, HEIGHT, COMPACT_ROW_HEIGHT);
    expect(far.end - far.start).toBe(middle.end - middle.start);
    expect(rowWindow(5000, 5000 * COMPACT_ROW_HEIGHT, HEIGHT, COMPACT_ROW_HEIGHT).end).toBe(5000);
    expect(pageRows(HEIGHT, COMPACT_ROW_HEIGHT)).toBe(Math.floor((HEIGHT - HEAD_HEIGHT) / COMPACT_ROW_HEIGHT));
    expect(scrollShowing(50, 0, HEIGHT, COMPACT_ROW_HEIGHT)).toBe(51 * COMPACT_ROW_HEIGHT - (HEIGHT - HEAD_HEIGHT));
  });
});

describe('the lines a grouped table draws, of several heights', () => {
  // a group row of one, two and three lines, then its rows, over and over
  const heights = Array.from({ length: 3000 }, (_, at) => (at % 10 === 0 ? ROW_HEIGHT + 17 * ((at / 10) % 3) : ROW_HEIGHT));
  const layout = entryLayout(heights);

  it('stand one after the other with no gap, the total the sum of the heights', () => {
    for (let at = 1; at < 50; at += 1) expect(layout.top(at)).toBe(layout.top(at - 1) + layout.height(at - 1));
    expect(layout.total).toBe(heights.reduce((sum, height) => sum + height, 0));
  });

  it('cover what is in view wherever the table is scrolled, with the extra lines each side', () => {
    for (const scrollTop of [0, 517, 20_000, layout.total - 100, layout.total + 500]) {
      const { start, end } = windowOf(layout, scrollTop, HEIGHT);
      const top = Math.min(scrollTop, layout.total - (HEIGHT - HEAD_HEIGHT));
      expect(layout.top(start)).toBeLessThanOrEqual(Math.max(0, top));
      expect(end === layout.count || layout.top(end) >= top + HEIGHT - HEAD_HEIGHT).toBe(true);
      expect(end - start).toBeLessThanOrEqual(Math.ceil((HEIGHT - HEAD_HEIGHT) / ROW_HEIGHT) + 1 + EXTRA_ROWS * 2);
    }
  });

  it('scroll as little as shows a line whole, a tall group row included', () => {
    const tall = 20;
    expect(layout.height(tall)).toBe(ROW_HEIGHT + 34);
    const shown = showing(layout, tall, 0, HEIGHT);
    expect(shown).toBe(layout.top(tall) + layout.height(tall) - (HEIGHT - HEAD_HEIGHT));
    expect(showing(layout, tall, layout.top(tall) + 10, HEIGHT)).toBe(layout.top(tall));
  });

  it('move a page by the height of the view in pixels, at least one line', () => {
    const view = HEIGHT - HEAD_HEIGHT;
    const down = pageFrom(layout, 5, true, HEIGHT);
    expect(layout.top(down)).toBeLessThanOrEqual(layout.top(5) + view);
    expect(layout.top(down + 1)).toBeGreaterThan(layout.top(5) + view);
    const up = pageFrom(layout, 40, false, HEIGHT);
    expect(layout.top(up)).toBeGreaterThanOrEqual(layout.top(40) - view);
    expect(layout.top(up - 1)).toBeLessThan(layout.top(40) - view);
    expect(pageFrom(layout, 0, false, HEIGHT)).toBe(0);
    expect(pageFrom(layout, 7, true, 0)).toBe(8);
  });
});
