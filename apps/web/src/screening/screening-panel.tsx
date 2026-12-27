import { HeldNotice } from '../access/held-notice.js';
import { useKept } from '../access/kept.js';
import { useEffect, useRef, useState } from 'react';
import type { ScreeningElement, ScreeningResponse } from '@neburyx/contracts';
import { useCanvasCommands } from '../canvas/canvas-commands.js';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import { FailureBox } from '../failure-box.js';
import { useClientState, useSessionMask, useVisibleGraph } from '../state/context.js';
import { elementKey } from '../state/keys.js';
import { useStoreSelector } from '../state/store.js';
import { SCREENING_COPY, capLabel, capNote, entitiesText, reasonPhrase, entriesText, listsText, matchesNotShown, notComparedPhrase } from './copy.js';
import { isSourceChanged } from '../state/investigation-state.js';
import { listsLine, screeningViewOf, shortDate, type ScreeningEntry, type ScreeningMatch, type ScreeningSubject, type ScreeningView } from './screening-model.js';
import { useScreening } from './use-screening.js';
import { AfterQuiet, WaitingLine } from '../waiting.js';

function Magnifier() {
  return (
    <svg aria-hidden="true" className="screening-mark" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.4">
      <circle cx="5" cy="5" r="3.2" />
      <path d="M7.5 7.5L10.5 10.5" />
    </svg>
  );
}

function Foot() {
  return <footer className="screening-foot">{SCREENING_COPY.foot}</footer>;
}

function Chip({ text, tone = 'neutral' }: { readonly text: string; readonly tone?: 'neutral' | 'caution' }) {
  return <span className={`screening-chip screening-chip-${tone}`}>{text}</span>;
}

function Subject({ entry }: { readonly entry: ScreeningEntry }) {
  const { caption, typeName } = entry.subject;
  return (
    <span className="screening-subject">
      {caption === undefined ? null : <span className="screening-caption">{caption}</span>}
      {typeName === '' ? null : <span className="screening-type">{typeName}</span>}
    </span>
  );
}

function ListsUsed({ lists }: { readonly lists: ScreeningResponse['lists'] }) {
  if (lists.length === 0) return null;
  return (
    <section className="screening-lists" aria-label={SCREENING_COPY.listsUsed}>
      {lists.map((list) => (
        <div key={`${list.listId}\u0000${list.version}`} className="screening-list">
          <p className="screening-list-head">
            <code className="screening-list-id">{list.listId}</code>
            <span className="screening-version">{list.version}</span>
            <span className="screening-loaded">{SCREENING_COPY.loadedOn(shortDate(list.loadedAt))}</span>
          </p>
          <p className="screening-list-line">{SCREENING_COPY.sourceLine(list.provenance.source, list.provenance.publishedAt === undefined ? undefined : shortDate(list.provenance.publishedAt))}</p>
          <p className="screening-list-line">{entriesText(list.entryCount.value, list.entryCount.quality)}</p>
        </div>
      ))}
    </section>
  );
}

function Heading({ title, count, note }: { readonly title: string; readonly count: string | undefined; readonly note?: string | undefined }) {
  return (
    <h3 className="screening-heading">
      <span className="screening-heading-title">{count === undefined ? title : `${title} · ${count}`}</span>
      {note === undefined ? null : <span className="screening-heading-note">{note}</span>}
    </h3>
  );
}

function Card({ entry, match, onSelect, partly }: { readonly entry: ScreeningEntry; readonly match: ScreeningMatch; readonly onSelect: (entry: ScreeningEntry) => void; readonly partly?: readonly string[] }) {
  return (
    <li className="screening-card">
      <div className="screening-card-head">
        <Subject entry={entry} />
        <Chip text={SCREENING_COPY.possibleMatch} tone="caution" />
      </div>
      <div className="screening-card-list">
        <code className="screening-list-id">{match.listId}</code>
        <span className="screening-version">{match.version}</span>
        <SelectButton entry={entry} onSelect={onSelect} />
      </div>
      <p className="screening-reason">{SCREENING_COPY.reasonLine(reasonPhrase(match), match.entryId)}</p>
      {partly === undefined || partly.length === 0 ? null : <p className="screening-reason">{`${SCREENING_COPY.partlyNotCompared} ${partly.join(', ')}`}</p>}
    </li>
  );
}

function SelectButton({ entry, onSelect }: { readonly entry: ScreeningEntry; readonly onSelect: (entry: ScreeningEntry) => void }) {
  if (!entry.subject.drawn) return <span className="screening-outside">{SCREENING_COPY.outsideView}</span>;
  return (
    <button type="button" className="screening-select" onClick={() => onSelect(entry)}>
      {SCREENING_COPY.selectOnCanvas}
    </button>
  );
}

