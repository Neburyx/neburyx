import { useLayoutEffect, useState, type RefObject } from 'react';

/** Below this width the drawer's search and count stand on their own row under the tab strip. */
const NARROW_WIDTH = 1100;
/** At this width and below, as beside the compare dock, the search is drawn narrower. */
const NARROWEST_WIDTH = 640;

export type DrawerWidth = 'wide' | 'narrow' | 'narrowest';

/** How wide the open drawer is, for where its search and count stand. */
export function useDrawerWidth(drawer: RefObject<HTMLElement | null>): DrawerWidth {
  const [width, setWidth] = useState<DrawerWidth>('wide');
  useLayoutEffect(() => {
    const box = drawer.current;
    if (box === null) return undefined;
    const measure = (): void => {
      const measured = box.getBoundingClientRect().width;
      setWidth(measured === 0 || measured >= NARROW_WIDTH ? 'wide' : measured > NARROWEST_WIDTH ? 'narrow' : 'narrowest');
    };
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    sizes?.observe(box);
    measure();
    return () => sizes?.disconnect();
  }, [drawer]);
  return width;
}
