import { heldUnderOf, useStanding, useStaysOnScreen, askedNow } from '../access/held-access.js';
import type { Made } from '../access/held-made.js';
import type { HeldWhy } from '../access/held-notice.js';
import type { ClientState } from '../state/client-state.js';
import type { RunSession } from './run-session.js';

/** The access a run is followed under, for a status that names none: what the record gave when its session first had one. */
const STAMPS = new WeakMap<RunSession, Made>();

export interface HeldRun {
  /** Why the status is not drawn; `checking` while the record is read, `undefined` while it is drawn. */
  readonly withheld: HeldWhy | 'checking' | undefined;
  readonly retry: () => void;
}

/** A run's status on screen is something held: the record is read before it is shown again, and it is not drawn while the access it was read under cannot be compared. */
export function useHeldRun(state: ClientState, session: RunSession | undefined, sourceId: string | null, status: object | undefined): HeldRun {
  const carried = heldUnderOf(status);
  let made: Made | undefined;
  if (status !== undefined && session !== undefined) {
    if (carried !== undefined) made = { sourceId, under: carried };
    else {
      made = STAMPS.get(session);
      if (made === undefined || made.under === undefined) {
        made = askedNow(state, sourceId);
        STAMPS.set(session, made);
      }
    }
  }
  const held = useStanding(state, made, status !== undefined);
  const stays = useStaysOnScreen(state, made, held.standing, status === undefined ? [] : [status]);
  return {
    withheld: status === undefined || stays || held.standing === 'current' ? undefined : held.standing,
    retry: () => {
      held.again();
      session?.reread();
    },
  };
}
