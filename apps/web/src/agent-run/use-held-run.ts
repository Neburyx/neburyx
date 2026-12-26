import { useEffect } from 'react';
import { heldAccessOf, heldUnderOf, useStanding, useStaysOnScreen } from '../access/held-access.js';
import type { Made } from '../access/held-made.js';
import type { HeldWhy } from '../access/held-notice.js';
import type { ClientState } from '../state/client-state.js';
import { useStoreSelector } from '../state/store.js';
import type { RunSession } from './run-session.js';

/** How a status that names no access was first seen, kept with it: it is never given the access of a later reading. */
const STAMPS = new WeakMap<object, Made>();

export interface HeldRun {
  /** Why the status is not drawn; `checking` while the record is read, `undefined` while it is drawn. */
  readonly withheld: HeldWhy | 'checking' | undefined;
  readonly retry: () => void;
}

/** A run's status on screen is something held: the record is read before it is shown again, and it is not drawn while the access it was read under cannot be compared. */
export function useHeldRun(state: ClientState, session: RunSession | undefined, sourceId: string | null, status: object | undefined): HeldRun {
  const carried = heldUnderOf(status);
  const access = heldAccessOf(state);
  let made: Made | undefined;
  if (status !== undefined) {
    // one that names no access for a source the record tags cannot be compared; one seen while the source had no tag is dropped once it has one
    made = carried !== undefined ? { sourceId, under: carried } : (STAMPS.get(status) ?? (access.tagsOf(sourceId) === undefined ? { sourceId, under: undefined, unstamped: true } : { sourceId, under: undefined }));
    if (carried === undefined) STAMPS.set(status, made);
  }
  const held = useStanding(state, made, status !== undefined);
  // a status seen while its source had no tag cannot be judged, so an ended run is read again once there is one
  const tagged = useStoreSelector(access.record, () => access.tagsOf(sourceId) !== undefined);
  const unstamped = made?.unstamped === true;
  useEffect(() => {
    if (unstamped && tagged) session?.reread();
  }, [unstamped, tagged, status]);
  const stays = useStaysOnScreen(state, made, held.standing);
  const withheld = status === undefined || held.standing === 'current' || stays.kept(status) ? undefined : held.standing;
  stays.drew([withheld === undefined ? status : undefined]);
  return {
    withheld,
    retry: () => {
      held.again();
      session?.reread();
    },
  };
}
