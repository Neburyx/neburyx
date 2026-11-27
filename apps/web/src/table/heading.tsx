import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';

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
  readonly children: ReactNode;
}

/** A column heading of the table; one with a tip marks it "ⓘ" and shows it on hover and on keyboard focus. */
export function Heading({ tip, className, label, heading, colIndex, tabIndex, onFocus, children }: Props) {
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
        if (event.key === 'Escape' && place !== undefined) {
          event.stopPropagation();
          hide();
        }
      }}
    >
      {children}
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
