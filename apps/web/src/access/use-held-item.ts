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
}

export interface HeldItem {
  /** Why it was dropped, until another is asked for. */
  readonly cleared: 'changed' | 'repointed' | 'unresolved' | undefined;
  /** It may not be drawn now. */
  readonly hidden: boolean;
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
  const standing = useHeld(state, made);
  const [cleared, setCleared] = useState<HeldItem['cleared']>(undefined);
  const onScreen = useOnScreen();
  const stays = useStaysOnScreen(state, made, standing, !onScreen || shown.other === true ? [] : [shown.result, shown.heavy].filter((item) => item !== undefined));
  const judged = {
    made,
    standing,
    stays,
    hidden: !onScreen || shown.other === true,
    mask: shown.mask,
    refs: () => shown.refs(),
    drop: () => {
      setCleared('unresolved');
      drop();
    },
  };
  const { recheck, again } = useRecheck(state, { ...judged, result: shown.result });
  const stop = useRecheck(state, { ...judged, result: shown.heavy, uncheckable: true });
  useEffect(() => {
    if (made !== undefined) setCleared(undefined);
  }, [made]);
  useEffect(() => {
    if (!isOutOfDate(standing)) return;
    setCleared(standing);
    drop();
  }, [standing]);
  return {
    cleared,
    hidden: (standing !== 'current' && !stays) || recheck === 'checking' || recheck === 'failed' || stop.recheck === 'checking',
    unchecked: standing === 'unchecked' && !stays,
    failed: recheck === 'failed',
    retry: recheck === 'failed' ? again : () => state !== undefined && heldAccessOf(state).reread(),
    checked: recheck === 'passed',
  };
}
