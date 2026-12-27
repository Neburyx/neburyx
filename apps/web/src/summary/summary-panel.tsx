import { useSummaryShown } from '../access/use-summary-shown.js';
import { leftOutOf, partialOf, summarySessionCleared, useSummarySession, heldOutcomeOf, summarySessionWithoutOutcome, type DraftContent, type DrawnDraft, type StoredOutcome, type TooLargeResponse, type UnsupportedResponse } from './summary-session.js';
import { heldLine, HeldNotice, HeldChecking } from '../access/held-notice.js';
import { useRestricted } from '../access/held-access.js';
import { useClientState } from '../state/context.js';
import { useEffect, useRef, useMemo } from 'react';
import { MENU_BUTTON_LABEL } from '../lifecycle/copy.js';
import { SUMMARY_COPY, sentencesText } from './copy.js';
import { DraftCard } from './draft-card.js';
import { NotesSection } from './notes-section.js';
import { OutcomeCard } from './outcome-card.js';
import { useSummary } from './use-summary.js';
import type { SummaryOutcome } from './summary-model.js';

/** The outcome as it may be drawn: none while what it holds of the source may not be. */
function drawnOutcome(outcome: StoredOutcome | undefined, content: UnsupportedResponse | TooLargeResponse | undefined): SummaryOutcome | undefined {
  if (outcome?.kind !== 'unsupported' && outcome?.kind !== 'too-large') return outcome;
  return content === undefined ? undefined : ({ kind: outcome.kind, response: content } as SummaryOutcome);
}

function focusSummarizeControl(fromMenu: boolean): void {
  if (fromMenu) {
    const menu = document.querySelector<HTMLElement>(`button[aria-label="${MENU_BUTTON_LABEL}"]`);
    if (menu !== null) {
      menu.focus();
      return;
    }
  }
  const controls = [...document.querySelectorAll<HTMLElement>('.header-ai')];
  controls.find((control) => control.textContent?.trim().startsWith('Summarize'))?.focus();
}

function Sparkle() {
  return (
    <svg aria-hidden="true" className="summary-sparkle" viewBox="0 0 12 12" fill="currentColor">
      <path d="M5 1l1 3 3 1-3 1-1 3-1-3-3-1 3-1z" />
      <path d="M9.5 7.5l.5 1.5 1.5.5-1.5.5-.5 1.5-.5-1.5L7.5 9.5 9 9z" />
    </svg>
  );
}

