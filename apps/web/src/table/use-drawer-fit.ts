import { useLayoutEffect, useState, type RefObject } from 'react';
import { DRAWER_HEIGHT, drawerHeight } from './drawer-size.js';

const WATCHED = '.region-tool-strip';

/** Fits the open drawer into its column: measures the column and the tool strip for the drawer's height. Measured again whenever those change size or place. */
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
    };
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    const watch = (): void => {
      sizes?.disconnect();
      sizes?.observe(column);
      for (const element of region.querySelectorAll(WATCHED)) sizes?.observe(element);
    };
    // the scope lines write what they reach as styles of the region, which moves the regions without resizing them
    const changes = new MutationObserver((records) => {
      if (records.some((record) => record.type === 'childList')) watch();
      measure();
    });
    changes.observe(region, { childList: true, attributes: true, attributeFilter: ['style'] });
    watch();
    measure();
    return () => {
      changes.disconnect();
      sizes?.disconnect();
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
