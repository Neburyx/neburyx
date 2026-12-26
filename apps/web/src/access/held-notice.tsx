import { useEffect, useRef, type RefObject } from 'react';
import { SOURCE_UNAVAILABLE_ENTRIES } from '@neburyx/contracts';
import type { Standing } from './held-access.js';
import { ACCESS_CHANGED_LINE, CLEARED_LINE, HELD_RETRY, HELD_TRY_AGAIN, UNCHECKED_LINE } from './copy.js';

/** `unresolved`: something it names is no longer there for this person. */
export type HeldWhy = Exclude<Standing, 'current'> | 'unresolved';

// another source under the same name is not a change of this person's access, so it is said as not checked
export const heldLine = (why: HeldWhy): string => (why === 'changed' ? ACCESS_CHANGED_LINE : UNCHECKED_LINE);

/** Takes the focus when what was dropped held it: the page body has it then. */
export function useTakesLostFocus<E extends HTMLElement>(when = true): RefObject<E | null> {
  const element = useRef<E>(null);
  useEffect(() => {
    if (when && (document.activeElement === null || document.activeElement === document.body)) element.current?.focus();
  }, [when]);
  return element;
}

/** Stands where a result stood; `focus` is the attribute by which a panel moves the focus to it. */
export function HeldNotice({ why, onRetry, focus, announced = false }: { readonly why: HeldWhy; readonly onRetry?: (() => void) | undefined; readonly focus?: Readonly<Record<`data-${string}`, string>> | undefined; /** Said where the panel has no live region of its own for it. */ readonly announced?: boolean }) {
  const box = useTakesLostFocus<HTMLDivElement>();
  return (
    <div ref={box} className="held-notice" tabIndex={-1} {...focus}>
      <p role={announced ? 'status' : undefined}>{heldLine(why)}</p>
      {onRetry === undefined ? null : (
        <button type="button" className="ask-continue" onClick={onRetry}>
          {HELD_TRY_AGAIN}
        </button>
      )}
    </div>
  );
}

/** The line of a prepared file, lookup result or pattern result that was dropped. */
export const clearedLine = (why: 'changed' | 'repointed' | 'unresolved'): string => (why === 'changed' ? CLEARED_LINE : UNCHECKED_LINE);

export function ClearedLine({ text, announced = true }: { readonly text: string; readonly announced?: boolean }) {
  const line = useTakesLostFocus<HTMLParagraphElement>();
  return (
    <p ref={line} className="held-cleared" role={announced ? 'status' : undefined} tabIndex={-1}>
      {text}
    </p>
  );
}

/** Stands where something is kept and cannot be offered now. */
export function HeldUnavailable({ onRetry }: { readonly onRetry: () => void }) {
  return (
    <div className="held-notice">
      <p>{SOURCE_UNAVAILABLE_ENTRIES.unreachable.message}</p>
      <button type="button" className="ask-continue" onClick={onRetry}>
        {HELD_RETRY}
      </button>
    </div>
  );
}