export function SummaryPanel({ onClose, returnToGraph }: { readonly onClose: () => void; readonly returnToGraph: () => void }) {
  const fromMenu = useRef(false);
  const model = useSummary(() => {
    onClose();
    focusSummarizeControl(fromMenu.current);
  });
  fromMenu.current = model.notesOnly;
  const body = useRef<HTMLDivElement>(null);
  const { draft, attempt } = model.state;
  const generating = attempt.kind === 'generating';
  const outcome = attempt.kind === 'outcome' ? attempt.outcome : undefined;
  const session = useSummarySession();
  const clientState = useClientState();
  // where a type is restricted, how many sentences there are is not said
  const restricted = useRestricted(clientState, model.sourceId);
  const shown = useSummaryShown<DraftContent, UnsupportedResponse | TooLargeResponse>(clientState, draft?.held, heldOutcomeOf(model.state), {
    draft: (why) => session.setState(summarySessionCleared(session.getState(), why)),
    outcome: (why) => session.setState(summarySessionWithoutOutcome(session.getState(), why)),
  });
  // a held draft is not drawn before the record is read again and, under a restricted type, what it cites with it, nor while either cannot be checked
  const unchecked = shown.draft.why === 'unchecked' || shown.outcome.why === 'unchecked';
  const content = shown.draft.content;
  const checking = (draft !== undefined && shown.draft.why === 'checking') || shown.outcome.why === 'checking';
  const drawn: DrawnDraft | undefined = draft === undefined || content === undefined ? undefined : { ...content, edits: draft.edits, arrivedAt: draft.arrivedAt };
  const drawnAttempt = drawnOutcome(outcome, shown.outcome.content);
  // judged when the check passes: what is typed after that is the person's own
  const leftOut = useMemo(() => (!shown.draft.checked || drawn === undefined ? undefined : leftOutOf(drawn)), [shown.draft.checked, content?.response]);
  // read by a press that waits for the record, which may find less of the draft shown than when it was pressed
  const part = useRef(false);
  part.current = drawn !== undefined && partialOf(drawn, leftOut);
  const whole = (): boolean => !part.current;
  const retry = (): void => {
    shown.draft.retry();
    shown.outcome.retry();
  };
  const begin = useRef(model.begin);
  useEffect(() => {
    begin.current = model.begin;
  });
  // the start waits one turn, so that the mount React repeats in development (it runs the effect, its cleanup and the effect again) makes one request and not one that is cancelled before a second
  useEffect(() => {
    const timer = setTimeout(() => begin.current(), 0);
    return () => clearTimeout(timer);
  }, []);
  useEffect(() => {
    const target = model.focus.target;
    if (target !== undefined) body.current?.querySelector<HTMLElement>(`[data-summary-focus="${target}"]`)?.focus();
  }, [model.focus]);
  const announced = generating ? SUMMARY_COPY.generating : outcome !== undefined ? '' : unchecked ? heldLine('unchecked') : drawn !== undefined ? (restricted ? SUMMARY_COPY.drafted : `${SUMMARY_COPY.drafted}, ${sentencesText(drawn.response.sentences.length - (leftOut?.size ?? 0))}`) : '';

  return (
    <div
      className="summary-panel"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        model.escape();
      }}
    >
      <header className="summary-head">
        <Sparkle />
        <div className="summary-head-text">
          <h2 id="summary-panel-title">{SUMMARY_COPY.title}</h2>
          <p>{model.investigationTitle}</p>
        </div>
        <button type="button" className="summary-close" aria-label={SUMMARY_COPY.close} onClick={model.close}>
          ×
        </button>
      </header>
      <p className="visually-hidden" role="status" aria-live="polite">
        {announced}
      </p>
      <div className="summary-body" ref={body}>
        {checking && !unchecked ? <HeldChecking /> : null}
        {draft === undefined ? (
          <div className="summary-tags">
            <span className="summary-tag summary-tag-accent">{SUMMARY_COPY.drafted}</span>
          </div>
        ) : null}
        {draft === undefined && !generating && (outcome === undefined || outcome.kind === 'cleared') ? (
          <>
            {outcome === undefined ? <p className="summary-intro">{SUMMARY_COPY.intro}</p> : null}
            <button type="button" className="summary-button" data-summary-focus="start" disabled={model.sourceChanged} onClick={model.generate}>
              {SUMMARY_COPY.summarize}
            </button>
          </>
        ) : null}
        {generating ? (
          <section className="summary-generating" aria-label={SUMMARY_COPY.generating}>
            <h3 className="summary-generating-title">{SUMMARY_COPY.generating}</h3>
            <ul className="summary-steps">
              {SUMMARY_COPY.steps.map((step) => (
                <li key={step}>{step}</li>
              ))}
            </ul>
            <div className="summary-actions">
              <button type="button" className="summary-button summary-button-outline" data-summary-focus="cancel" onClick={model.cancel}>
                {SUMMARY_COPY.cancel}
              </button>
              <span className="summary-note">{SUMMARY_COPY.graphUnchanged}</span>
            </div>
          </section>
        ) : null}
        {drawnAttempt === undefined ? null : <OutcomeCard outcome={drawnAttempt} sourceId={model.sourceId ?? ''} onTryAgain={model.generate} onReturn={returnToGraph} />}
        {unchecked ? <HeldNotice why="unchecked" onRetry={retry} focus={{ 'data-summary-focus': 'title' }} /> : null}
        {drawn !== undefined ? <DraftCard draft={drawn} previous={generating || outcome !== undefined} busy={generating} note={model.note} copy={model.state.copy} sourceId={model.sourceId ?? ''} onCopy={() => model.copy(drawn, whole)} onEdit={model.edit} onPress={model.press} onRegenerate={model.generate} onDiscard={model.discard} onAsk={() => model.askAbout(shown.draft.retry, whole)} leftOut={leftOut} /> : null}
      </div>
      <div className="summary-body">
        <NotesSection copies={model.state.copies} sourceId={model.sourceId ?? ''} request={model.notesRequests} />
      </div>
      <footer className="summary-foot">{draft === undefined ? `${SUMMARY_COPY.rule} ${SUMMARY_COPY.notAFinding}` : SUMMARY_COPY.notAFinding}</footer>
    </div>
  );
}
