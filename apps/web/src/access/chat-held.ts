import type { AssistantThreadResponse, AssistantTurnRequest } from '@neburyx/contracts';
import { useLayoutEffect, useRef } from 'react';
import { useApiClientWhenProvided } from '../api/client-context.js';
import { holdsNothingOfSource, useAssistantSession, type AssistantSession, type AssistantSessionState, type Turn } from '../assistant/assistant-session.js';
import { useChatReadAgain, useSummaryShownAgain, readChatAgain } from '../assistant/use-shown-again.js';
import { useClientState } from '../state/context.js';
import { namedRefs } from './check-refs.js';
import type { ApiClient } from '../api/client.js';
import type { ClientState } from '../state/client-state.js';
import { judge, type Withheld } from './gate.js';
import { heldAccessOf, useOffers, useRestricted, useStanding, type Standing } from './held-access.js';
import type { Made } from './held-made.js';
import { askedNow } from './held-record.js';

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

/** Why what the chat holds may not go back to the server now. The record is read again and compared; the server judges what it is sent. */
export async function whyNotReturned(state: ClientState, client: ApiClient, made: Made | undefined): Promise<Withheld | undefined> {
  return made === undefined ? undefined : (await judge(state, client, made, undefined, { arrived: true })).withheld;
}

/** Says of each step a request reports whether it may be kept: only while its source allows what it allowed when the request left. */
export function stepsOf(state: ClientState, sourceId: string): () => boolean {
  const sent = askedNow(state, sourceId);
  return () => heldAccessOf(state).standing(sent) === 'current';
}

type ChatUse = (content: object, effect: () => void, refused?: () => void) => void;

async function mayUse(state: Parameters<typeof judge>[0], client: Parameters<typeof judge>[1], session: AssistantSession, content: object): Promise<boolean> {
  const { made, mask, investigationId } = session.store.getState();
  if (made === undefined) return false;
  const refs = namedRefs(content);
  const named = Object.values(refs).some((list) => list.length > 0) ? { refs, mask } : undefined;
  const { withheld } = await judge(state, client, made, named);
  // the server judges each stored turn when the chat is read
  if (withheld === 'unresolved') readChatAgain(session);
  // what the person pressed may be gone with the chat by now: the chat says why nothing was done
  const now = session.store.getState();
  if (withheld !== undefined && withheld !== 'unchecked' && now.investigationId === investigationId) session.store.setState({ ...now, notice: { kind: 'access-changed', why: withheld } });
  return withheld === undefined;
}

/** Does something with what the chat holds, only after judging it now. */
export function useChatUse(): ChatUse {
  const session = useAssistantSession();
  const state = useClientState();
  const client = useApiClientWhenProvided();
  return (content, effect, refused) => {
    if (!heldAccessOf(state).watched()) {
      effect();
      return;
    }
    void mayUse(state, client, session, content).then((allowed) => (allowed ? effect() : refused?.()));
  };
}

const clipboardOf = (): Clipboard | undefined => (typeof navigator === 'undefined' ? undefined : navigator.clipboard);

/** Puts text the chat holds on the clipboard once it has been judged; it fails where it may not be, or where the browser refuses. */
export function useChatCopy(): (content: object, text: string) => Promise<void> {
  const session = useAssistantSession();
  const state = useClientState();
  const client = useApiClientWhenProvided();
  return async (content, text) => {
    const clipboard = clipboardOf();
    if (clipboard === undefined) throw new Error('no clipboard');
    if (!heldAccessOf(state).watched()) return clipboard.writeText(text);
    const allowed = mayUse(state, client, session, content).then((may) => {
      if (!may) throw new Error('not allowed');
      return text;
    });
    // the write starts in the press, which a browser may require, and is given the text once it is allowed
    if (typeof ClipboardItem === 'undefined') return clipboard.writeText(await allowed);
    const item = new ClipboardItem({ 'text/plain': allowed.then((value) => new Blob([value], { type: 'text/plain' })) });
    try {
      await clipboard.write([item]);
    } finally {
      await allowed;
    }
  };
}
