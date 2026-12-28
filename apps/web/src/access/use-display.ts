import { useEffect, useState } from 'react';
import { useApiClientWhenProvided } from '../api/client-context.js';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import { contentOf, drawn, droppedOf, dropContent, isFresh, judge, madeOf, namedOf, standingOf, type Held, type Judged, type Withheld } from './gate.js';
import { heldAccessOf, isOutOfDate, UNREAD } from './held-access.js';
import { useOnScreen } from './on-screen.js';

/** What one place may draw of something held, now. */
export interface Display<C> {
  /** Nothing while it is checked, covered or dropped. */
  readonly content: C | undefined;
  readonly why: 'checking' | Withheld | undefined;
  /** It was read again by reference before this drawing: no figure of it is drawn. */
  readonly checked: boolean;
  /** `unchecked` because what it names could not be read, not because of the record. */
  readonly failed: boolean;
  retry(): void;
}

const ARRIVED: Judged = { withheld: undefined, checked: false };

/** For the adapters of this folder only. The verdict is this place's own: one that returns reads the record anew, whatever another has judged. */
export function useDisplay<C>(state: ClientState | undefined, held: Held<C> | undefined, { client: given, visible = true, storedAbove = false }: { readonly client?: ApiClient | undefined; readonly visible?: boolean; readonly storedAbove?: boolean } = {}): Display<C> {
  // what is kept above and already there as this is mounted is being shown again, or came while nothing showed it
  useState(() => {
    if (storedAbove && held !== undefined) drawn(held);
  });
  const provided = useApiClientWhenProvided();
  const client = given ?? provided;
  const access = state === undefined ? undefined : heldAccessOf(state);
  const onScreen = useOnScreen() && visible;
  const standing = useStoreSelector(access?.record ?? UNREAD, () => (state === undefined || held === undefined ? undefined : standingOf(state, madeOf(held))));
  // the judgment of this place outlives a short check of its source, which would otherwise make it again, and again where the source refuses
  const lasting = useStoreSelector(access?.record ?? UNREAD, () => (state === undefined || held === undefined ? undefined : standingOf(state, madeOf(held), { settled: true })));
  const pausing = useStoreSelector(access?.record ?? UNREAD, () => held !== undefined && access?.pausing(madeOf(held).sourceId) === true);
  // before the record has answered at all, nothing is known to be wrong
  const unanswered = useStoreSelector(access?.record ?? UNREAD, ({ me, failed }) => me === undefined && !failed);
  const watched = useStoreSelector(access?.record ?? UNREAD, () => access?.watched() ?? false);
  const [pass, setPass] = useState<{ readonly held: object; readonly judged: Judged } | undefined>(undefined);
  const [, setDrops] = useState(0);
  if (pass !== undefined && (pass.held !== held || !onScreen || lasting !== undefined)) setPass(undefined);

  const dropped = held === undefined ? undefined : droppedOf(held);
  const arrived = held !== undefined && onScreen && standing === undefined && isFresh(held);
  const judged = pass !== undefined && pass.held === held ? pass.judged : arrived ? ARRIVED : undefined;
  const why: Display<C>['why'] =
    held === undefined
      ? undefined
      : dropped !== undefined
        ? dropped
        : !watched
          ? undefined
          : standing !== undefined
            ? pausing || (standing === 'unchecked' && unanswered)
              ? 'checking'
              : standing
            : !onScreen || judged === undefined
              ? 'checking'
              : judged.withheld;

  const drop = (held: Held<C>, why: Exclude<Withheld, 'unchecked'>): void => {
    dropContent(held, why);
    setDrops((count) => count + 1);
  };

  useEffect(() => {
    if (held !== undefined && dropped === undefined && standing !== undefined && isOutOfDate(standing)) drop(held, standing);
  }, [held, standing]);

  useEffect(() => {
    if (held === undefined || state === undefined || !watched || dropped !== undefined) return undefined;
    // what arrives where nothing shows it is judged when it is shown
    const first = isFresh(held);
    if (first) drawn(held);
    if (!onScreen || lasting !== undefined) return undefined;
    if (first) {
      setPass({ held, judged: ARRIVED });
      return undefined;
    }
    if (pass?.held === held) return undefined;
    let live = true;
    void judge(state, client, madeOf(held), namedOf(held)).then((result) => {
      if (!live) return;
      if (result.withheld !== undefined && isOutOfDate(result.withheld)) drop(held, result.withheld);
      else setPass({ held, judged: result });
    });
    return () => {
      live = false;
    };
  }, [held, onScreen, lasting, watched, pass === undefined]);

  return {
    content: held !== undefined && why === undefined ? contentOf(held) : undefined,
    why,
    checked: judged?.checked === true,
    failed: why === 'unchecked' && standing === undefined,
    retry: () => {
      if (held === undefined) return;
      // a reply that named no access can never be compared: it goes, and what made it may be asked for again
      if (madeOf(held).under === undefined && watched) drop(held, 'unresolved');
      else {
        setPass(undefined);
        access?.reread();
      }
    },
  };
}
