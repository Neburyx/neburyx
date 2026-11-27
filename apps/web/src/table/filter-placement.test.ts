// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isFunnelInView, placePopover, type PlacementInput } from './filter-placement.js';

// the 1440 frames: the canvas column from x 0, the drawer 1384 wide, its heading row at y 560 of the canvas region
const wide: PlacementInput = { headingTop: 560, canvasTop: 0, drawerLeft: 0, drawerRight: 1384, labelLeft: 252, columnRight: 396, numeric: false, contentHeight: 222 };

describe('where a filter popover stands', () => {
  it('opens upward with its foot 4 px above the heading row and its left edge 8 px before the label (T4a)', () => {
    expect(placePopover(wide)).toEqual({ left: 244, top: 334, height: 222 });
  });

  it('lines a number column up by its right edge, 8 px past the column', () => {
    expect(placePopover({ ...wide, labelLeft: 790, columnRight: 874, numeric: true }).left).toBe(874 + 8 - 232);
  });

  it('is held 16 px inside the drawer near its end (T4h) and its start, and inside a narrow drawer beside a dock (T4j)', () => {
    expect(placePopover({ ...wide, labelLeft: 1240 }).left).toBe(1384 - 16 - 232);
    expect(placePopover({ ...wide, labelLeft: 16 }).left).toBe(16);
    expect(placePopover({ ...wide, drawerRight: 612, labelLeft: 444 }).left).toBe(612 - 16 - 232);
  });

  it('is never more than 320 high, and never closer than 16 px to the canvas top in a short window (T4i)', () => {
    expect(placePopover({ ...wide, contentHeight: 900 }).height).toBe(320);
    const short = placePopover({ ...wide, headingTop: 300, contentHeight: 900 });
    expect(short).toEqual({ left: 244, top: 16, height: 300 - 4 - 16 });
  });

  it('has no room left at all rather than a negative height when the heading row is at the canvas top', () => {
    expect(placePopover({ ...wide, headingTop: 10 }).height).toBe(0);
  });
});

describe('whether a funnel is in view while the drawer scrolls sideways', () => {
  const open = { left: 236, right: 1384 - 89 };

  it('is out of view under the fixed first column, under the pinned last one, or past the drawer', () => {
    expect(isFunnelInView({ left: 230, right: 240 }, open)).toBe(false);
    expect(isFunnelInView({ left: 1300, right: 1310 }, open)).toBe(false);
  });

  it('is in view between them', () => {
    expect(isFunnelInView({ left: 286, right: 296 }, open)).toBe(true);
  });
});
