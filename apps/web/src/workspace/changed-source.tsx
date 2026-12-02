import { useLayoutEffect, useRef, type RefObject } from 'react';
import type { SourceProfile } from '@neburyx/contracts';
import type { ClientState } from '../state/client-state.js';
import { isSourceChanged } from '../state/investigation-state.js';
import { useStoreSelector } from '../state/store.js';

export const SOURCE_CHANGED_NO_READS = 'This source changed. No source reads run.';

export function useSourceChanged(state: ClientState): boolean {
  return useStoreSelector(state.investigation, (held) => isSourceChanged(held.record?.sourceState));
}

/** The profile as it was when the source changed: a removed source takes its profile with it, while what the panels show was built from it and nothing can change until the source is back. */
export function useProfileAtChange(live: SourceProfile | undefined, changed: boolean): SourceProfile | undefined {
  const held = useRef(live);
  if (!changed) held.current = live;
  return changed ? held.current : live;
}

/** When the source changes while a control of `holder` has the focus, and that control is turned off (natively, or marked off and naming `line`), the focus goes to what `fallback` finds; a control off for its own reason keeps it. */
export function useFocusKeptWhenSourceChanges(holder: RefObject<HTMLElement | null>, line: string | undefined, fallback: () => HTMLElement | null | undefined): void {
  const changed = line !== undefined;
  // read while the control is still enabled
  const held = holder.current?.contains(document.activeElement) === true;
  useLayoutEffect(() => {
    if (!changed || !held) return;
    const active = document.activeElement;
    const markedOff = (element: HTMLElement): boolean => element.getAttribute('aria-disabled') === 'true' && element.getAttribute('aria-describedby')?.split(' ').includes(line ?? '') === true;
    const lost = active === document.body || active === null || (active instanceof HTMLElement && (active.matches(':disabled') || markedOff(active) || !holder.current?.contains(active)));
    if (lost) fallback()?.focus();
  }, [changed]);
}