const notComparedOf = (element: ScreeningElement): readonly string[] => element.notCompared.map((entry) => notComparedPhrase(entry.reason, entry.count));

function PartlyCard({ entry, onSelect }: { readonly entry: ScreeningEntry; readonly onSelect: (entry: ScreeningEntry) => void }) {
  const [first, ...more] = entry.element.matches;
  const phrases = notComparedOf(entry.element);
  if (first !== undefined) {
    return (
      <>
        <Card entry={entry} match={first} onSelect={onSelect} partly={phrases} />
        {more.map((match, index) => (
          <Card key={`${match.listId}\u0000${match.entryId}\u0000${match.term.kind}\u0000${index}`} entry={entry} match={match} onSelect={onSelect} />
        ))}
      </>
    );
  }
  return (
    <li className="screening-card">
      <div className="screening-card-head">
        <Subject entry={entry} />
        <Chip text={SCREENING_COPY.partlyScreenedChip} />
      </div>
      {entry.element.matchedCount > 0 ? null : <p className="screening-reason">{SCREENING_COPY.noMatchAmongCompared}</p>}
      {phrases.length === 0 ? null : <p className="screening-reason">{`${SCREENING_COPY.notComparedLabel} ${phrases.join(', ')}`}</p>}
    </li>
  );
}

function Rows({ entries, chip }: { readonly entries: readonly ScreeningEntry[]; readonly chip: (entry: ScreeningEntry) => string }) {
  return (
    <ul className="screening-rows">
      {entries.map((entry) => (
        <li key={entry.element.key} className="screening-row">
          <Subject entry={entry} />
          <Chip text={chip(entry)} />
        </li>
      ))}
    </ul>
  );
}

function Banner({ title, children, tone = 'neutral' }: { readonly title: string; readonly children?: string; readonly tone?: 'neutral' | 'caution' }) {
  return (
    <section className={`screening-banner screening-banner-${tone}`}>
      <h3 className="screening-banner-title">{title}</h3>
      {children === undefined ? null : <p>{children}</p>}
    </section>
  );
}

/** Frame O: the first cards of a long group, then one row that says how many more there are and opens them; every card stays reachable. */
const PARTLY_SHOWN_FIRST = 2;

function PartlyScreened({ entries, count, onSelect }: { readonly entries: readonly ScreeningEntry[]; readonly count: number | undefined; readonly onSelect: (entry: ScreeningEntry) => void }) {
  const [open, setOpen] = useState(false);
  // a row that hides one card would only cost a click; the row says how many it hides, so with no figure every card is drawn
  const collapsible = count !== undefined && entries.length > PARTLY_SHOWN_FIRST + 1;
  const drawn = collapsible && !open ? entries.slice(0, PARTLY_SHOWN_FIRST) : entries;
  return (
    <section>
      <Heading title={SCREENING_COPY.partlyScreened} count={count === undefined ? undefined : String(count)} note={SCREENING_COPY.partlyScreenedNote} />
      <ul className="screening-cards">
        {drawn.map((entry) => (
          <PartlyCard key={entry.element.key} entry={entry} onSelect={onSelect} />
        ))}
      </ul>
      {collapsible ? (
        <button type="button" className="screening-more" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? SCREENING_COPY.showFewerPartly : SCREENING_COPY.morePartly(entries.length - PARTLY_SHOWN_FIRST)}
        </button>
      ) : null}
    </section>
  );
}

