import { useCallback, useMemo, useRef, useState } from 'react';
import { useRestricted } from '../access/held-access.js';
import { HeldNotice } from '../access/held-notice.js';
import { citedUnder } from '../access/refs-held.js';
import { AGENT_COPY, FOUND_NOTHING_WORDS } from '../agent-run/copy.js';
import type { RunViewEntryProps } from '../agent-run/run-view-entries.js';
import { useClientState, useVisibleGraph } from '../state/context.js';
import { isReadOnlyStatus, isSourceChanged } from '../state/investigation-state.js';
import { edgeKey, elementKey } from '../state/keys.js';
import { drawnKeys } from '../state/loaded-graph.js';
import { useStoreSelector } from '../state/store.js';
import type { AddBlock } from './add-button.js';
import { ElementCard, GoneCard, RangeCard, type RangeRow } from './citation-cards.js';
import { FAILURE_WORDS, LEADS_COPY, showMoreText, TRY_AGAIN } from './copy.js';
import { LeadCardView, type MarkerLabel } from './lead-card.js';
import { headingOf, leadCardsOf, type DisplayEntry, type LeadCard, type LeadsDisplay, type MarkerGroup } from './lead-model.js';
import type { LeadsDrawn, LeadsTarget } from './leads-read.js';
import { useLeadAdd, type LeadAdd } from './use-lead-add.js';
import { useTypeNameOf } from './use-type-name.js';
import { LiveStatus, NO_MESSAGE, type LiveMessage } from './live-status.js';
import { useLeads } from './use-leads.js';
import { useQuiet } from '../waiting.js';

const SHOWN_FIRST = 3;

const canvasKeyOfEntry = (entry: DisplayEntry): string => (entry.kind === 'node' ? elementKey(entry.node.ref) : edgeKey(entry.edge.ref));

/** What is open over the leads, and the marker the focus goes back to when it closes. */
type Open =
  | { readonly kind: 'element'; readonly rank: number; readonly reference: string; readonly canvasKey: string; readonly marker: HTMLElement }
  | { readonly kind: 'range'; readonly rank: number; readonly group: MarkerGroup; readonly marker: HTMLElement }
  | { readonly kind: 'gone'; readonly rank: number; readonly marker: HTMLElement };

function LeadsLoading() {
  return (
    <div className="leads" aria-busy="true">
      <p className="visually-hidden" role="status">
        {LEADS_COPY.loading}
      </p>
      {[0, 1, 2].map((index) => (
        <div key={index} className="lead-card lead-card-loading" aria-hidden="true">
          <div className="lead-heading">
            <span className="lead-bar lead-bar-rank" />
            <span className="lead-titles">
              <span className="lead-bar lead-bar-title" />
              <span className="lead-bar lead-bar-type" />
            </span>
          </div>
          <span className="lead-bar lead-bar-long" />
          <span className="lead-bar lead-bar-mid" />
        </div>
      ))}
    </div>
  );
}

function LeadsFailure({ kind, retry }: { readonly kind: keyof typeof FAILURE_WORDS; readonly retry: () => void }) {
  const words = FAILURE_WORDS[kind];
  return (
    <div className="leads leads-message" role="alert">
      <p className="agent-headline">{words.headline}</p>
      <p className="agent-sentence">{words.sentence}</p>
      {words.retry ? (
        <div className="agent-actions">
          <button type="button" className="secondary" onClick={retry}>
            {TRY_AGAIN}
          </button>
        </div>
      ) : null}
    </div>
  );
}

/** A finished run whose result has no lead: the answer in the run panel's own words, never a clean result, and the Checked list where it is offered. */
function FoundNothing({ offered, open }: Pick<RunViewEntryProps, 'offered' | 'open'>) {
  return (
    <div className="leads leads-message">
      <p className="agent-headline">{FOUND_NOTHING_WORDS.headline}</p>
      <p className="agent-sentence">{FOUND_NOTHING_WORDS.sentence}</p>
      {open !== undefined && offered?.includes('checked-list') === true ? (
        <div className="agent-actions">
          <button type="button" className="secondary" onClick={() => open('checked-list')}>
            {AGENT_COPY.checkedList}
          </button>
        </div>
      ) : null}
    </div>
  );
}

