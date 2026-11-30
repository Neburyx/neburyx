/** Where a filter popover stands, from the frames: 232 wide, at most 320 high, 4 px above the heading row, held 16 px inside the drawer and 16 px below the canvas's top. */
const POPOVER_WIDTH = 232;
const POPOVER_MAX_HEIGHT = 320;
const HEADING_GAP = 4;
const EDGE = 16;
const LABEL_LEAD = 8;

/** Positions in one coordinate space, the canvas column's, in pixels. */
export interface PlacementInput {
  readonly headingTop: number;
  readonly canvasTop: number;
  readonly drawerLeft: number;
  readonly drawerRight: number;
  readonly labelLeft: number;
  readonly columnRight: number;
  /** A number column is right-aligned, so its popover lines up with the column's right edge. */
  readonly numeric: boolean;
}

/** The popover's left edge, where its foot stands (it grows upward from there), and the most it may be high. */
export interface Placement {
  readonly left: number;
  readonly foot: number;
  readonly maxHeight: number;
}

export function placePopover(input: PlacementInput): Placement {
  const wanted = input.numeric ? input.columnRight + LABEL_LEAD - POPOVER_WIDTH : input.labelLeft - LABEL_LEAD;
  const lowest = input.drawerLeft + EDGE;
  const highest = input.drawerRight - EDGE - POPOVER_WIDTH;
  // a drawer narrower than the popover and its two margins keeps the left margin
  const left = Math.max(lowest, Math.min(wanted, highest));
  const foot = input.headingTop - HEADING_GAP;
  const room = Math.max(0, foot - (input.canvasTop + EDGE));
  return { left, foot, maxHeight: Math.min(POPOVER_MAX_HEIGHT, room) };
}

/**
 * Whether a funnel can still be seen and pressed: its middle not under the fixed first column or the pinned last one, and inside the drawer. Its popover closes when it is not.
 * The middle, not the edges, so a funnel the browser scrolls to stand against a pinned column, as focusing it can, keeps its popover open.
 */
export function isFunnelInView(funnel: { readonly left: number; readonly right: number }, open: { readonly left: number; readonly right: number }): boolean {
  const middle = (funnel.left + funnel.right) / 2;
  return middle >= open.left && middle <= open.right;
}
