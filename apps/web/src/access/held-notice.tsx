import type { Standing } from './held-access.js';
import { ACCESS_CHANGED_LINE, HELD_TRY_AGAIN, UNCHECKED_LINE } from './copy.js';

export type HeldWhy = Exclude<Standing, 'current'>;

// another source under the same name is not a change of this person's access, so it is said as not checked
export const heldLine = (why: HeldWhy): string => (why === 'changed' ? ACCESS_CHANGED_LINE : UNCHECKED_LINE);

/** Stands where a result stood; `focus` is the attribute by which a panel moves the focus to it. */
export function HeldNotice({ why, onRetry, focus }: { readonly why: HeldWhy; readonly onRetry?: (() => void) | undefined; readonly focus?: Readonly<Record<`data-${string}`, string>> | undefined }) {
  return (
    <div className="held-notice" tabIndex={-1} {...focus}>
      <p>{heldLine(why)}</p>
      {onRetry === undefined ? null : (
        <button type="button" className="ask-continue" onClick={onRetry}>
          {HELD_TRY_AGAIN}
        </button>
      )}
    </div>
  );
}