function LeadsList({ answer, target: asked, retry, adds }: { readonly answer: Extract<LeadsDrawn, { kind: 'ready' }>; readonly target: LeadsTarget; readonly retry: () => void; readonly adds: LeadAdd }) {
  const state = useClientState();
  // what the citations are read and added under: what this result was made under
  const made = useMemo(() => citedUnder(answer.sourceId, answer.result), [answer.sourceId, answer.result]);
  const target = useMemo(() => ({ ...asked, made }), [asked, made]);
  const record = useStoreSelector(state.investigation, (investigation) => investigation.record);
  const visible = useVisibleGraph();
  const drawn = useMemo(() => drawnKeys(visible), [visible]);
  const { states, add } = adds;
  const restricted = useRestricted(state, answer.sourceId);
  const [expanded, setExpanded] = useState(false);
  const [open, setOpenState] = useState<Open | undefined>(undefined);
  const opened = useRef<Open | undefined>(undefined);
  const setOpen = (next: Open | undefined): void => {
    opened.current = next;
    setOpenState(next);
  };
  const [note, setNote] = useState<LiveMessage>(NO_MESSAGE);
  const display: LeadsDisplay = answer.display;
  const typeNameOf = useTypeNameOf();
  const cards = useMemo(() => leadCardsOf(answer.result.leads, display, typeNameOf), [answer.result.leads, display, typeNameOf]);
  const block: AddBlock | undefined = record !== null && isReadOnlyStatus(record.status) ? 'closed' : record !== null && isSourceChanged(record.sourceState) ? 'out-of-date' : undefined;

  const close = useCallback(() => {
    const marker = opened.current?.marker;
    opened.current = undefined;
    setOpenState(undefined);
    marker?.focus();
  }, []);

  const labelsOf =
    (card: LeadCard) =>
    (number: number): MarkerLabel => {
      const citation = card.citations.find((each) => each.number === number);
      const entry = citation === undefined ? undefined : display.get(citation.reference);
      if (entry === undefined) return {};
      const heading = headingOf('', entry, typeNameOf);
      return heading.available ? { title: heading.title, type: heading.type } : {};
    };

  const select = (keys: readonly string[]): void => {
    state.presentation.select(keys);
    setNote((current) => ({ text: LEADS_COPY.selected, serial: current.serial + 1 }));
  };

  const pressMarker = (card: LeadCard, group: MarkerGroup, marker: HTMLElement): void => {
    if (opened.current?.marker === marker) {
      close();
      return;
    }
    if (!group.available) {
      setOpen({ kind: 'gone', rank: card.rank, marker });
      return;
    }
    const keys = group.references.flatMap((reference) => {
      const entry = display.get(reference);
      return entry === undefined ? [] : [canvasKeyOfEntry(entry)];
    });
    if (keys.length > 0 && keys.every((key) => drawn.has(key))) {
      setOpen(undefined);
      select(keys);
      return;
    }
    const [reference] = group.references;
    const [canvasKey] = keys;
    if (group.first === group.last && reference !== undefined && canvasKey !== undefined) setOpen({ kind: 'element', rank: card.rank, reference, canvasKey, marker });
    else setOpen({ kind: 'range', rank: card.rank, group, marker });
  };

  const rangeRowsOf = (card: LeadCard, group: MarkerGroup): RangeRow[] =>
    card.citations
      .filter((citation) => citation.number >= group.first && citation.number <= group.last)
      .flatMap((citation) => {
        const entry = display.get(citation.reference);
        return entry === undefined ? [] : [{ citation, entry, canvasKey: canvasKeyOfEntry(entry) }];
      });

  const popoverOf = (card: LeadCard) => {
    if (open === undefined || open.rank !== card.rank) return null;
    if (open.kind === 'gone') return <GoneCard onClose={close} anchor={open.marker} />;
    if (open.kind === 'element') {
      const id = `element:${open.reference}`;
      return (
        <ElementCard
          key={open.reference}
          anchor={open.marker}
          target={target}
          reference={open.reference}
          canvasKey={open.canvasKey}
          drawn={drawn}
          addState={states.get(id)}
          block={block}
          onAdd={() => add(id, [open.reference], target.made)}
          onSelect={() => select([open.canvasKey])}
          onClose={close}
        />
      );
    }
    const rows = rangeRowsOf(card, open.group);
    const id = `range:${card.rank}:${open.group.first}`;
    return (
      <RangeCard
        anchor={open.marker}
        first={open.group.first}
        last={open.group.last}
        rows={rows}
        drawn={drawn}
        addState={states.get(id)}
        block={block}
        onAdd={() =>
          add(
            id,
            rows.filter((row) => !drawn.has(row.canvasKey)).map((row) => row.citation.reference),
            target.made,
          )
        }
        onOpen={(row) => setOpen({ kind: 'element', rank: card.rank, reference: row.citation.reference, canvasKey: row.canvasKey, marker: open.marker })}
        onClose={close}
      />
    );
  };

  // where a type is restricted no figure of the result is said: every lead is listed, with nothing about how many
  const shown = expanded || restricted ? cards : cards.slice(0, SHOWN_FIRST);
  const hidden = restricted ? 0 : cards.length - SHOWN_FIRST;
  const notShown = answer.result.leadsNotShown !== undefined;
  return (
    <div className="leads">
      <ol className="lead-list" aria-label={LEADS_COPY.listName}>
        {shown.map((card) => {
          const available = card.citations.flatMap((citation) => {
            const entry = display.get(citation.reference);
            return entry === undefined ? [] : [canvasKeyOfEntry(entry)];
          });
          const unique = [...new Set(available)];
          const id = `lead:${card.rank}`;
          return (
            <li key={card.rank}>
              <LeadCardView
                card={card}
                counted={!restricted}
                canvas={{ available: unique.length, drawn: unique.filter((key) => drawn.has(key)).length }}
                labelOf={labelsOf(card)}
                addState={states.get(id)}
                block={block}
                onAdd={() =>
                  add(
                    id,
                    card.citations.filter((citation) => citation.available).map((citation) => citation.reference),
                    target.made,
                  )
                }
                onMarker={(group, marker) => pressMarker(card, group, marker)}
                onRefresh={retry}
                popover={popoverOf(card)}
              />
            </li>
          );
        })}
      </ol>
      {hidden > 0 ? (
        <button
          type="button"
          className="lead-link lead-more"
          aria-expanded={expanded}
          onClick={() => {
            if (expanded && open !== undefined && cards.findIndex((card) => card.rank === open.rank) >= SHOWN_FIRST) setOpen(undefined);
            setExpanded(!expanded);
          }}
        >
          {expanded ? LEADS_COPY.showFewer : showMoreText(hidden)}
        </button>
      ) : null}
      {notShown ? <p className="lead-quiet">{LEADS_COPY.notShown}</p> : null}
      <LiveStatus message={note} />
    </div>
  );
}

