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
const around = (point: { x: number; y: number }, reach = 0): Box => box(point.x - reach, point.y - reach, point.x + reach, point.y + reach);
/** Where the item's centre ends up, or nothing when the view stays. */
const to = (point: { x: number; y: number }, covers = COVERS, reach = 0): { x: number; y: number } | undefined => {
  const delta = panToShow(around(point, reach), CANVAS, covers);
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

  // the page hands boxes whose edges are read through the prototype, so a copy made by spreading one holds none of them
  it('takes the covers off boxes as the page hands them', () => {
    class PageBox implements Box {
      readonly #of: Box;
      constructor(of: Box) {
        this.#of = of;
      }
      get left(): number { return this.#of.left; }
      get top(): number { return this.#of.top; }
      get right(): number { return this.#of.right; }
      get bottom(): number { return this.#of.bottom; }
    }
    const delta = panToShow(new PageBox(around({ x: 800, y: 300 })), new PageBox(CANVAS), COVERS.map(({ edge, box: of }) => ({ edge, box: new PageBox(of) })));
    expect(delta).toEqual({ x: CENTRE.x - 800, y: CENTRE.y - 300 });
  });

  it('moves an item in clear view to the centre only when it is asked to centre', () => {
    const item = around({ x: 500, y: 300 }, 24);
    expect(panToShow(item, CANVAS, COVERS)).toBeUndefined();
    expect(panToShow(item, CANVAS, COVERS, true)).toEqual({ x: CENTRE.x - 500, y: CENTRE.y - 300 });
    expect(panToShow(around(CENTRE, 24), CANVAS, COVERS, true)).toBeUndefined();
  });

  it('uses the centre of the canvas when the covers leave nothing', () => {
    const all: readonly Cover[] = [{ edge: 'left', box: box(56, 48, 900, 648) }, { edge: 'right', box: box(500, 48, 1056, 648) }];
    expect(to({ x: 100, y: 300 }, all)).toEqual({ x: 556, y: 348 });
  });

  it.each([
    ['under the scope lines', { x: 200, y: 130 }],
    ['under a right panel', { x: 700, y: 300 }],
    ['cut by the canvas’s own edge', { x: 60, y: 480 }],
  ])('moves an item whose centre is clear but whose box is partly %s', (_case, point) => {
    expect(to(point)).toBeUndefined();
    expect(to(point, COVERS, 24)).toEqual(CENTRE);
  });

  it('leaves an item whose whole box is clear, and one larger than the free part that already stands at its centre', () => {
    expect(to({ x: 500, y: 300 }, COVERS, 24)).toBeUndefined();
    expect(to(CENTRE, COVERS, 400)).toBeUndefined();
  });
});

