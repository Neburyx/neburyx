import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { SortDirection } from '../state/presentation-state.js';
import { TABLE_COPY } from './copy.js';
import { FilterFunnel } from './filter-popovers.js';
import { UiIcon } from '../shell/ui-icon.js';

const MARKS: Readonly<Record<SortDirection, string>> = { ascending: '↑', descending: '↓' };

/** A heading that sorts its column: the direction it is sorted in, if any, and what a press does. */
interface HeadingSort {
  readonly direction: SortDirection | undefined;
  readonly onSort: () => void;
}

interface Place {
  readonly host: HTMLElement;
  /** From the left of the canvas column, or, for a right-aligned number column, from its right. */
  readonly left?: number;
  readonly right?: number;
  readonly bottom: number;
}

/** Where the tip stands: over the heading, in the canvas column, since the drawer cuts off what reaches past its top; at the edge of `edge`, the heading or its label. */
function placeOf(heading: HTMLElement, edge: HTMLElement, atRight: boolean): Place | undefined {
  const host = heading.closest<HTMLElement>('.canvas-column');
  if (host === null) return undefined;
  const box = edge.getBoundingClientRect();
  // the tip stands its gap above the heading row, which begins a pixel above the heading's own box
  const row = heading.closest<HTMLElement>('[role="row"]')?.getBoundingClientRect() ?? box;
  const frame = host.getBoundingClientRect();
  const bottom = frame.bottom - row.top;
  return atRight ? { host, right: frame.right - box.right, bottom } : { host, left: box.left - frame.left, bottom };
}

/** A heading's funnel: whether its filter narrows, whether its popover is open, and what a press does. */
interface HeadingFunnel {
  /** The column's name, in the funnel's own. */
  readonly name: string;
  readonly active: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
}

/** The tip a heading shows on hover and focus: the column's own sentence, marked with the info icon, or the full label when the label is cut. */
type Tip = { readonly kind: 'note'; readonly text: string } | { readonly kind: 'label'; readonly text: string };

interface Props {
  readonly tip: string | undefined;
  readonly className: string;
  readonly label: string | undefined;
  readonly heading: number;
  readonly colIndex: number;
  readonly tabIndex: 0 | -1;
  readonly onFocus: () => void;
  /** Absent for a column that does not sort. */
  readonly sort?: HeadingSort | undefined;
  /** The column offers no sort because of a masked value, and says so. */
  readonly masked?: boolean | undefined;
  /** Absent for a column that offers no filter. */
  readonly funnel?: HeadingFunnel | undefined;
  /** The column's ID, by which its popover finds the funnel. */
  readonly column: string;
  readonly children: ReactNode;
}

/**
 * A column heading of the table; one with a tip marks it with the info icon and shows it on hover and on keyboard focus. A sortable heading's label is a button followed by its mark: the
 * direction while sorted, "↕" on hover and focus otherwise. A label cut to make room for the mark shows itself in full in a tip.
 */