/** The Leads tab of an ended run: the leads as the viewer may read them now, each with its add, and the elements they cite one press away. */
export function LeadsBody(props: RunViewEntryProps) {
  return <LeadsOfRun key={JSON.stringify([props.investigationId, props.runId])} {...props} />;
}

function LeadsOfRun({ investigationId, runId, mask, offered, open }: RunViewEntryProps) {
  const { state: leads, retry, held, checking } = useLeads({ investigationId, runId, mask });
  const quiet = useQuiet(checking);
  const adds = useLeadAdd({ investigationId, runId });
  const content =
    held !== undefined ? (
      <HeldNotice why="unchecked" onRetry={held} announced />
    ) : quiet ? null : leads.kind === 'loading' ? (
      <LeadsLoading />
    ) : leads.kind !== 'ready' ? (
      <LeadsFailure kind={leads.kind} retry={retry} />
    ) : leads.result.leads.length === 0 ? (
      <FoundNothing offered={offered} open={open} />
    ) : (
      <LeadsList answer={leads} target={{ investigationId, runId, sourceId: leads.sourceId, mask }} retry={retry} adds={adds} />
    );
  return (
    <>
      {content}
      <LiveStatus message={adds.announcement} />
    </>
  );
}

/** The foot of the Leads tab: what an add does, or, on a closed or archived investigation, that the leads are read only. */
export function LeadsFoot() {
  const record = useStoreSelector(useClientState().investigation, (investigation) => investigation.record);
  return <p className="agent-note">{record !== null && isReadOnlyStatus(record.status) ? LEADS_COPY.closedFooter : LEADS_COPY.footer}</p>;
}
