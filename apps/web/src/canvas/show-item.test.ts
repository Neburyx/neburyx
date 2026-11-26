import { describe, expect, it } from 'vitest';
import { panToShow, type Box, type Cover } from './show-item.js';

const CANVAS: Box = { left: 56, top: 48, right: 1056, bottom: 648 };
const box = (left: number, top: number, right: number, bottom: number): Box => ({ left, top, right, bottom });
const COVERS: readonly Cover[] = [
  { edge: 'top', box: box(72, 64, 400, 112) },
  { edge: 'left', box: box(72, 128, 112, 360) },
  { edge: 'right', box: box(716, 112, 1040, 600) },
  { edge: 'bottom', box: box(72, 596, 360, 632) },
];
/** The centre of what the covers leave: from the strip to the right panel, from the scope lines to the bottom controls. */
const CENTRE = { x: (112 + 716) / 2, y: (112 + 596) / 2 };
const to = (point: { x: number; y: number }, covers = COVERS): { x: number; y: number } | undefined => {
  const delta = panToShow(point, CANVAS, covers);
  return delta === undefined ? undefined : { x: point.x + delta.x, y: point.y + delta.y };
};

describe('showing a selected item', () => {
  it('moves nothing for a point in the canvas under no cover, also at its edge', () => {
    expect(to({ x: 500, y: 300 })).toBeUndefined();
    expect(to({ x: 56, y: 640 }, [])).toBeUndefined();
  });

  it.each([
    ['left of the canvas', { x: -300, y: 300 }],
    ['right of it', { x: 1400, y: 300 }],
    ['above it', { x: 500, y: -20 }],
    ['below it', { x: 500, y: 900 }],
  ])('brings a point %s to the centre of the uncovered part', (_where, point) => {
    expect(to(point)).toEqual(CENTRE);
  });

  it.each([
    ['the scope lines', { x: 200, y: 90 }],
    ['the tool strip', { x: 90, y: 200 }],
    ['a right panel', { x: 800, y: 300 }],
    ['the bottom controls', { x: 200, y: 610 }],
  ])('brings a point under %s to the centre of the uncovered part', (_cover, point) => {
    expect(to(point)).toEqual(CENTRE);
  });

  it('uses the centre of the canvas when the covers leave nothing', () => {
    const all: readonly Cover[] = [{ edge: 'left', box: box(56, 48, 900, 648) }, { edge: 'right', box: box(500, 48, 1056, 648) }];
    expect(to({ x: 100, y: 300 }, all)).toEqual({ x: 556, y: 348 });
  });
});
