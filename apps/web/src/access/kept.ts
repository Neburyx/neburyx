import { useEffect, useLayoutEffect, useReducer, useRef } from 'react';
import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import { contentOf, hold, madeBy, madeOf, type Held } from './gate.js';
import { heldAccessOf, isOutOfDate, useRestricted, useStanding } from './held-access.js';
import { markUntagged } from './held-record.js';

/** How often a reply that does not stand is read again before the person is asked to. */
const READS_AGAIN = 2;

/** The replies that could not be drawn at some time since they arrived, and those shown again where a type is restricted. */
const COVERED = new WeakSet<object>();

/** How many places show each reply now, and the replies a place has drawn. */
const SHOWING = new WeakMap<object, number>();
const DRAWN = new WeakSet<object>();

/** A reply of what the server keeps, held under the access it names. One that names none is never given the access of a later reading. */
export const keepReply = <T extends object>(sourceId: string | null, reply: T): Held<T> => hold(markUntagged(madeBy(sourceId, reply)), reply);

export interface Kept<T> {
  /** Nothing while it is checked, covered or behind. */
  readonly content: T | undefined;
  /** `checking` while the record or the reply is read again, `unchecked` where it cannot be compared; `undefined` while it is drawn. */
  readonly withheld: 'checking' | 'unchecked' | undefined;
  retry(): void;
}

/**
 * Something read from what the server keeps is drawn only while its tags are the record's. One whose tags differ is not drawn: the record is read again, as the reply may be the newer of the two, and the reply with it.
 * One that cannot be compared waits.
 */
export function useKept<T>(state: ClientState, held: Held<T> | undefined, readAgain: () => void): Kept<T> {
  const access = heldAccessOf(state);
  const made = held === undefined ? undefined : madeOf(held);
  const standing = useStanding(state, made, held !== undefined);
  // a record that gains the tag changes what a reply without one is
  const tagged = useStoreSelector(access.record, () => made !== undefined && access.tagsOf(made.sourceId) !== undefined);
  if (held !== undefined && (standing.standing === 'unchecked' || isOutOfDate(standing.standing))) COVERED.add(held);
  // where a type is restricted, what was covered is not drawn again from the same reply: the server says anew what may be seen of it
  const restricted = useRestricted(state, made?.sourceId);
  const stale = held !== undefined && restricted && standing.standing === 'current' && COVERED.has(held);
  const behind = held !== undefined && (isOutOfDate(standing.standing) || (standing.standing === 'unchecked' && made?.under === undefined && tagged));
  const reads = useRef(0);
  const shown = useRef<object | undefined>(undefined);
  const [, showAgain] = useReducer((count: number) => count + 1, 0);
  // where a type is restricted, a reply that was drawn and then left is not drawn again: every display of it asks the server
  useLayoutEffect(() => {
    if (held === undefined) {
      shown.current = undefined;
      return undefined;
    }
    const others = SHOWING.get(held) ?? 0;
    if (others === 0 && DRAWN.has(held) && shown.current !== held && access.restricted(made?.sourceId ?? null)) {
      COVERED.add(held);
      showAgain();
    }
    shown.current = held;
    SHOWING.set(held, others + 1);
    return () => {
      SHOWING.set(held, (SHOWING.get(held) ?? 1) - 1);
    };
  }, [held]);
  useLayoutEffect(() => {
    if (held !== undefined && standing.standing === 'current') DRAWN.add(held);
  }, [held, standing.standing]);
  useEffect(() => {
    if (held !== undefined && standing.standing === 'current' && !stale) reads.current = 0;
    if (!behind || reads.current >= READS_AGAIN) return;
    reads.current += 1;
    access.reread();
    readAgain();
  }, [held, behind, standing.standing]);
  useEffect(() => {
    if (stale) readAgain();
  }, [held, stale]);
  const withheld = stale ? 'unchecked' : held === undefined || standing.standing === 'current' ? undefined : standing.standing === 'checking' || (behind && reads.current < READS_AGAIN) ? 'checking' : 'unchecked';
  return {
    content: held !== undefined && withheld === undefined ? contentOf(held) : undefined,
    withheld,
    retry: () => {
      reads.current = 0;
      standing.again();
      readAgain();
    },
  };
}
