import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { keepZoomClear, zoomMustRise, zoomRightBeside } from './zoom-keep-clear.js';

const HOME = { left: 1171, right: 1368, top: 836, bottom: 872 };
const panel = (left: number, top: number, bottom: number, right = 1368) => ({ left, right, top, bottom });

describe('the zoom controls beside the toggles', () => {
  const toggles = { left: 392, right: 678 };

  it('rise when open panels leave the two no room on one line, and stay when they do', () => {
    expect(zoomMustRise(toggles, { left: 675, right: 872 })).toBe(true);
    expect(zoomMustRise(toggles, { left: 835, right: 1032 })).toBe(false);
  });

  it('stay when they stand wholly to the left of the toggles', () => {
    expect(zoomMustRise(toggles, { left: 10, right: 200 })).toBe(false);
  });
});

describe('where the zoom controls stand beside the right-hand panels', () => {
  it('stay in their corner with no panel, and with a panel that ends above them', () => {
    expect(zoomRightBeside(HOME, [])).toBe(HOME.right);
    expect(zoomRightBeside(HOME, [panel(1048, 112, 836)])).toBe(HOME.right);
  });

  it('stand 16 px left of a panel that reaches down over them', () => {
    expect(zoomRightBeside(HOME, [panel(988, 112, 884)])).toBe(972);
  });

  it('move on past a panel beside it that covers that place too, and stop beside one that ends above it', () => {
    expect(zoomRightBeside(HOME, [panel(988, 112, 884), panel(592, 112, 884, 972)])).toBe(576);
    expect(zoomRightBeside(HOME, [panel(988, 112, 884), panel(592, 112, 600, 972)])).toBe(972);
  });

  it('are not placed by the reach of the panels in any stylesheet, only by measuring them', () => {
    for (const sheet of ['workspace.css', 'table.css']) {
      expect(readFileSync(join(import.meta.dirname, '../styles', sheet), 'utf8')).not.toMatch(/\[data-panels-right\][^{]*\.region-zoom-controls/);
    }
  });
});

describe('keeping the zoom controls clear', () => {
  afterEach(() => document.body.replaceChildren());

  const boxed = (element: HTMLElement, box: { left: number; right: number; top: number; bottom: number }): void => {
    element.getBoundingClientRect = () => DOMRect.fromRect({ x: box.left, y: box.top, width: box.right - box.left, height: box.bottom - box.top });
  };

  /** A region 1384 wide whose zoom controls stand at `home` while they have no place of their own, and 16 px left of where they were put otherwise. */
  function regionWith(): { region: HTMLElement; zoom: HTMLElement; layer: HTMLElement } {
    const region = document.createElement('main');
    boxed(region, { left: 0, right: 1384, top: 0, bottom: 888 });
    const zoom = document.createElement('div');
    zoom.className = 'region region-zoom-controls';
    zoom.getBoundingClientRect = () => {
      const right = zoom.style.right === '' ? HOME.right : 1384 - Number.parseFloat(zoom.style.right);
      const [top, bottom] = region.hasAttribute('data-zoom-raised') ? [792, 828] : [HOME.top, HOME.bottom];
      return DOMRect.fromRect({ x: right - 197, y: top, width: 197, height: bottom - top });
    };
    const layer = document.createElement('div');
    layer.className = 'panel-layer';
    region.append(zoom, layer);
    document.body.append(region);
    return { region, zoom, layer };
  }

  function rightPanel(box: { left: number; right: number; top: number; bottom: number }): HTMLElement {
    const element = document.createElement('aside');
    element.className = 'floating-panel';
    element.style.right = '16px';
    boxed(element, box);
    return element;
  }

  const toggles = (left: number, right: number): HTMLElement => {
    const element = document.createElement('div');
    element.className = 'region region-toggles';
    boxed(element, { left, right, top: 836, bottom: 872 });
    return element;
  };

  it('leave the corner for a right-hand panel that reaches down over it, and come back when it closes', async () => {
    const { zoom, layer } = regionWith();
    const stop = keepZoomClear(zoom);
    expect(zoom.style.right).toBe('');
    const tall = rightPanel(panel(988, 112, 884));
    layer.append(tall);
    await Promise.resolve();
    expect(zoom.style.right).toBe('412px');
    tall.remove();
    await Promise.resolve();
    expect(zoom.style.right).toBe('');
    stop();
  });

  it('stay in the corner beside a right-hand panel that ends above them, move when it grows down over them, and go back when it shrinks', async () => {
    const { zoom, layer } = regionWith();
    const short = rightPanel(panel(1048, 112, 600));
    layer.append(short);
    const stop = keepZoomClear(zoom);
    expect(zoom.style.right).toBe('');
    boxed(short, panel(1048, 112, 884));
    short.style.top = '113px';
    await Promise.resolve();
    expect(zoom.style.right).toBe('352px');
    boxed(short, panel(1048, 112, 600));
    short.style.top = '112px';
    await Promise.resolve();
    expect(zoom.style.right).toBe('');
    stop();
  });

  it('do not move for a left-hand panel, even one wide enough to reach them', () => {
    const { zoom, layer } = regionWith();
    const left = rightPanel(panel(16, 112, 884, 1300));
    left.style.removeProperty('right');
    left.style.left = '16px';
    layer.append(left);
    const stop = keepZoomClear(zoom);
    expect(zoom.style.right).toBe('');
    stop();
  });

  it('rise above the toggles when the panels leave the two no room on one line, and take both marks away when it stops', () => {
    const { region, zoom, layer } = regionWith();
    region.prepend(toggles(392, 700));
    layer.append(rightPanel(panel(888, 112, 884)));
    const stop = keepZoomClear(zoom);
    expect(region.hasAttribute('data-zoom-raised')).toBe(true);
    expect(zoom.style.right).toBe('512px');
    stop();
    expect(region.hasAttribute('data-zoom-raised')).toBe(false);
    expect(zoom.style.right).toBe('');
  });

  it('stay on the line where there is room beside the toggles', () => {
    const { region, zoom, layer } = regionWith();
    region.prepend(toggles(16, 302));
    layer.append(rightPanel(panel(988, 112, 884)));
    const stop = keepZoomClear(zoom);
    expect(region.hasAttribute('data-zoom-raised')).toBe(false);
    stop();
  });

  it('measure again when the toggles come after it started', async () => {
    const { region, zoom, layer } = regionWith();
    layer.append(rightPanel(panel(888, 112, 884)));
    const stop = keepZoomClear(zoom);
    expect(region.hasAttribute('data-zoom-raised')).toBe(false);
    region.prepend(toggles(392, 700));
    await Promise.resolve();
    expect(region.hasAttribute('data-zoom-raised')).toBe(true);
    stop();
  });
});
