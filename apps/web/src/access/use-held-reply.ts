import { useEffect, useRef } from 'react';
import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import { heldAccessOf, heldUnderOf, isOutOfDate, useStanding, useStaysOnScreen } from './held-access.js';
import type { Made } from './held-made.js';

/** How a reply that names no access was first seen, kept with it: it is never given the access of a later reading. */
const STAMPS = new WeakMap<object, Made>();

/** How often a reply that does not stand is read again before the person is asked to. */
const READS_AGAIN = 2;

export interface HeldReply {
  /** Why the reply is not drawn: `checking` while the record or the reply is read again, `unchecked` where it cannot be compared; `undefined` while it is drawn. */
  readonly withheld: 'checking' | 'unchecked' | undefined;
  readonly retry: () => void;
}

/**
 * Something read from what the server keeps is drawn only while its tags are the record's. One whose tags differ is not drawn: the record is read again, as the reply may be the newer of the two, and the reply with it.
 * One that cannot be compared waits, but for what was already on screen while its source has no tag.
 */
export function useHeldReply(state: ClientState, sourceId: string | null, reply: object | undefined, readAgain: () => void): HeldReply {
  const access = heldAccessOf(state);
  const carried = heldUnderOf(reply);
  let made: Made | undefined;
  if (reply !== undefined) {
    // one that names no access for a source the record tags cannot be compared; one seen while the source had no tag is read again once it has one
    made = carried !== undefined ? { sourceId, under: carried } : (STAMPS.get(reply) ?? (access.tagsOf(sourceId) === undefined ? { sourceId, under: undefined, unstamped: true } : { sourceId, under: undefined }));
    if (carried === undefined) STAMPS.set(reply, made);
  }
  const held = useStanding(state, made, reply !== undefined);
  const stays = useStaysOnScreen(state, made, held.standing);
  // a record that gains or loses the tag changes what a reply without one is
  const tagged = useStoreSelector(access.record, () => access.tagsOf(sourceId) !== undefined);
  const behind = reply !== undefined && (isOutOfDate(held.standing) || (held.standing === 'unchecked' && carried === undefined && tagged));
  const reads = useRef(0);
  useEffect(() => {
    if (reply !== undefined && held.standing === 'current') reads.current = 0;
    if (!behind || reads.current >= READS_AGAIN) return;
    reads.current += 1;
    access.reread();
    readAgain();
  }, [reply, behind, held.standing]);
  const withheld =
    reply === undefined || held.standing === 'current' || stays.kept(reply)
      ? undefined
      : held.standing === 'checking' || (behind && reads.current < READS_AGAIN)
        ? 'checking'
        : 'unchecked';
  stays.drew([withheld === undefined ? reply : undefined]);
  return {
    withheld,
    retry: () => {
      reads.current = 0;
      held.again();
      readAgain();
    },
  };
}
