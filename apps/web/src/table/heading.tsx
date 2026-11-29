import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { SortDirection } from '../state/presentation-state.js';
import { TABLE_COPY } from './copy.js';

const MARKS: Readonly<Record<SortDirection, string>> = { ascending: '↑', descending: '↓' };

/** A heading that sorts its column: the direction it is sorted in, if any, and what a press does. */
interface HeadingSort {
  readonly direction: SortDirection | undefined;
  readonly onSort: () => void;
}

interface Place {
  readonly host: HTMLElement;
  readonly left: number;
  readonly bottom: number;
}

/** Where the tip stands: over the heading, in the canvas column, since the drawer cuts off what reaches past its top. */
function placeOf(heading: HTMLElement): Place | undefined {
  const host = heading.closest<HTMLElement>('.canvas-column');
  if (host === null) return undefined;
  const box = heading.getBoundingClientRect();
  // the tip stands its gap above the heading row, which begins a pixel above the heading's own box
  const row = heading.closest<HTMLElement>('[role="row"]')?.getBoundingClientRect() ?? box;
  const frame = host.getBoundingClientRect();
  return { host, left: box.left - frame.left, bottom: frame.bottom - row.top };
}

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
  readonly children: ReactNode;
}

/** A column heading of the table; one with a tip marks it "ⓘ" and shows it on hover and on keyboard focus. */
export function Heading({ tip, className, label, heading, colIndex, tabIndex, onFocus, sort, masked = false, children }: Props) {
  const [place, setPlace] = useState<Place | undefined>(undefined);
  const tipId = useId();
  const show = (target: HTMLElement): void => setPlace(tip === undefined ? undefined : placeOf(target));
  const hide = (): void => setPlace(undefined);
  const self = useRef<HTMLSpanElement>(null);
  // a scroll of the drawer, sideways or down, moves the heading, also the one the browser makes to show it when focused, so the tip follows it
  const shown = place !== undefined;
  useEffect(() => {
    if (!shown) return undefined;
    const follow = (): void => {
      const heading = self.current;
      setPlace(heading === null ? undefined : placeOf(heading));
    };
    document.addEventListener('scroll', follow, true);
    return () => document.removeEventListener('scroll', follow, true);
  }, [shown]);
  return (
    <span
      ref={self}
      role="columnheader"
      className={className}
      aria-label={label}
      aria-colindex={colIndex}
      aria-sort={sort?.direction}
      aria-describedby={place === undefined ? undefined : tipId}
      data-heading={heading}
      tabIndex={tabIndex}
      onFocus={(event) => {
        onFocus();
        show(event.currentTarget);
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
        if (event.key === 'Escape' && place !== undefined) {
          event.stopPropagation();
          hide();
        }
      }}
    >
      {sort === undefined ? (
        children
      ) : (
        <button
          type="button"
          tabIndex={-1}
          className="table-sort"
          // the heading keeps the focus, as the grid's place, rather than the button inside it
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => {
            self.current?.focus();
            sort.onSort();
          }}
        >
          {children}
          {sort.direction === undefined ? null : (
            <span className="table-sort-mark" aria-hidden="true">
              {MARKS[sort.direction]}
            </span>
          )}
        </button>
      )}
      {masked ? <span className="table-heading-masked">{TABLE_COPY.masked}</span> : null}
      {tip === undefined ? null : <span aria-hidden="true"> ⓘ</span>}
      {place === undefined || tip === undefined
        ? null
        : createPortal(
            <span id={tipId} role="tooltip" className="table-heading-tip" style={{ left: place.left, bottom: place.bottom }}>
              {tip}
            </span>,
            place.host,
          )}
    </span>
  );
}
