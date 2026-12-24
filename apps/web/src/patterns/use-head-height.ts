import { useLayoutEffect, useRef, type RefObject } from 'react';

const write = (head: HTMLElement | null, box: HTMLElement | null): void => {
  const height = head?.getBoundingClientRect().height ?? 0;
  // rounded up: a heading may be a fraction of a pixel taller than a whole figure, and the scroll padding must not be short of it
  if (height > 0) box?.style.setProperty('--pinned-head-height', `${Math.ceil(height)}px`);
};

/**
 * Writes the height of the heading on the box that scrolls under it, for the styles that pin the heading and keep a focused control clear of it. The box's style is written here rather than rendered, so that the
 * height is there before any effect of the same commit moves the focus. Returns the ref for the heading.
 */
export function useHeadHeight(box: RefObject<HTMLElement | null>): RefObject<HTMLDivElement | null> {
  const head = useRef<HTMLDivElement>(null);
  // after every render, since the title and the line under it may have changed
  useLayoutEffect(() => write(head.current, box.current));
  // and when its size changes without a render of this panel, as on a resize of the panel
  useLayoutEffect(() => {
    const node = head.current;
    if (node === null || typeof ResizeObserver === 'undefined') return undefined;
    const sizes = new ResizeObserver(() => write(node, box.current));
    sizes.observe(node);
    return () => sizes.disconnect();
  }, [box]);
  return head;
}
