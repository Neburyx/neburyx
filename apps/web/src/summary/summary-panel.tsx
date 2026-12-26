import { useStanding, useStaysOnScreen } from '../access/held-access.js';
import { namedRefs } from '../access/check-refs.js';
import { useRecheck } from '../access/use-recheck.js';
import { leftOutOf, summarySessionAfterRecheck, useSummarySession, heldOutcomeOf, summarySessionWithoutOutcome } from './summary-session.js';
import { heldLine, HeldNotice } from '../access/held-notice.js';
import { useClientState } from '../state/context.js';
import { useEffect, useRef, useMemo } from 'react';
import { MENU_BUTTON_LABEL } from '../lifecycle/copy.js';
import { SUMMARY_COPY, sentencesText } from './copy.js';
import { DraftCard } from './draft-card.js';
import { NotesSection } from './notes-section.js';
import { OutcomeCard } from './outcome-card.js';
import { useSummary } from './use-summary.js';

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
  const heldOutcome = heldOutcomeOf(model.state);
  const holds = draft !== undefined || heldOutcome !== undefined;
  const clientState = useClientState();
  const held = useStanding(clientState, model.state.made, holds);
  const stays = useStaysOnScreen(clientState, model.state.made, held.standing);
  const inPanel = [draft?.response, heldOutcome].filter((item) => item !== undefined);
  const allStay = inPanel.length > 0 && inPanel.every((item) => stays.kept(item));
  const judged = { made: model.state.made, standing: held.standing, stays: allStay, mask: model.state.mask };
  const { recheck, again } = useRecheck(clientState, { ...judged, result: draft?.response, refs: () => namedRefs(draft?.response.citations), drop: () => session.setState(summarySessionAfterRecheck(session.getState())) });
  // the text sent and the figures of an outcome hold no reference
  const outcomeCheck = useRecheck(clientState, { ...judged, result: heldOutcome, uncheckable: true, refs: () => namedRefs(undefined), drop: () => session.setState(summarySessionWithoutOutcome(session.getState())) });
  const failed = recheck === 'failed';
  const standing = held.standing !== 'current' && !allStay ? held.standing : undefined;
  // a held draft is not drawn before the record is read again and, under a restricted type, what it cites with it, nor while either cannot be checked
  const withheld = !holds ? undefined : (standing ?? (failed ? 'unchecked' : recheck === 'checking' ? 'checking' : undefined));
  const outcomeWithheld = heldOutcome !== undefined && (standing !== undefined || outcomeCheck.recheck === 'checking');
  stays.drew([withheld === undefined ? draft?.response : undefined, outcomeWithheld ? undefined : heldOutcome]);
  // judged when the check passes: what is typed after that is the person's own
  const leftOut = useMemo(() => (recheck !== 'passed' || draft === undefined ? undefined : leftOutOf(draft)), [recheck, draft?.response]);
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
  const announced = generating ? SUMMARY_COPY.generating : outcome !== undefined ? '' : withheld === 'unchecked' ? heldLine(withheld) : draft !== undefined && withheld === undefined ? `${SUMMARY_COPY.drafted}, ${sentencesText(draft.response.sentences.length - (leftOut?.size ?? 0))}` : '';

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
        {outcome !== undefined && !outcomeWithheld ? <OutcomeCard outcome={outcome} sourceId={model.sourceId ?? ''} onTryAgain={model.generate} onReturn={returnToGraph} /> : null}
        {withheld === 'unchecked' ? <HeldNotice why="unchecked" onRetry={failed ? again : held.again} focus={{ 'data-summary-focus': 'title' }} /> : null}
        {draft !== undefined && withheld === undefined ? <DraftCard draft={draft} previous={generating || outcome !== undefined} busy={generating} note={model.note} copy={model.state.copy} sourceId={model.sourceId ?? ''} onCopy={model.copy} onEdit={model.edit} onPress={model.press} onRegenerate={model.generate} onDiscard={model.discard} onAsk={() => model.askAbout(leftOut)} leftOut={leftOut} /> : null}
      </div>
      <div className="summary-body">
        <NotesSection copies={model.state.copies} sourceId={model.sourceId ?? ''} request={model.notesRequests} />
      </div>
      <footer className="summary-foot">{draft === undefined ? `${SUMMARY_COPY.rule} ${SUMMARY_COPY.notAFinding}` : SUMMARY_COPY.notAFinding}</footer>
    </div>
  );
}
