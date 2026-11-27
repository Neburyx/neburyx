export interface TipPlace {
  readonly host: HTMLElement;
  readonly left: number;
  readonly top: number;
}

/** Where a tip stands under part of the table: from the left of `from`, `gap` below `under`, in the canvas column, since the drawer cuts off what reaches past it. */
export function tipPlaceUnder(from: HTMLElement, under: Element, gap: number): TipPlace | undefined {
  const host = from.closest<HTMLElement>('.canvas-column');
  if (host === null) return undefined;
  const frame = host.getBoundingClientRect();
  return { host, left: from.getBoundingClientRect().left - frame.left, top: under.getBoundingClientRect().bottom - frame.top + gap };
}

/** Calls `follow` when anything scrolls, which moves what a tip stands under; returns what ends it. */
export function followScroll(follow: () => void): () => void {
  document.addEventListener('scroll', follow, true);
  return () => document.removeEventListener('scroll', follow, true);
}
