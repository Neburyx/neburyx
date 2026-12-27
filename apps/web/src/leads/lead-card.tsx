import { useEffect, useRef, type ReactNode } from 'react';
import { citationName, LEADS_COPY, leadName, onCanvasText, rangeName } from './copy.js';
import { citedElementsText, markerText, type LeadCard, type MarkerGroup } from './lead-model.js';
import { AddButton, AddLine, type AddBlock } from './add-button.js';
import type { AddState } from './use-lead-add.js';

export interface MarkerLabel {
  readonly title?: string;
  readonly type?: string;
}

/** What a card shows of the canvas: how many of its available cited elements are drawn. */
export interface CardCanvas {
  readonly available: number;
  readonly drawn: number;
}

/** One lead: its rank, its title and type, the pattern label where the route gave one, the route's sentence with its markers, the cited elements line, and the add button or the chip. */
export function LeadCardView({
  card,
  canvas,
  counted,
  labelOf,
  addState,
  block,
  onAdd,
  onMarker,
  onRefresh,
  popover,
}: {
  readonly card: LeadCard;
  readonly canvas: CardCanvas;
  /** Whether the card says how many elements it cites: not where a type is restricted. */
  readonly counted: boolean;
  readonly labelOf: (number: number) => MarkerLabel;
  readonly addState: AddState | undefined;
  readonly block: AddBlock | undefined;
  readonly onAdd: () => void;
  readonly onMarker: (group: MarkerGroup, marker: HTMLButtonElement) => void;
  readonly onRefresh: () => void;
  readonly popover: ReactNode;
}) {
  const { heading } = card;
  const noneAvailable = card.listed > 0 && card.unavailable === card.listed;
  const title = heading.available ? heading.title : LEADS_COPY.notAvailable;
  const allDrawn = canvas.available > 0 && canvas.drawn === canvas.available;
  const partly = canvas.drawn > 0 && !allDrawn;
  const self = useRef<HTMLElement>(null);
  const before = useRef(addState);
  useEffect(() => {
    const was = before.current;
    before.current = addState;
    if (was === 'adding' && addState === 'added' && allDrawn && document.activeElement === document.body) self.current?.focus();
  }, [allDrawn, addState]);
  const markerLabel = (group: MarkerGroup): string => {
    if (group.first !== group.last) return rangeName(group.first, group.last);
    const label = labelOf(group.first);
    return citationName(group.first, group.available ? (label.title ?? LEADS_COPY.notAvailable) : undefined, group.available ? label.type : undefined);
  };
  return (
    <article ref={self} tabIndex={-1} className="lead-card" aria-label={leadName(card.rank, title, heading.type)}>
      <div className="lead-heading">
        <span className="lead-rank" aria-hidden="true">
          {card.rank}
        </span>
        <div className="lead-titles">
          <span className={heading.available ? 'lead-title' : 'lead-title lead-title-gone'}>{title}</span>
          {noneAvailable ? <span className="lead-type">{LEADS_COPY.noElement}</span> : heading.type === undefined ? null : <span className="lead-type">{heading.type}</span>}
        </div>
        {noneAvailable ? null : allDrawn ? (
          <span className="lead-chip lead-chip-on">{LEADS_COPY.onCanvas}</span>
        ) : (
          <AddButton label={LEADS_COPY.addToCanvas} state={addState} block={block} onAdd={onAdd} />
        )}
      </div>
      {card.reason.label === undefined ? null : <p className="lead-quiet">{`${LEADS_COPY.pattern} · ${card.reason.label}`}</p>}
      <div className="lead-reason">
        <span className="lead-bullet" aria-hidden="true">
          •
        </span>
        <p>
          {card.reason.text}
          {card.markers.map((group) => (
            <span key={group.first}>
              {' '}
              <button
                type="button"
                className={group.available ? 'lead-marker' : 'lead-marker lead-marker-gone'}
                aria-label={markerLabel(group)}
                onClick={(event) => onMarker(group, event.currentTarget)}
              >
                {markerText(group)}
              </button>
            </span>
          ))}
        </p>
      </div>
      {counted ? (
        <div className="lead-counts">
          <p>{citedElementsText(card.listed, card.unavailable)}</p>
          {partly ? <p>{onCanvasText(canvas.drawn, canvas.available)}</p> : null}
        </div>
      ) : null}
      <AddLine state={addState} />
      {block === 'out-of-date' && !noneAvailable && !allDrawn ? (
        <p className="lead-quiet">
          {LEADS_COPY.readBeforeChange}{' '}
          <button type="button" className="lead-link" onClick={onRefresh}>
            {LEADS_COPY.refresh}
          </button>
        </p>
      ) : null}
      {popover}
    </article>
  );
}
