import type { AssistantThreadResponse, AssistantTurnRequest } from '@neburyx/contracts';
import { useLayoutEffect, useRef } from 'react';
import { useApiClientWhenProvided } from '../api/client-context.js';
import { holdsNothingOfSource, useAssistantSession, type AssistantSession, type AssistantSessionState, type Turn } from '../assistant/assistant-session.js';
import { useChatReadAgain, useSummaryShownAgain, readChatAgain } from '../assistant/use-shown-again.js';
import { useClientState } from '../state/context.js';
import { namedRefs } from './check-refs.js';
import { writeAllowed } from './clipboard-held.js';
import type { ApiClient } from '../api/client.js';
import type { TurnStep } from '../api/turn-stream.js';
import type { ClientState } from '../state/client-state.js';
import { judge, pressedHere, type Withheld } from './gate.js';
import { heldAccessOf, useOffers, useRestricted, useStanding, type Standing } from './held-access.js';
import type { Made } from './held-made.js';
import { askedNow } from './held-record.js';
import { useStillShown } from './use-still-shown.js';

type StoredTurns = AssistantThreadResponse['turns'];

const NONE_STORED: StoredTurns = [];

interface Chat {
  readonly held: Pick<AssistantSessionState, 'turns' | 'summary' | 'made'>;
  readonly stored: StoredTurns | undefined;
  readonly sourceId: string | null;
  readonly off: boolean;
  readonly collapsed: boolean;
  readonly unavailable: boolean;
}

export interface ChatShown {
  /** Why nothing of the source is drawn, where it may not be. */
  readonly withheld: Standing | 'checking' | undefined;
  readonly retry: () => void;
  readonly stored: StoredTurns;
  /** The turns of this session that may be drawn: one still out shows no step while the record cannot be compared with. */
  readonly turns: readonly Turn[];
  readonly summary: AssistantSessionState['summary'];
  /** A summary that is attached goes with the next message, so none is sent while it cannot be shown. */
  readonly holdsSend: boolean;
}

/** What of the chat may be drawn now. Nothing of the source is drawn before the record is read again, nor while it cannot be checked. */
export function useChatShown({ held, stored, sourceId, off, collapsed, unavailable }: Chat): ChatShown {
  const session = useAssistantSession();
  const state = useClientState();
  const { turns, summary: attached, made } = held;
  const storedTurns = stored ?? NONE_STORED;
  const holds = made !== undefined && (turns.length > 0 || storedTurns.length > 0 || attached !== undefined);
  const standing = useStanding(state, made, holds);
  const judging = holds && standing.standing !== 'current';
  const sourced = (turn: Turn): boolean => turn.outcome.kind !== 'pending' && !holdsNothingOfSource(turn);
  const withheld = judging ? standing.standing : undefined;
  const shownTurns = judging ? turns.filter((turn) => !sourced(turn)) : turns;
  // a chat that was popped out and is shown here again is shown again as much as a panel that was closed
  const wasPoppedOut = useRef(collapsed);
  useLayoutEffect(() => {
    if (wasPoppedOut.current && !collapsed && holds) standing.again();
    wasPoppedOut.current = collapsed;
  }, [collapsed]);
  const restricted = useRestricted(state, made?.sourceId);
  useChatReadAgain(session, { restricted, hidden: off || collapsed || withheld !== undefined, unchecked: collapsed || withheld === 'unchecked' });
  const summaryDropped = useSummaryShownAgain(attached, {
    restricted,
    hidden: off || collapsed || withheld !== undefined || unavailable,
    unchecked: collapsed || withheld === 'unchecked',
    drop: () => session.store.setState({ ...session.store.getState(), summary: undefined, notice: { kind: 'access-changed', why: 'unresolved' } }),
  });
  // while the record cannot be compared with, what a turn still out reads is not shown
  const { offerable } = useOffers();
  const comparable = !judging && (sourceId === null || offerable(sourceId));
  return {
    withheld,
    retry: standing.again,
    stored: judging ? NONE_STORED : storedTurns,
    turns: comparable ? shownTurns : shownTurns.map((turn) => (turn.outcome.kind === 'pending' ? { ...turn, outcome: { ...turn.outcome, steps: [] } } : turn)),
    summary: summaryDropped ? undefined : attached,
    holdsSend: attached?.status === 'attached' && withheld !== undefined,
  };
}

