// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { isFunnelInView, placePopover, type PlacementInput } from './filter-placement.js';

// the 1440 frames: the canvas column from x 0, the drawer 1384 wide, its heading row at y 560 of the canvas region
const wide: PlacementInput = { headingTop: 560, canvasTop: 0, drawerLeft: 0, drawerRight: 1384, labelLeft: 252, columnRight: 396, numeric: false };

describe('where a filter popover stands', () => {
  it('opens upward with its foot 4 px above the heading row and its left edge 8 px before the label ', () => {
    expect(placePopover(wide)).toEqual({ left: 244, foot: 556, maxHeight: 320 });
  });

  it('lines a number column up by its right edge, 8 px past the column', () => {
    expect(placePopover({ ...wide, labelLeft: 790, columnRight: 874, numeric: true }).left).toBe(874 + 8 - 232);
  });

  it('is held 16 px inside the drawer near its end and its start, and inside a narrow drawer beside a dock', () => {
    expect(placePopover({ ...wide, labelLeft: 1240 }).left).toBe(1384 - 16 - 232);
    expect(placePopover({ ...wide, labelLeft: 16 }).left).toBe(16);
    expect(placePopover({ ...wide, drawerRight: 612, labelLeft: 444 }).left).toBe(612 - 16 - 232);
  });

  it('is never more than 320 high, and never closer than 16 px to the canvas top in a short window', () => {
    expect(placePopover(wide).maxHeight).toBe(320);
    expect(placePopover({ ...wide, headingTop: 300 })).toEqual({ left: 244, foot: 296, maxHeight: 300 - 4 - 16 });
  });

  it('has no room left at all rather than a negative height when the heading row is at the canvas top', () => {
    expect(placePopover({ ...wide, headingTop: 10 }).maxHeight).toBe(0);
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

  it('is still in view when it stands against a pinned column, its edge a fraction past it', () => {
    expect(isFunnelInView({ left: 1171.4, right: 1191.4 }, { left: 300, right: 1191 })).toBe(true);
    expect(isFunnelInView({ left: 1185, right: 1205 }, { left: 300, right: 1191 })).toBe(false);
  });
});