export function Heading({ tip, className, label, heading, colIndex, tabIndex, onFocus, sort, masked = false, funnel, column, children }: Props) {
  const [shownTip, setShownTip] = useState<{ readonly tip: Tip; readonly place: Place } | undefined>(undefined);
  const tipId = useId();
  const labelId = useId();
  const maskedId = useId();
  // a heading with a funnel is named by its label (and "masked"), not by its funnel's own name too
  const labelledBy = funnel === undefined || label !== undefined ? undefined : masked && sort === undefined ? `${labelId} ${maskedId}` : labelId;
  const self = useRef<HTMLSpanElement>(null);
  const labelBox = useRef<HTMLSpanElement>(null);
  const atRight = className.includes('table-cell-number');
  const tipOf = (): Tip | undefined => {
    if (tip !== undefined) return { kind: 'note', text: tip };
    const box = labelBox.current;
    return box !== null && box.scrollWidth > box.clientWidth ? { kind: 'label', text: label ?? box.textContent } : undefined;
  };
  const show = (target: HTMLElement): void => {
    // the open popover stands where the tip would
    if (funnel?.open === true) return;
    const next = tipOf();
    // a cut label's tip stands at the label's edge, the column's own sentence where the heading begins
    const label = next?.kind === 'label' ? labelBox.current : null;
    const place = next === undefined ? undefined : placeOf(target, label ?? target, label !== null && atRight);
    setShownTip(next === undefined || place === undefined ? undefined : { tip: next, place });
  };
  const hide = (): void => setShownTip(undefined);
  // a scroll of the drawer, sideways or down, moves the heading, also the one the browser makes to show it when focused, so the tip follows it
  const shown = shownTip !== undefined;
  useEffect(() => {
    if (!shown) return undefined;
    const follow = (): void => {
      const target = self.current;
      if (target === null) setShownTip(undefined);
      else show(target);
    };
    document.addEventListener('scroll', follow, true);
    return () => document.removeEventListener('scroll', follow, true);
  });
  const note = tip === undefined ? null : <UiIcon name="info" className="ui-icon-note" />;
  return (
    <span
      ref={self}
      role="columnheader"
      className={funnel === undefined ? className : `${className} table-heading-filtered`}
      aria-label={label}
      aria-labelledby={labelledBy}
      aria-colindex={colIndex}
      aria-sort={sort?.direction}
      aria-describedby={shownTip === undefined ? undefined : tipId}
      data-heading={heading}
      data-column-id={column}
      tabIndex={tabIndex}
      onFocus={(event) => {
        onFocus();
        if (!isFunnel(event.target)) show(event.currentTarget);
        else hide();
      }}
      onBlur={hide}
      onMouseEnter={(event) => show(event.currentTarget)}
      onMouseLeave={hide}
      onKeyDown={(event) => {
        // a modifier adds nothing: one column is sorted at a time
        if (sort !== undefined && event.target === event.currentTarget && (event.key === 'Enter' || event.key === ' ')) {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) sort.onSort();
          return;
        }
        if (event.key === 'Escape' && shownTip !== undefined) {
          event.stopPropagation();
          hide();
        }
      }}
    >
      {funnel === undefined || !atRight ? null : <FilterFunnel id={column} column={funnel.name} active={funnel.active} open={funnel.open} onToggle={funnel.onToggle} />}
      {sort === undefined && masked ? (
        // the label gives up room before the word, which is never cut
        <span className="table-heading-masked-line">
          <span id={labelId} className="table-sort-label" ref={labelBox}>
            {children}
            {note}
          </span>
          <span id={maskedId} className="table-heading-masked">{TABLE_COPY.masked}</span>
        </span>
      ) : sort === undefined ? (
        <span id={labelId}>
          {children}
          {note}
        </span>
      ) : (
        <button
          type="button"
          tabIndex={-1}
          className="table-sort"
          data-sorted={sort.direction}
          onKeyDown={(event) => {
            // a held key repeats the button's click; one sort for each press
            if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault();
          }}
          onClick={() => {
            // a press puts the focus in the heading, the grid's place: the button takes it from the pointer itself, with no keyboard ring, and a click without one gives it to the heading
            if (self.current?.contains(document.activeElement) !== true) self.current?.focus();
            sort.onSort();
          }}
        >
          <span id={labelId} className="table-sort-label" ref={labelBox}>
            {children}
            {note}
          </span>
          <span className="table-sort-mark" aria-hidden="true">
            {/* an unsorted heading's "↕" comes from the stylesheet, on hover and focus only, so it is no part of the heading's text */}
            {sort.direction === undefined ? null : MARKS[sort.direction]}
          </span>
        </button>
      )}
      {funnel === undefined || atRight ? null : <FilterFunnel id={column} column={funnel.name} active={funnel.active} open={funnel.open} onToggle={funnel.onToggle} />}
      {shownTip === undefined
        ? null
        : createPortal(
            <span id={tipId} role="tooltip" className={shownTip.tip.kind === 'label' ? 'table-heading-tip table-heading-tip-label' : 'table-heading-tip'} style={{ left: shownTip.place.left, right: shownTip.place.right, bottom: shownTip.place.bottom }}>
              {shownTip.tip.text}
            </span>,
            shownTip.place.host,
          )}
    </span>
  );
}

const isFunnel = (target: EventTarget): boolean => target instanceof Element && target.closest('.table-funnel') !== null;
