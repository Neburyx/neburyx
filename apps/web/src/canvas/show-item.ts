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

const holds = (box: Box, point: { readonly x: number; readonly y: number }): boolean => point.x >= box.left && point.x <= box.right && point.y >= box.top && point.y <= box.bottom;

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
  }, canvas);
  return free.right > free.left && free.bottom > free.top ? free : canvas;
}

/** How far to move the view so that `point` can be seen: nothing when it already can, else to the centre of the uncovered part. */
export function panToShow(point: { readonly x: number; readonly y: number }, canvas: Box, covers: readonly Cover[]): { readonly x: number; readonly y: number } | undefined {
  if (holds(canvas, point) && !covers.some(({ box }) => holds(box, point))) return undefined;
  const free = uncovered(canvas, covers);
  return { x: (free.left + free.right) / 2 - point.x, y: (free.top + free.bottom) / 2 - point.y };
}
