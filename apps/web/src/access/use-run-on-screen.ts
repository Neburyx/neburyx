import { useEffect, useRef, useState } from 'react';
import { useApiClientWhenProvided } from '../api/client-context.js';
import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import { contentOf, standingOf, useAtOnce, type Held } from './gate.js';
import { heldAccessOf, isOutOfDate, UNREAD } from './held-record.js';
import type { Made, OutOfDate } from './held-made.js';
import { useDisplay } from './use-display.js';
import { useStillShown } from './use-still-shown.js';

export interface HeldRun<R, H> {
  /** The access the run on its way was asked for under. */
  readonly made: Made | undefined;
  readonly result: Held<R> | undefined;
  readonly heavy: Held<H> | undefined;
  /** The result is not the one this view shows. */
  readonly other?: boolean;
  /** Takes what was dropped out of the store. */
  drop(why: OutOfDate): void;
}

export interface RunOnScreen<R, H> {
  readonly result: R | undefined;
  readonly heavy: H | undefined;
  /** The result passed a check by reference: it is drawn without its figures. */
  readonly checked: boolean;
  /** Why it was dropped, until another is asked for. */
  readonly cleared: OutOfDate | undefined;
  /** The record does not give what it was made under. */
  readonly unchecked: boolean;
  /** It is here and access is being checked before it is drawn. */
  readonly checking: boolean;
  /** What it names could not be read. */
  readonly failed: boolean;
  retry(): void;
  /** Does something with the result once it is judged again; a refusal is drawn where the result was. */
  use(effect: (result: R) => void): void;
}

/** What a panel draws of a run: its result and the stop of a heavy one. */
export function useRunOnScreen<R, H>(state: ClientState | undefined, { made, result, heavy, other = false, drop }: HeldRun<R, H>): RunOnScreen<R, H> {
  const client = useApiClientWhenProvided();
  const shown = useDisplay(state, result, { visible: !other, storedAbove: true });
  const stop = useDisplay(state, heavy, { storedAbove: true });
  const asked = useStoreSelector(state === undefined ? UNREAD : heldAccessOf(state).record, () => (state === undefined || made === undefined ? undefined : standingOf(state, made)));
  const [cleared, setCleared] = useState<OutOfDate | undefined>(undefined);
  // a press waits for the record, and acts only on the result that is still the one of this view
  const onScreen = useRef<Held<R> | undefined>(undefined);
  /** Counts the changes of what is on screen: a result that left and came back is not the one pressed. */
  const changes = useRef(0);
  const drawn = other ? undefined : result;
  if (onScreen.current !== drawn) changes.current += 1;
  onScreen.current = drawn;
  const stillShown = useStillShown();
  useEffect(() => {
    if (made !== undefined) setCleared(undefined);
  }, [made]);
  const gone = [shown.why, stop.why, asked].find((why): why is OutOfDate => why !== undefined && isOutOfDate(why));
  useEffect(() => {
    if (gone === undefined) return;
    setCleared(gone);
    drop(gone);
  }, [gone]);
  // the stop waits while the result beside it is judged
  const judging = !other && result !== undefined && (shown.why === 'checking' || shown.failed);
  const failed = (!other && shown.failed) || stop.failed;
  return {
    result: other ? undefined : shown.content,
    heavy: judging ? undefined : stop.content,
    checked: shown.checked,
    cleared,
    unchecked: !failed && ((!other && shown.why === 'unchecked') || stop.why === 'unchecked'),
    failed,
    checking: (!other && result !== undefined && shown.why === 'checking') || (heavy !== undefined && stop.why === 'checking'),
    retry: () => {
      shown.retry();
      stop.retry();
    },
    use: (effect) => {
      if (result === undefined) return;
      if (state !== undefined) {
        const at = changes.current;
        useAtOnce(state, client, result, (content) => (stillShown() && changes.current === at && onScreen.current === result ? effect(content) : undefined), shown.retry);
        return;
      }
      const content = contentOf(result);
      if (content !== undefined) effect(content);
    },
  };
}
