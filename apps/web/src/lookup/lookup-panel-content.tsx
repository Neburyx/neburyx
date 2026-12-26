import { useEffect } from 'react';
import { namedRefs } from '../access/check-refs.js';
import { heldAccessOf, isOutOfDate, useHeld, useStaysOnScreen } from '../access/held-access.js';
import { HeldNotice } from '../access/held-notice.js';
import { useRecheck } from '../access/use-recheck.js';
import { useClientStateWhenProvided } from '../state/context.js';
import { useStoreSelector } from '../state/store.js';
import type { PanelState } from './lookup-flow.js';
import { LookupPanel } from './lookup-panel.js';
import type { LookupStore } from './lookup-store.js';

/** What stays of a dropped result: where the focus goes back to, and why. Nothing that was read is kept. */
const cleared = ({ destination, confirmedAt, returnTo }: PanelState, why: 'changed' | 'repointed' | 'unresolved'): PanelState => ({ destination, confirmedAt, parameterNames: [], ...(returnTo === undefined ? {} : { returnTo }), outcome: { kind: 'cleared', why } });

export function LookupPanelContent({ store }: { readonly store: LookupStore }) {
  const state = useClientStateWhenProvided();
  const held = useStoreSelector(store.panel, (value) => value);
  const standing = useHeld(state, held?.made);
  useEffect(() => {
    if (held !== undefined && isOutOfDate(standing)) store.showPanel(cleared(held, standing));
  }, [held, standing]);
  const result = held?.outcome.kind === 'answer' ? held.outcome.answer : undefined;
  const stays = useStaysOnScreen(state, held?.made, standing);
  const resultStays = stays.kept(result);
  const { recheck, again } = useRecheck(state, {
    result,
    made: held?.made,
    standing,
    stays: resultStays,
    mask: held?.named?.mask ?? false,
    refs: () => held?.named?.refs ?? namedRefs(undefined),
    drop: () => held !== undefined && store.showPanel(cleared(held, 'unresolved')),
  });
  if (held === undefined) return null;
  // nothing of the result is drawn while what it names is being read, nor when that could not be done
  const instead = recheck === 'checking' ? null : recheck === 'failed' ? <HeldNotice why="unchecked" onRetry={again} /> : undefined;
  stays.drew([instead === undefined && !isOutOfDate(standing) && (standing === 'current' || resultStays) ? result : undefined]);
  // the dropped one is drawn at once, not after the effect: the result is not on screen for a frame
  const shown = isOutOfDate(standing) ? cleared(held, standing) : held;
  return <LookupPanel state={shown} onClose={store.closePanel} onRetry={standing === 'unchecked' && !resultStays && state !== undefined ? heldAccessOf(state).reread : undefined} {...(instead === undefined || isOutOfDate(standing) ? {} : { instead })} checked={recheck === 'passed'} />;
}
