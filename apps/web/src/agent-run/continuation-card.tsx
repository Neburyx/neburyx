import { useEffect, useId, useRef, useState } from 'react';
import { CONTINUATION_UNAVAILABLE_SENTENCE, failureWords } from '../failure-words.js';
import { AGENT_COPY, waitCostText, waitNoteText } from './copy.js';
import { decisionOpen, type ContinuationState, type RunSession } from './run-session.js';

/** How often the time left to decide is drawn again between two reads of the description. */
const TICK_MS = 1000;

/** The time left to decide now: the description's figure, counted down on the local clock since it was read, never below zero. */
function useTimeLeft(session: RunSession, continuation: ContinuationState): number | undefined {
  const [now, setNow] = useState(() => session.now());
  const { description, readAtMs } = continuation;
  useEffect(() => {
    const timer = setInterval(() => setNow(session.now()), TICK_MS);
    return () => clearInterval(timer);
  }, [session]);
  if (description === undefined || readAtMs === undefined) return undefined;
  return Math.max(0, description.decideTimeLeftMs - Math.max(0, now - readAtMs));
}

/** The words that end the card when the wait can no longer be decided, so the card keeps no buttons. */
const closedText = (continuation: ContinuationState): string | undefined => {
  if (continuation.refusal === 'unavailable') return CONTINUATION_UNAVAILABLE_SENTENCE;
  return undefined;
};

/** The waiting step of a run, in the slot under its line: the pattern's label, its cost and the reads left, Confirm and run and Decline, the note with the time left to decide; then the state of the decision. It takes no focus when it appears, and keeps it on itself after a press. */
export function ContinuationCard({ session, continuation }: { readonly session: RunSession; readonly continuation: ContinuationState }) {
  const titleId = useId();
  const card = useRef<HTMLDivElement>(null);
  const timeLeft = useTimeLeft(session, continuation);
  const { description, sending, accepted, refusal } = continuation;
  const press = (decision: 'confirm' | 'decline'): void => {
    card.current?.focus();
    session.decide(decision);
  };
  const pending = sending ?? (accepted === 'decline' ? 'decline' : undefined);
  const busy = pending !== undefined;

  if (description === undefined) {
    return (
      <div className="agent-confirm agent-confirm-loading" aria-busy="true">
        <span className="agent-confirm-bar" aria-hidden="true" />
        <span className="agent-confirm-bar agent-confirm-bar-short" aria-hidden="true" />
        <p className="agent-confirm-text">{AGENT_COPY.readingStep}</p>
      </div>
    );
  }

  const closed = closedText(continuation);
  const decidedElsewhere = description.decided && accepted === undefined && sending === undefined;
  const showButtons = closed === undefined && accepted !== 'confirm' && !decidedElsewhere;
  const title = showButtons || decidedElsewhere ? description.label : undefined;
  const statusText = pending === 'confirm' ? AGENT_COPY.confirming : pending === 'decline' ? AGENT_COPY.declining : accepted === 'confirm' ? AGENT_COPY.confirmed : '';
  const cost = waitCostText(description.cost, description.readsLeft);
  const open = decisionOpen(continuation);
  const failedText =
    refusal === 'no-contact' ? AGENT_COPY.decisionNotSent : refusal === 'audit' ? AGENT_COPY.decisionNotRecorded : refusal === 'server-error' ? failureWords({ code: 'INTERNAL_ERROR' }, '').text : undefined;

  return (
    <div
      ref={card}
      className={`agent-confirm${closed !== undefined ? ' agent-confirm-message' : accepted === 'confirm' ? ' agent-confirm-done' : ''}`}
      role="group"
      tabIndex={-1}
      aria-busy={busy}
      {...(title === undefined ? { 'aria-label': AGENT_COPY.stepWaiting } : { 'aria-labelledby': titleId })}
    >
      {title === undefined ? null : (
        <p id={titleId} className="agent-confirm-title">
          {title}
        </p>
      )}
      {closed !== undefined ? (
        <p role="alert" className="agent-confirm-text">
          {closed}
        </p>
      ) : accepted === 'confirm' ? (
        <>
          <p className="agent-confirm-text agent-confirm-row agent-step-done">
            <span className="agent-step-mark" aria-hidden="true" />
            {AGENT_COPY.confirmed}
          </p>
          <p className="agent-confirm-note">{AGENT_COPY.updatesItself}</p>
        </>
      ) : (
        <p className="agent-confirm-text">
          {cost.before}
          {cost.figure === undefined ? null : <strong>{cost.figure}</strong>}
          {cost.after}
        </p>
      )}
      {decidedElsewhere ? <p className="agent-confirm-note">{AGENT_COPY.updatesItself}</p> : null}
      {failedText === undefined || !showButtons ? null : (
        <p role="alert" className="agent-confirm-failed">
          {failedText}
        </p>
      )}
      {showButtons ? (
        <div className="agent-confirm-actions">
          <button type="button" className="primary" disabled={!open} onClick={() => press('confirm')}>
            {pending === 'confirm' ? AGENT_COPY.confirming : AGENT_COPY.confirmAndRun}
          </button>
          <button type="button" className="secondary" disabled={!open} onClick={() => press('decline')}>
            {pending === 'decline' ? AGENT_COPY.declining : AGENT_COPY.decline}
          </button>
        </div>
      ) : null}
      {showButtons && accepted === undefined && failedText === undefined && timeLeft !== undefined ? <p className="agent-confirm-note">{waitNoteText(timeLeft)}</p> : null}
      <p role="status" className="visually-hidden">
        {statusText}
      </p>
    </div>
  );
}
