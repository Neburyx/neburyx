import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import type { GraphProperty } from '@neburyx/contracts';
import { useApiClient } from '../api/client-context.js';
import { useClientState } from '../state/context.js';
import { useProfileWhenProvided } from '../canvas/profile-context.js';
import { propertyText } from '../inspector/property-text.js';
import { NO_KEY_PROPERTIES, UNAVAILABLE } from '../inspector/copy.js';
import { addSomeText, LEADS_COPY, notOnCanvasText, rangeTitle } from './copy.js';
import { headingOf, type Citation, type DisplayEntry } from './lead-model.js';
import { readElement, type ElementAnswer, type LeadsTarget } from './leads-read.js';
import { AddButton, AddLine, type AddBlock } from './add-button.js';
import { useTypeNameOf } from './use-type-name.js';
import type { AddState } from './use-lead-add.js';

/** A card over the leads, closed by Escape, by its close button or by a press outside it; the focus goes into it when it opens and back to its marker when it closes. */
function CitationPopover({
  label,
  onClose,
  children,
  busy,
  anchor,
}: {
  readonly label: string;
  readonly onClose: () => void;
  readonly children: ReactNode;
  readonly busy?: boolean;
  readonly anchor?: HTMLElement | undefined;
}) {
  const self = useRef<HTMLDivElement>(null);
  useEffect(() => {
    self.current?.focus();
    const outside = (event: MouseEvent): void => {
      if (self.current !== null && event.target instanceof Node && !self.current.contains(event.target) && anchor?.contains(event.target) !== true) onClose();
    };
    document.addEventListener('mousedown', outside);
    return () => document.removeEventListener('mousedown', outside);
  }, [onClose, anchor]);
  return (
    <div
      ref={self}
      role="dialog"
      aria-label={label}
      aria-busy={busy === true ? 'true' : undefined}
      tabIndex={-1}
      className="lead-pop"
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return;
        event.stopPropagation();
        onClose();
      }}
    >
      {children}
    </div>
  );
}

function PopHeading({ title, type, onClose, mono = true }: { readonly title: string; readonly type?: string | undefined; readonly onClose: () => void; readonly mono?: boolean }) {
  return (
    <div className="lead-pop-heading">
      <div className="lead-titles">
        <span className={mono ? 'lead-title' : 'lead-pop-title'}>{title}</span>
        {type === undefined ? null : <span className="lead-type">{type}</span>}
      </div>
      <button type="button" className="lead-pop-close" aria-label={LEADS_COPY.close} onClick={onClose}>
        <span className="icon icon-clear" aria-hidden="true" />
      </button>
    </div>
  );
}

/** The card of a citation whose element is not available: the same words for a missing and a withheld element, and nothing to press but close. */
export function GoneCard({ onClose, anchor }: { readonly onClose: () => void; readonly anchor?: HTMLElement | undefined }) {
  return (
    <CitationPopover label={LEADS_COPY.notAvailable} onClose={onClose} anchor={anchor}>
      <PopHeading title={LEADS_COPY.notAvailable} onClose={onClose} mono={false} />
      <p className="lead-pop-line">{LEADS_COPY.elementNotAvailable}</p>
      <p className="lead-quiet">{LEADS_COPY.nothingChanged}</p>
    </CitationPopover>
  );
}

interface PropertyRow {
  readonly key: string;
  readonly text: string;
  readonly masked: boolean;
}

function rowsOf(properties: readonly GraphProperty[], keys: readonly string[] | undefined): PropertyRow[] {
  if (keys === undefined) return properties.map((property) => ({ key: property.key, text: propertyText(property), masked: property.masked }));
  return keys.map((key) => {
    const property = properties.find((candidate) => candidate.key === key);
    return { key, text: property === undefined ? UNAVAILABLE : propertyText(property), masked: property?.masked === true };
  });
}

