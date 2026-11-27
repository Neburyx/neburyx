/** A box of the page, as the browser's window counts it. */
export interface Box {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export type Edge = 'left' | 'right' | 'top' | 'bottom';

/** Something drawn over the canvas, and the edge of it that it stands at. */
export interface Cover {
  readonly edge: Edge;
  readonly box: Box;
}

const within = (outer: Box, inner: Box): boolean => inner.left >= outer.left && inner.right <= outer.right && inner.top >= outer.top && inner.bottom <= outer.bottom;
const overlaps = (one: Box, other: Box): boolean => one.left <= other.right && other.left <= one.right && one.top <= other.bottom && other.top <= one.bottom;

/** The part of the canvas inside every cover, each taken off from its own edge; the whole canvas when they leave nothing. */
function uncovered(canvas: Box, covers: readonly Cover[]): Box {
  const free = covers.reduce((left: Box, { edge, box }): Box => {
    switch (edge) {
      case 'left':
        return { ...left, left: Math.max(left.left, box.right) };
      case 'right':
        return { ...left, right: Math.min(left.right, box.left) };
      case 'top':
        return { ...left, top: Math.max(left.top, box.bottom) };
      case 'bottom':
        return { ...left, bottom: Math.min(left.bottom, box.top) };
      default: {
        const unreachable: never = edge;
        return unreachable;
      }
    }
    // the edges are read one by one: a box of the page holds none of them as its own, so a spread copies nothing
  }, { left: canvas.left, top: canvas.top, right: canvas.right, bottom: canvas.bottom });
  return free.right > free.left && free.bottom > free.top ? free : canvas;
}

/** How far to move the view so that an item can be seen: nothing when its whole box already can, else its centre to the centre of the uncovered part. With `centre`, an item that can be seen is moved there too. */
export function panToShow(item: Box, canvas: Box, covers: readonly Cover[], centre = false): { readonly x: number; readonly y: number } | undefined {
  if (!centre && within(canvas, item) && !covers.some(({ box }) => overlaps(box, item))) return undefined;
  const free = uncovered(canvas, covers);
  const x = (free.left + free.right) / 2 - (item.left + item.right) / 2;
  const y = (free.top + free.bottom) / 2 - (item.top + item.bottom) / 2;
  // an item larger than the free part is already as well placed as it can be when it stands at its centre
  return Math.abs(x) < 1 && Math.abs(y) < 1 ? undefined : { x, y };
}
