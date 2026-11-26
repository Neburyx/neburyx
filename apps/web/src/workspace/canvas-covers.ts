import type { Cover, Edge } from '../canvas/show-item.js';

const FIXED: readonly (readonly [string, Edge])[] = [
  ['.graph-scope', 'top'],
  ['.selection-bar', 'top'],
  ['.region-tool-strip', 'left'],
  ['.region-toggles', 'bottom'],
  ['.region-zoom-controls', 'bottom'],
];

/** What is drawn over the canvas in `region` now: the scope lines, the selection bar, the tool strip, the bottom controls and the floating panels. */
export function coversOf(region: Element): readonly Cover[] {
  const canvas = region.getBoundingClientRect();
  const middle = (canvas.left + canvas.right) / 2;
  const found = FIXED.flatMap(([selector, edge]) => [...region.querySelectorAll(selector)].map((element): Cover => ({ edge, box: element.getBoundingClientRect() })));
  const panels = [...region.querySelectorAll('.floating-panel')].map((element): Cover => {
    const box = element.getBoundingClientRect();
    return { edge: (box.left + box.right) / 2 < middle ? 'left' : 'right', box };
  });
  return [...found, ...panels].filter(({ box }) => box.right > box.left && box.bottom > box.top);
}
