import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { holdsNothingOfSource, type AssistantSession, type AttachedSummary, type Outcome } from './assistant-session.js';
import { NO_STORED_THREAD } from './stored-thread-state.js';

/** The attached summaries that have been drawn, by their sentences, which a change of status keeps. */
const DRAWN = new WeakSet<object>();

/**
 * An attached summary holds no reference, so where a type is restricted nothing can check it: it is drawn as it arrived, and dropped when it would be shown again, after the panel was closed or after a time in which it could not be drawn.
 */
export function useSummaryShownAgain(summary: AttachedSummary | undefined, { restricted, hidden, unchecked, drop }: { readonly restricted: boolean; readonly hidden: boolean; readonly unchecked: boolean; drop(): void }): boolean {
  const held = summary?.sentences;
  const [again] = useState(() => new WeakSet<object>(held !== undefined && DRAWN.has(held) ? [held] : []));
  if (held !== undefined && unchecked && DRAWN.has(held)) again.add(held);
  const dropped = held !== undefined && restricted && !hidden && again.has(held);
  useEffect(() => {
    if (dropped) drop();
    else if (held !== undefined && !hidden) DRAWN.add(held);
  });
  return dropped;
}

/**
 * Where a type is restricted, a chat shown again, after the panel was closed or after a time in which it could not be drawn, is read from the server again before any of it is drawn: the server leaves out what it can no longer check. Only a message that is still out, or that failed, holds nothing of the source and stays; a choice or a continue that is out holds what was read for it and is ended.
 */
export function useChatReadAgain(session: AssistantSession, { restricted, hidden, unchecked }: { readonly restricted: boolean; readonly hidden: boolean; readonly unchecked: boolean }): void {
  const [initially] = useState(() => session.stored.getState().kind === 'ready' || session.store.getState().turns.some((turn) => turn.outcome.kind !== 'pending'));
  const again = useRef(initially);
  if (unchecked) again.current = true;
  useLayoutEffect(() => {
    if (!again.current || hidden) return;
    again.current = false;
    if (restricted) readChatAgain(session);
  });
}

/** A turn that asked the person something and has no answer. */
const isOpen = ({ kind }: Outcome): boolean => kind === 'pending' || kind === 'waiting' || kind === 'clarification' || kind === 'heavy';

/** The server keeps no words of a turn that waited for a confirmation or for a choice. */
const isUnkept = (outcome: Outcome): boolean => outcome.kind === 'waiting' || outcome.kind === 'clarification' || (outcome.kind === 'pending' && (outcome.call === 'decide' || outcome.call === 'choice'));

/**
 * Ends what the chat shows of the source and reads the thread again, so that the server judges each turn: a message still out, or one that failed, stays. A turn that waited for the person goes with its
 * buttons, and the thread read may fail: where the person was answering it, or else it was the last one, its question is back in the field, to be asked again, above what was typed since if the server
 * keeps no words of it.
 */
export function readChatAgain(session: AssistantSession): void {
  const held = session.store.getState();
  const turns = held.turns.filter(holdsNothingOfSource);
  for (const turn of held.turns) if (!turns.includes(turn)) session.requests.get(turn.id)?.abort();
  if (turns.length !== held.turns.length) {
    // a choice or a decision still out is what the person is doing now, wherever its turn stands
    const asked = held.turns.find(({ outcome }) => outcome.kind === 'pending' && (outcome.call === 'choice' || outcome.call === 'decide')) ?? held.turns.at(-1);
    const left = asked !== undefined && asked.chip !== true && !turns.includes(asked) && isOpen(asked.outcome) ? asked : undefined;
    let { input } = held;
    if (left !== undefined && input.trim() === '') input = left.message;
    else if (left !== undefined && isUnkept(left.outcome)) input = `${left.message}\n${input}`;
    session.store.setState({ ...held, turns, input });
  }
  if (session.stored.getState().kind === 'ready') session.stored.setState(NO_STORED_THREAD);
}