function Results({ view, onSelect }: { readonly view: ScreeningView; readonly onSelect: (entry: ScreeningEntry) => void }) {
  const { counts } = view;
  const reached = counts !== undefined && counts.matchesNotShown.value > 0;
  // the heading counts the possible matches drawn under it, and says so when the run was stopped and the count is a lower bound; a run whose matches all sit under Partly screened has no such section
  const shownMatches = view.matched.reduce((shown, entry) => shown + entry.element.matches.length, 0);
  const anyCard = view.matched.length > 0 || view.partly.some((entry) => entry.element.matches.length > 0);
  const stoppedIn = counts?.stoppedIn;
  return (
    <>
      {view.maskedNow ? <Banner title={SCREENING_COPY.maskingTitle}>{SCREENING_COPY.maskingBody}</Banner> : null}
      <p className="screening-summary">{`${counts === undefined ? '' : `${entitiesText(view.total)} · `}${listsText(view.lists.length)} · ${SCREENING_COPY.noNetwork}${view.stopped ? ` · ${SCREENING_COPY.stopped}` : ''}`}</p>
      {counts === undefined ? <p className="screening-reason">{SCREENING_COPY.readableOnly}</p> : null}
      {view.stopped ? <Banner title={SCREENING_COPY.stoppedTitle} tone="caution">{`${stoppedIn === undefined ? SCREENING_COPY.stoppedEarly : SCREENING_COPY.stoppedIn(stoppedIn)} ${SCREENING_COPY.stoppedBody}`}</Banner> : null}
      {view.nothingScreened === 'no-list' ? <Banner title={SCREENING_COPY.nothingScreenedTitle}>{`${SCREENING_COPY.nothingScreenedNoList} ${SCREENING_COPY.nothingScreenedLoad}`}</Banner> : null}
      {view.nothingScreened === 'all-skipped' ? <Banner title={SCREENING_COPY.nothingScreenedTitle}>{SCREENING_COPY.nothingScreenedAllSkipped}</Banner> : null}
      <ListsUsed lists={view.lists} />
      {shownMatches > 0 ? (
        <section>
          <Heading
            title={SCREENING_COPY.possibleMatches}
            count={counts === undefined ? undefined : `${counts.matches.quality === 'lowerBound' ? '≥ ' : ''}${shownMatches}`}
            note={counts === undefined ? undefined : SCREENING_COPY.capNote(capLabel(counts.matches.quality), counts.matchCap, reached)}
          />
          <ul className="screening-cards">
            {view.matched.flatMap((entry) => entry.element.matches.map((match, index) => <Card key={`${entry.element.key}\u0000${match.listId}\u0000${match.entryId}\u0000${match.term.kind}\u0000${index}`} entry={entry} match={match} onSelect={onSelect} />))}
          </ul>
        </section>
      ) : null}
      {view.partly.length > 0 ? <PartlyScreened entries={view.partly} count={counts?.partlyScreened.value} onSelect={onSelect} /> : null}
      {anyCard ? <p className="screening-rule">{SCREENING_COPY.notAFinding}</p> : null}
      {view.notShown.length > 0 ? (
        <section>
          <Heading title={SCREENING_COPY.notShown} count={counts === undefined ? undefined : entitiesText(view.notShown.length)} note={counts === undefined ? undefined : shownMatches > 0 ? capNote(counts.matchesNotShown.quality) : SCREENING_COPY.capStated(counts.matchCap, reached, counts.matchesNotShown.quality)} />
          <ul className="screening-cards">
            {view.notShown.map((entry) => (
              <li key={entry.element.key} className="screening-card">
                <div className="screening-card-head">
                  <Subject entry={entry} />
                  <Chip text={SCREENING_COPY.possibleMatch} tone="caution" />
                </div>
                <p className="screening-reason">{counts === undefined ? SCREENING_COPY.matchesNotShownUncounted : matchesNotShown(entry.element.matchedCount - entry.element.matches.length, counts.matchesNotShown.quality)}</p>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
      {view.skipped.length > 0 ? (
        <section>
          <Heading title={SCREENING_COPY.skipped} count={counts === undefined ? undefined : String(counts.skipped.value)} note={SCREENING_COPY.notScreened} />
          {view.skipped.some((entry) => entry.element.skipReason === 'unavailable') ? <p className="screening-reason">{SCREENING_COPY.unavailableNote}</p> : null}
          <Rows entries={view.skipped} chip={(entry) => SCREENING_COPY.reasons[entry.element.skipReason ?? 'unavailable']} />
        </section>
      ) : null}
      {view.notReached.length > 0 ? (
        <section>
          <Heading title={SCREENING_COPY.notReached} count={counts === undefined ? undefined : String(counts.notReached.value)} note={SCREENING_COPY.notScreened} />
          <Rows entries={view.notReached} chip={() => SCREENING_COPY.notReachedChip} />
        </section>
      ) : null}
      {/* where no figure is sent, matches may have been left out: "No match" stands only beside a possible match */}
      {view.noMatch > 0 && view.lists.length > 0 && (counts !== undefined || anyCard || view.notShown.length > 0) ? <Heading title={SCREENING_COPY.noMatch} count={counts === undefined ? undefined : String(view.noMatch)} note={SCREENING_COPY.noMatchNote(listsLine(view.lists))} /> : null}
    </>
  );
}

/** The panel is keyed by what a result is read for, so a result is never kept past a change of investigation, screening or masking. */
export function ScreeningPanel({ onClose }: { readonly onClose: () => void }) {
  const state = useClientState();
  const screeningId = useStoreSelector(state.presentation.view, (presentation) => presentation.screeningId);
  const investigationId = useStoreSelector(state.investigation, (investigation) => investigation.id);
  const mask = useSessionMask();
  const openedIn = useRef(investigationId);
  const elsewhere = investigationId !== openedIn.current;
  // a source that was re-pointed or removed: no read of it is sent, so the panel closes instead of waiting for an answer that never comes
  const changed = useStoreSelector(state.investigation, (investigation) => isSourceChanged(investigation.record?.sourceState));
  const leave = elsewhere || changed;
  useEffect(() => {
    if (leave) state.presentation.closeScreening();
  }, [leave, state]);
  if (leave) return null;
  return <ScreeningPanelFor key={`${investigationId ?? ''}\u0000${screeningId ?? ''}\u0000${String(mask)}`} investigationId={investigationId} screeningId={screeningId} mask={mask} onClose={onClose} />;
}

function ScreeningPanelFor({ investigationId, screeningId, mask, onClose }: { readonly investigationId: string | null; readonly screeningId: string | undefined; readonly mask: boolean; readonly onClose: () => void }) {
  const state = useClientState();
  const investigationTitle = useStoreSelector(state.investigation, (investigation) => investigation.record?.title ?? '');
  const graph = useVisibleGraph();
  const profile = useProfileWhenProvided();
  const canvas = useCanvasCommands();
  const request = useScreening(investigationId, screeningId ?? '', mask);
  const title = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    // the page body holds the focus when the control that opened the panel has gone (the Assistant closes as it opens this): that is no opener
    const opener = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    title.current?.focus();
    return () => {
      if (document.activeElement !== document.body && document.activeElement !== null) return;
      const target = opener !== null && opener.isConnected ? opener : document.querySelector<HTMLElement>('main');
      if (target === null) return;
      if (!target.hasAttribute('tabindex') && target.tagName === 'MAIN') target.setAttribute('tabindex', '-1');
      target.focus();
    };
  }, []);

  const nodes = new Map(graph.nodes.map((node) => [elementKey(node.ref), node]));
  const subjectOf = (element: ScreeningElement): ScreeningSubject => {
    const node = nodes.get(element.key);
    const type = element.entityType ?? node?.ref.entityType;
    const typeName = type === undefined ? '' : (profile?.entityTypes.find((entry) => entry.type === type)?.displayName ?? type);
    return { caption: node?.display.title, typeName, drawn: node !== undefined };
  };
  const select = (entry: ScreeningEntry): void => {
    if (!entry.subject.drawn) return;
    state.presentation.select([entry.element.key]);
    canvas?.centerOn(entry.element.key);
  };

  const failure = request.state.phase === 'failed' || request.state.phase === 'ready' ? request.state.failure : undefined;
  const reply = request.state.phase === 'ready' && failure === undefined ? request.state.data : undefined;
  const judged = useKept(state, reply, request.reload);
  const data = judged.content;
  const expired = failure?.code === 'NOT_FOUND';
  const view = data === undefined ? undefined : screeningViewOf(data, subjectOf, mask);
  const announced = expired ? `${SCREENING_COPY.expiredTitle}. ${SCREENING_COPY.expiredBody}` : request.state.phase === 'loading' || request.state.phase === 'idle' ? SCREENING_COPY.loading : '';

  return (
    <div
      className="screening-panel"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        onClose();
      }}
    >
      <header className="screening-head">
        <Magnifier />
        <div className="screening-head-text">
          <h2 id="screening-panel-title" ref={title} tabIndex={-1}>
            {SCREENING_COPY.title}
          </h2>
          <p>{investigationTitle}</p>
        </div>
        <button type="button" className="screening-close" aria-label={SCREENING_COPY.close} onClick={onClose}>
          ×
        </button>
      </header>
      <p className="visually-hidden" role="status" aria-live="polite">
        {announced}
      </p>
      <div className="screening-body">
        {expired ? (
          <section className="screening-banner screening-banner-neutral">
            <h3 className="screening-banner-title">{SCREENING_COPY.expiredTitle}</h3>
            <p>{SCREENING_COPY.expiredBody}</p>
            <p>{SCREENING_COPY.expiredAction}</p>
          </section>
        ) : null}
        {failure !== undefined && !expired ? <FailureBox failure={failure} retry={{ name: SCREENING_COPY.readAgain, run: request.reload }} /> : null}
        {judged.withheld === 'checking' && request.state.phase === 'ready' ? (
          <AfterQuiet>
            <WaitingLine word={SCREENING_COPY.loading} />
          </AfterQuiet>
        ) : null}
        {judged.withheld === 'unchecked' ? <HeldNotice why="unchecked" onRetry={judged.retry} announced /> : null}
        {view === undefined ? null : <Results view={view} onSelect={select} />}
      </div>
      <Foot />
    </div>
  );
}
