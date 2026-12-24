import { useId, useState, type ReactNode } from 'react';
import { OVERSIGHT_LOCKED_TEXT, OVERSIGHT_LOCKED_TITLE } from '../lifecycle/copy.js';
import { useClientStateWhenProvided } from '../state/context.js';
import type { InvestigationState } from '../state/investigation-state.js';
import { useStoreSelector, type ReadableStore } from '../state/store.js';

const NONE_SHOWN: ReadableStore<InvestigationState | undefined> = { getState: () => undefined, subscribe: () => () => undefined };

/** Whether the workspace shows another person's investigation, where nothing is saved, exported or sent to a model. */
export function useOversightShown(): boolean {
  const state = useClientStateWhenProvided();
  return useStoreSelector(state?.investigation ?? NONE_SHOWN, (held) => held?.record?.oversight === true);
}

/** A control that oversight does not offer: it can be reached, says why on hover and focus, and does nothing. */
export function OversightLocked({ className, label, children }: { readonly className: string; readonly label?: string; readonly children: ReactNode }) {
  const tipId = useId();
  const [dismissed, setDismissed] = useState(false);
  return (
    <span className="oversight-locked" data-dismissed={dismissed ? '' : undefined} onPointerLeave={() => setDismissed(false)}>
      <button type="button" className={className} aria-disabled="true" aria-label={label} aria-describedby={tipId} onBlur={() => setDismissed(false)} onKeyDown={(event) => (event.key === 'Escape' ? setDismissed(true) : undefined)}>
        {children}
      </button>
      <span id={tipId} role="tooltip" className="oversight-locked-tip">
        <strong>{OVERSIGHT_LOCKED_TITLE}</strong> <span>{OVERSIGHT_LOCKED_TEXT}</span>
      </span>
    </span>
  );
}