/** Whether a request sends back something the chat holds of the source; a message of the person's own words alone does not. */
export const sendsHeld = (request: AssistantTurnRequest): boolean => 'continue' in request || 'confirmation' in request || 'choice' in request || ('summaryToken' in request && request.summaryToken !== undefined);

/** What of a step a request reports may be shown: nothing where there is none to show. */
export type ShownStep = (step: TurnStep) => TurnStep | undefined;

/**
 * Nothing once the source of a request allows something else than when it left. Where a record is watched, nothing the server read is shown before the answer, which alone says what it was read under: no finished
 * read and no subject, only what is being done.
 */
export function stepsOf(state: ClientState, sourceId: string): ShownStep {
  const sent = askedNow(state, sourceId);
  const access = heldAccessOf(state);
  return (step) => {
    if (access.standing(sent) !== 'current') return undefined;
    if (!access.watched()) return step;
    if (step.read !== undefined) return undefined;
    const { subject: _subject, ...bare } = step;
    return bare;
  };
}

/**
 * Whether what the chat holds of the source may go back to the server now, which judges what it is sent. The record is read again and compared; where access changed, the chat says so, also one the change has
 * just cleared.
 */
export async function mayReturn(state: ClientState, client: ApiClient, session: AssistantSession): Promise<'yes' | 'no' | 'left'> {
  if (session.store.getState().made === undefined) return 'yes';
  return mayUse(state, client, session, undefined);
}

type ChatUse = (content: object, effect: () => void, refused?: () => void) => void;

/** `left` where the chat was cleared, or the person went elsewhere, while it was judged: nothing is done and nothing is said. */
async function mayUse(state: Parameters<typeof judge>[0], client: Parameters<typeof judge>[1], session: AssistantSession, content: object | undefined): Promise<'yes' | 'no' | 'left'> {
  const { made, mask, investigationId, epoch } = session.store.getState();
  if (made === undefined) return 'no';
  const here = pressedHere(state);
  const refs = content === undefined ? undefined : namedRefs(content);
  const named = refs !== undefined && Object.values(refs).some((list) => list.length > 0) ? { refs, mask } : undefined;
  // what goes back to the server is judged there; what is used here has what it names read where a type is restricted
  const { withheld } = await judge(state, client, made, named, { arrived: content === undefined });
  // what the person pressed may be gone with the chat by now
  const now = session.store.getState();
  if (!here() || now.investigationId !== investigationId) return 'left';
  // a change of access clears the chat itself, and its line is still said
  if (now.epoch !== epoch && (withheld === undefined || withheld === 'unchecked')) return 'left';
  // the server judges each stored turn when the chat is read
  if (withheld === 'unresolved') readChatAgain(session);
  // the chat says why nothing was done
  if (withheld !== undefined && withheld !== 'unchecked') session.store.setState({ ...session.store.getState(), notice: { kind: 'access-changed', why: withheld } });
  return withheld === undefined ? 'yes' : 'no';
}

/** Does something with what the chat holds, only after judging it now. */
export function useChatUse(): ChatUse {
  const session = useAssistantSession();
  const state = useClientState();
  const client = useApiClientWhenProvided();
  const stillShown = useStillShown();
  return (content, effect, refused) => {
    if (!heldAccessOf(state).watched()) {
      effect();
      return;
    }
    const at = session.covered.times;
    void mayUse(state, client, session, content).then((may) => {
      // closed or out of sight since the press, it does nothing
      if (may === 'yes' && stillShown() && session.covered.times === at) effect();
      else if (may === 'no') refused?.();
    });
  };
}

/** Puts text the chat holds on the clipboard once it has been judged; it fails where it may not be, or where the browser refuses. */
export function useChatCopy(): (content: object, text: string) => Promise<void> {
  const session = useAssistantSession();
  const state = useClientState();
  const client = useApiClientWhenProvided();
  const stillShown = useStillShown();
  return (content, text) => {
    const at = session.covered.times;
    return writeAllowed(state, text, async () => (await mayUse(state, client, session, content)) === 'yes' && stillShown() && session.covered.times === at);
  };
}