/** The properties a card shows: the key properties of an entity's type as the source profile names them, or the properties of a relationship as the read returned them. */
function useRowsOf(entry: DisplayEntry): PropertyRow[] {
  const profile = useProfileWhenProvided();
  if (entry.kind === 'edge') return rowsOf(entry.edge.properties, undefined);
  const type = profile?.entityTypes.find((candidate) => candidate.type === entry.node.ref.entityType);
  return rowsOf(entry.node.properties, type?.keyProperties ?? []);
}

function ElementBody({
  entry,
  drawn,
  addState,
  block,
  onAdd,
  onSelect,
  onClose,
}: {
  readonly entry: DisplayEntry;
  readonly drawn: boolean;
  readonly addState: AddState | undefined;
  readonly block: AddBlock | undefined;
  readonly onAdd: () => void;
  readonly onSelect: () => void;
  readonly onClose: () => void;
}) {
  const heading = headingOf('', entry, useTypeNameOf());
  const rows = useRowsOf(entry);
  const title = heading.available ? heading.title : LEADS_COPY.notAvailable;
  const selectLink = useRef<HTMLButtonElement>(null);
  const before = useRef(addState);
  useEffect(() => {
    const was = before.current;
    before.current = addState;
    if (was === 'adding' && addState === 'added' && drawn && document.activeElement === document.body) selectLink.current?.focus();
  }, [drawn, addState]);
  const masked = (heading.available && heading.masked) || rows.some((row) => row.masked);
  return (
    <>
      <PopHeading title={title} type={heading.type} onClose={onClose} />
      <span className={drawn ? 'lead-chip lead-chip-on' : 'lead-chip lead-chip-off'}>{drawn ? LEADS_COPY.onCanvas : LEADS_COPY.notOnCanvas}</span>
      {rows.length === 0 ? (
        <p className="lead-quiet">{NO_KEY_PROPERTIES}</p>
      ) : (
        <dl className="lead-props">
          {rows.map((row) => (
            <div key={row.key} className="lead-prop">
              <dt>{row.key}</dt>
              <dd>{row.text}</dd>
            </div>
          ))}
        </dl>
      )}
      {masked ? <p className="lead-quiet">{LEADS_COPY.maskedOnly}</p> : null}
      {drawn ? (
        <div className="lead-pop-actions">
          <button ref={selectLink} type="button" className="lead-link" onClick={onSelect}>
            {LEADS_COPY.selectOnCanvas}
          </button>
        </div>
      ) : (
        <>
          <p className="lead-quiet">{LEADS_COPY.readOnly}</p>
          <AddLine state={addState} />
          <div className="lead-pop-actions">
            <AddButton label={LEADS_COPY.addToCanvas} state={addState} block={block} onAdd={onAdd} />
          </div>
        </>
      )}
    </>
  );
}

