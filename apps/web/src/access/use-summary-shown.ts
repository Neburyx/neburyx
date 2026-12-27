import { useEffect } from 'react';
import type { ClientState } from '../state/client-state.js';
import type { Held } from './gate.js';
import { isOutOfDate } from './held-access.js';
import type { OutOfDate } from './held-made.js';
import { useDisplay, type Display } from './use-display.js';

/** What the summary panel may draw of the draft and of an outcome beside it; `drop` takes what may never be shown again out of the session. */
export function useSummaryShown<D, O>(state: ClientState, draft: Held<D> | undefined, outcome: Held<O> | undefined, drop: { draft(why: OutOfDate): void; outcome(why: OutOfDate): void }): { readonly draft: Display<D>; readonly outcome: Display<O> } {
  const shownDraft = useDisplay(state, draft, { storedAbove: true });
  const shownOutcome = useDisplay(state, outcome, { storedAbove: true });
  const draftGone = shownDraft.why !== undefined && shownDraft.why !== 'checking' && isOutOfDate(shownDraft.why) ? shownDraft.why : undefined;
  const outcomeGone = shownOutcome.why !== undefined && shownOutcome.why !== 'checking' && isOutOfDate(shownOutcome.why) ? shownOutcome.why : undefined;
  useEffect(() => {
    if (draftGone !== undefined) drop.draft(draftGone);
  }, [draftGone]);
  useEffect(() => {
    if (outcomeGone !== undefined) drop.outcome(outcomeGone);
  }, [outcomeGone]);
  return { draft: shownDraft, outcome: shownOutcome };
}
