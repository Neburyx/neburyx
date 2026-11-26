import { useLayoutEffect, useState, type RefObject } from 'react';
import { DRAWER_HEIGHT, drawerHeight, zoomMustRise } from './drawer-size.js';

const RAISED_ZOOM = 'data-zoom-raised';
const WATCHED = '.region-tool-strip, .region-toggles, .region-zoom-controls';

/** Fits the open drawer into its column: measures the column and the tool strip for the drawer's height, and raises the zoom control where open panels leave it no room beside the toggles. Measured again whenever those change size or place. */
export function useDrawerFit(drawer: RefObject<HTMLElement | null>): number {
  const [height, setHeight] = useState(DRAWER_HEIGHT);
  useLayoutEffect(() => {
    const column = drawer.current?.parentElement;
    const region = column?.querySelector<HTMLElement>(':scope > .canvas-region');
    if (!column || !region) return undefined;
    const measure = (): void => {
      const columnBox = column.getBoundingClientRect();
      const strip = region.querySelector('.region-tool-strip')?.getBoundingClientRect();
      setHeight(drawerHeight(columnBox.height || undefined, strip && strip.height > 0 ? strip.bottom - columnBox.top : undefined));
      const toggles = region.querySelector('.region-toggles')?.getBoundingClientRect();
      const zoom = region.querySelector('.region-zoom-controls')?.getBoundingClientRect();
      region.toggleAttribute(RAISED_ZOOM, toggles !== undefined && zoom !== undefined && toggles.width > 0 && zoomMustRise(toggles, zoom));
    };
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    const watch = (): void => {
      sizes?.disconnect();
      sizes?.observe(column);
      for (const element of region.querySelectorAll(WATCHED)) sizes?.observe(element);
    };
    // the panels and the scope lines write what they reach as styles and attributes of the region, which moves the regions without resizing them
    const changes = new MutationObserver((records) => {
      if (records.some((record) => record.type === 'childList')) watch();
      measure();
    });
    changes.observe(region, { childList: true, attributes: true, attributeFilter: ['style', 'data-panels-left', 'data-panels-right'] });
    watch();
    measure();
    return () => {
      changes.disconnect();
      sizes?.disconnect();
      region.removeAttribute(RAISED_ZOOM);
    };
  }, [drawer]);
  return height;
}

/** Whether the table is wider than its scroller, so its first column and its last are pinned. */
export function useSideways(scroller: RefObject<HTMLElement | null>, tab: string): boolean {
  const [sideways, setSideways] = useState(false);
  useLayoutEffect(() => {
    const box = scroller.current;
    if (box === null) return undefined;
    const measure = (): void => setSideways(box.scrollWidth > box.clientWidth);
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    sizes?.observe(box);
    if (box.firstElementChild !== null) sizes?.observe(box.firstElementChild);
    measure();
    return () => sizes?.disconnect();
  }, [scroller, tab]);
  return sideways;
}
