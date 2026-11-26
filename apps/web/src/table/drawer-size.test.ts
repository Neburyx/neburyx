// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DRAWER_HEIGHT, DRAWER_LEAST, drawerHeight, zoomMustRise } from './drawer-size.js';
import { HEAD_HEIGHT, ROW_HEIGHT } from './row-window.js';

const HEADER = 48;
const STRIP_BOTTOM = 64 + 268;

describe('the height of the drawer', () => {
  it('is its own at a window 900 high, and what the tool strip and toggles leave in a shorter one', () => {
    expect(drawerHeight(900 - HEADER, STRIP_BOTTOM)).toBe(DRAWER_HEIGHT);
    expect(drawerHeight(760 - HEADER, STRIP_BOTTOM)).toBe(312);
    expect(drawerHeight(720 - HEADER, STRIP_BOTTOM)).toBe(272);
  });

  it('gives way to a tool strip a second scope line moved down', () => {
    expect(drawerHeight(720 - HEADER, STRIP_BOTTOM + 20)).toBe(252);
  });

  it('is never less than the tabs, the headings and three rows', () => {
    expect(DRAWER_LEAST).toBe(40 + HEAD_HEIGHT + 3 * ROW_HEIGHT);
    expect(drawerHeight(500, STRIP_BOTTOM)).toBe(DRAWER_LEAST);
  });

  it('is its own where nothing is measured', () => {
    expect(drawerHeight(undefined, STRIP_BOTTOM)).toBe(DRAWER_HEIGHT);
    expect(drawerHeight(700, undefined)).toBe(DRAWER_HEIGHT);
  });

  it('is the height the stylesheet gives the drawer before it is measured', () => {
    const tokens = readFileSync(join(import.meta.dirname, '../styles/tokens.css'), 'utf8');
    expect(tokens).toContain(`--table-height: ${DRAWER_HEIGHT}px;`);
  });
});

describe('the zoom control beside the toggles', () => {
  const toggles = { left: 392, right: 678 };

  it('rises when open panels leave the two no room on one line, and stays when they do', () => {
    expect(zoomMustRise(toggles, { left: 675, right: 872 })).toBe(true);
    expect(zoomMustRise(toggles, { left: 835, right: 1032 })).toBe(false);
  });

  it('stays when it stands wholly to the left of the toggles', () => {
    expect(zoomMustRise(toggles, { left: 10, right: 200 })).toBe(false);
  });
});