/** The read-only card of one cited element: read again through the gate under the viewer's mask each time it opens; opening it changes nothing on the canvas. */
export function ElementCard({
  target,
  reference,
  canvasKey,
  drawn,
  addState,
  block,
  onAdd,
  onSelect,
  onClose,
  anchor,
}: {
  readonly anchor?: HTMLElement | undefined;
  readonly target: LeadsTarget;
  readonly reference: string;
  readonly canvasKey: string;
  readonly drawn: ReadonlySet<string>;
  readonly addState: AddState | undefined;
  readonly block: AddBlock | undefined;
  readonly onAdd: () => void;
  readonly onSelect: () => void;
  readonly onClose: () => void;
}) {
  const client = useApiClient();
  const state = useClientState();
  const typeNameOf = useTypeNameOf();
  const [answer, setAnswer] = useState<ElementAnswer | undefined>(undefined);
  const { investigationId, runId, sourceId, mask, made } = target;
  useEffect(() => {
    let current = true;
    setAnswer(undefined);
    void readElement(state, client, { investigationId, runId, sourceId, mask, ...(made === undefined ? {} : { made }) }, reference).then(
      (read) => {
        if (current) setAnswer(read);
      },
      () => {
        if (current) setAnswer({ kind: 'failed' });
      },
    );
    return () => {
      current = false;
    };
  }, [client, state, investigationId, runId, sourceId, mask, made, reference]);

  if (answer?.kind === 'gone' || answer?.kind === 'failed') return <GoneCard onClose={onClose} anchor={anchor} />;
  if (answer === undefined)
    return (
      <CitationPopover label={LEADS_COPY.reading} onClose={onClose} busy anchor={anchor}>
        <PopHeading title={LEADS_COPY.reading} onClose={onClose} mono={false} />
        <div className="lead-pop-bars" aria-hidden="true">
          <span className="lead-bar lead-bar-long" />
          <span className="lead-bar lead-bar-mid" />
          <span className="lead-bar lead-bar-short" />
        </div>
        <p className="lead-quiet" role="status">
          {LEADS_COPY.readingElement}
        </p>
      </CitationPopover>
    );
  const heading = headingOf('', answer.entry, typeNameOf);
  return (
    <CitationPopover label={heading.available ? heading.title : LEADS_COPY.notAvailable} onClose={onClose} anchor={anchor}>
      <ElementBody entry={answer.entry} drawn={drawn.has(canvasKey)} addState={addState} block={block} onAdd={onAdd} onSelect={onSelect} onClose={onClose} />
    </CitationPopover>
  );
}

export interface RangeRow {
  readonly citation: Citation;
  readonly entry: DisplayEntry;
  readonly canvasKey: string;
}

/** The card of a range of citations: a row for each element with its place on the canvas, a press on an element not drawn reads it, and the button adds the ones not drawn. */
export function RangeCard({
  first,
  last,
  rows,
  drawn,
  addState,
  block,
  onAdd,
  onOpen,
  onClose,
  anchor,
}: {
  readonly anchor?: HTMLElement | undefined;
  readonly first: number;
  readonly last: number;
  readonly rows: readonly RangeRow[];
  readonly drawn: ReadonlySet<string>;
  readonly addState: AddState | undefined;
  readonly block: AddBlock | undefined;
  readonly onAdd: () => void;
  readonly onOpen: (row: RangeRow) => void;
  readonly onClose: () => void;
}) {
  const typeNameOf = useTypeNameOf();
  const undrawn = rows.filter((row) => !drawn.has(row.canvasKey)).length;
  const title = rangeTitle(first, last);
  const listId = useId();
  return (
    <CitationPopover label={title} onClose={onClose} anchor={anchor}>
      <PopHeading title={title} onClose={onClose} mono={false} />
      <p className="lead-quiet">{notOnCanvasText(undrawn)}</p>
      <ul className="lead-range-rows" aria-labelledby={listId}>
        {rows.map((row) => {
          const heading = headingOf('', row.entry, typeNameOf);
          const name = heading.available ? heading.title : LEADS_COPY.notAvailable;
          const on = drawn.has(row.canvasKey);
          const titles = (
            <span className="lead-titles">
              <span className="lead-title">{name}</span>
              {heading.type === undefined ? null : <span className="lead-type">{heading.type}</span>}
            </span>
          );
          return (
            <li key={row.citation.number} className="lead-range-row">
              {on ? (
                <>
                  {titles}
                  <span className="lead-chip lead-chip-on">{LEADS_COPY.onCanvas}</span>
                </>
              ) : (
                <button type="button" className="lead-range-open" onClick={() => onOpen(row)}>
                  {titles}
                </button>
              )}
            </li>
          );
        })}
      </ul>
      <p id={listId} className="lead-quiet">
        {LEADS_COPY.pressToRead}
      </p>
      <AddLine state={addState} />
      {undrawn === 0 ? null : (
        <div className="lead-pop-actions">
          <AddButton label={addSomeText(undrawn)} state={addState} block={block} onAdd={onAdd} />
        </div>
      )}
    </CitationPopover>
  );
}
