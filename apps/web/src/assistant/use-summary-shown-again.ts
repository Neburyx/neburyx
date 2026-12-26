import { useEffect, useState } from 'react';
import type { AttachedSummary } from './assistant-session.js';

/** The attached summaries that have been drawn, by their sentences, which a change of status keeps. */
const DRAWN = new WeakSet<object>();

/**
 * An attached summary holds no reference, so where a type is restricted nothing can check it: it is drawn as it arrived, and dropped when it would be shown again, after the panel was closed or after a time in which it could not be drawn.
 */
export function useSummaryShownAgain(summary: AttachedSummary | undefined, { restricted, hidden, unchecked, drop }: { readonly restricted: boolean; readonly hidden: boolean; readonly unchecked: boolean; drop(): void }): boolean {
  const held = summary?.sentences;
  const [again] = useState(() => new WeakSet<object>(held !== undefined && DRAWN.has(held) ? [held] : []));
  if (held !== undefined && unchecked && DRAWN.has(held)) again.add(held);
  const dropped = held !== undefined && restricted && !hidden && again.has(held);
  useEffect(() => {
    if (dropped) drop();
    else if (held !== undefined && !hidden) DRAWN.add(held);
  });
  return dropped;
}
