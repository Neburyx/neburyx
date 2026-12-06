import { useContext, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { TABLE_COPY } from './copy.js';
import { CutMark } from './cut-mark.js';
import type { CellValue } from './row-model.js';
import { TableCommandsContext } from './table-commands.js';
import { followScroll, tipPlaceUnder, type TipPlace } from './tip-place.js';

/** How far a tip stands below the link under the pointer, and below the ring of a focused cell. */
const BELOW_LINK = 4;
const BELOW_CELL = 1;

/** What a link of a row does: show an entity in the Entities tab, or narrow the Relationships tab to it. */
type LinkStep = 'open' | 'drill';

interface Props {
  readonly value: CellValue;
  readonly item: string;
  readonly step: LinkStep;
  readonly tip: string;
}

/**
 * An entity's name that leads somewhere. The cell holds the focus, so the tip answers to the cell's focus and Enter on the cell follows the link; the table reads the link from the click.
 * Drawn as plain text where the table has no way to follow it.
 */
export function NameLink({ value, item, step, tip }: Props) {
  const follows = useContext(TableCommandsContext) !== undefined;
  const self = useRef<HTMLSpanElement>(null);
  const [place, setPlace] = useState<TipPlace | undefined>(undefined);
  const tipId = useId();
  const show = (under: Element | null): void => setPlace(self.current === null || under === null ? undefined : tipPlaceUnder(self.current, under, under === self.current ? BELOW_LINK : BELOW_CELL));
  const shown = place !== undefined;
  useEffect(() => {
    const cell = self.current?.closest<HTMLElement>('[data-column]');
    if (!cell) return undefined;
    const focused = (event: FocusEvent): void => {
      if (event.target === cell) show(cell);
    };
    const left = (): void => setPlace(undefined);
    cell.addEventListener('focus', focused);
    cell.addEventListener('blur', left);
    return () => {
      cell.removeEventListener('focus', focused);
      cell.removeEventListener('blur', left);
    };
  }, [follows]);
  useEffect(() => {
    if (!shown) return undefined;
    // Escape takes the tip away first, and only a second one reaches the table
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape') return;
      event.stopPropagation();
      setPlace(undefined);
    };
    const cell = self.current?.closest<HTMLElement>('[data-column]');
    cell?.addEventListener('keydown', dismiss);
    const unfollow = followScroll(() => {
      const link = self.current;
      const under = link === null ? null : document.activeElement === cell ? cell : link;
      show(under);
    });
    return () => {
      cell?.removeEventListener('keydown', dismiss);
      unfollow();
    };
  }, [shown]);
  const chip = value.masked ? <span className="table-chip">{TABLE_COPY.masked}</span> : value.cut === undefined ? null : <CutMark cut={value.cut} />;
  if (!follows) {
    return (
      <>
        <span className="table-value">{value.text}</span>
        {chip}
      </>
    );
  }
  return (
    <>
      <span
        ref={self}
        role="link"
        tabIndex={-1}
        className="table-value table-link"
        data-link={item}
        data-step={step}
        aria-describedby={place === undefined ? undefined : tipId}
        onMouseEnter={(event) => show(event.currentTarget)}
        onMouseLeave={() => setPlace(undefined)}
      >
        {value.text}
      </span>
      {chip}
      {place === undefined
        ? null
        : createPortal(
            <span id={tipId} role="tooltip" className="table-link-tip" style={{ left: place.left, top: place.top }}>
              {tip}
            </span>,
            place.host,
          )}
    </>
  );
}
