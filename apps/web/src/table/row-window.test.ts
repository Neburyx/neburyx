// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { COMPACT_ROW_HEIGHT, EXTRA_ROWS, HEAD_HEIGHT, pageRows, ROW_HEIGHT, rowWindow, scrollShowing } from './row-window.js';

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
    const inView = Math.ceil((HEIGHT - HEAD_HEIGHT) / ROW_HEIGHT) + 1;
    for (const scrollTop of [0, 1000, 5000 * ROW_HEIGHT]) expect(drawn(5000, scrollTop)).toBeLessThanOrEqual(inView + EXTRA_ROWS * 2);
    expect(drawn(20_000, 3000 * ROW_HEIGHT)).toBe(drawn(5000, 3000 * ROW_HEIGHT));
    expect(drawn(5000, 3000 * ROW_HEIGHT)).toBe(inView + EXTRA_ROWS * 2);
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
    const inView = Math.ceil((HEIGHT - HEAD_HEIGHT) / COMPACT_ROW_HEIGHT) + 1;
    const middle = rowWindow(5000, 100 * COMPACT_ROW_HEIGHT, HEIGHT, COMPACT_ROW_HEIGHT);
    expect(middle).toEqual({ start: 100 - EXTRA_ROWS, end: 100 - EXTRA_ROWS + inView + EXTRA_ROWS * 2 });
    const far = rowWindow(20_000, 3000 * COMPACT_ROW_HEIGHT, HEIGHT, COMPACT_ROW_HEIGHT);
    expect(far.end - far.start).toBe(middle.end - middle.start);
    expect(rowWindow(5000, 5000 * COMPACT_ROW_HEIGHT, HEIGHT, COMPACT_ROW_HEIGHT).end).toBe(5000);
    expect(pageRows(HEIGHT, COMPACT_ROW_HEIGHT)).toBe(Math.floor((HEIGHT - HEAD_HEIGHT) / COMPACT_ROW_HEIGHT));
    expect(scrollShowing(50, 0, HEIGHT, COMPACT_ROW_HEIGHT)).toBe(51 * COMPACT_ROW_HEIGHT - (HEIGHT - HEAD_HEIGHT));
  });
});
