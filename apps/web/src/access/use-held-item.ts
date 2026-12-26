import { useEffect, useState } from 'react';
import type { ElementRefs } from '@neburyx/contracts';
import type { ClientState } from '../state/client-state.js';
import { heldAccessOf, isOutOfDate, useHeld, useStaysOnScreen } from './held-access.js';
import type { Made } from './held-made.js';
import { useOnScreen } from './on-screen.js';
import { useRecheck } from './use-recheck.js';

/** The result a panel draws, for the check made before it is drawn again where a type is restricted. */
export interface ShownResult {
  readonly result: object | undefined;
  readonly mask: boolean;
  refs(): ElementRefs;
  /** A stop for a heavy run, which holds figures and nothing that can be read by reference. */
  readonly heavy?: object | undefined;
  /** It is not the one this view shows. */
  readonly other?: boolean;
  /** Set where the result is kept above the view: one already there as the view is mounted is read again where a type is restricted. */
  readonly storedAbove?: boolean;
  /** What the result was made under, where that is not what a newer run, or its stop, was. */
  readonly resultMade?: Made | undefined;
}

export interface HeldItem {
  /** Why it was dropped, until another is asked for. */
  readonly cleared: 'changed' | 'repointed' | 'unresolved' | undefined;
  /** The result may not be drawn now. */
  readonly hidden: boolean;
  /** The stop for a heavy run may not be drawn now. */
  readonly heavyHidden: boolean;
  /** The record cannot be read, or gives the source no tag. */
  readonly unchecked: boolean;
  /** What it names could not be read; `retry` asks again. */
  readonly failed: boolean;
  retry(): void;
  /** It passed the check: drawn without its figures. */
  readonly checked: boolean;
}

/** For a result a panel holds: once the access it was made under differs, or something it names is not there, it is dropped. */
export function useHeldItem(state: ClientState | undefined, made: Made | undefined, drop: () => void, shown: ShownResult): HeldItem {
  const resultMade = shown.result === undefined ? made : (shown.resultMade ?? made);
  const standing = useHeld(state, resultMade);
  const stopStanding = useHeld(state, made);
  const [cleared, setCleared] = useState<HeldItem['cleared']>(undefined);
  const visible = useOnScreen();
  // the result this view shows; the stop belongs to the view whatever result is held beside it
  const resultHere = visible && shown.other !== true;
  const stays = useStaysOnScreen(state, resultMade, standing);
  const resultStays = stays.kept(shown.result);
  const stopKept = useStaysOnScreen(state, made, stopStanding);
  const stopStays = stopKept.kept(shown.heavy);
  const judged = {
    made,
    standing,
    mask: shown.mask,
    refs: () => shown.refs(),
    drop: () => {
      setCleared('unresolved');
      drop();
    },
  };
  const { recheck, again } = useRecheck(state, { ...judged, made: resultMade, result: shown.result, stays: resultStays, hidden: !resultHere, ...(shown.storedAbove === true ? { storedAbove: true } : {}) });
  const stop = useRecheck(state, { ...judged, standing: stopStanding, result: shown.heavy, stays: stopStays, hidden: !visible, uncheckable: true });
  const judging = recheck === 'checking' || recheck === 'failed';
  const hidden = (standing !== 'current' && !resultStays) || judging;
  const heavyHidden = (stopStanding !== 'current' && !stopStays) || stop.recheck === 'checking' || (resultHere && judging);
  stays.drew([resultHere && !hidden ? shown.result : undefined]);
  stopKept.drew([visible && !heavyHidden ? shown.heavy : undefined]);
  const waits = (resultHere && shown.result !== undefined && !resultStays) || (visible && shown.heavy !== undefined && !stopStays);
  useEffect(() => {
    if (made !== undefined) setCleared(undefined);
  }, [made]);
  const outOfDate = isOutOfDate(standing) ? standing : isOutOfDate(stopStanding) ? stopStanding : undefined;
  useEffect(() => {
    if (outOfDate === undefined) return;
    setCleared(outOfDate);
    drop();
  }, [outOfDate]);
  return {
    cleared,
    hidden,
    heavyHidden,
    unchecked: (standing === 'unchecked' || stopStanding === 'unchecked') && (waits || !(resultStays || stopStays)),
    failed: recheck === 'failed',
    retry: recheck === 'failed' ? again : () => state !== undefined && heldAccessOf(state).reread(),
    checked: recheck === 'passed',
  };
}
