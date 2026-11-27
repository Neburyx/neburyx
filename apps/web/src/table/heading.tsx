import { useCallback, useEffect, useId, useState, type ReactNode } from 'react';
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
  const frame = host.getBoundingClientRect();
  return { host, left: box.left - frame.left, bottom: frame.bottom - box.top };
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
  const hide = useCallback((): void => setPlace(undefined), []);
  // the tip is placed when it shows, so a scroll of the drawer, sideways or down, takes it away rather than leaving it behind
  useEffect(() => {
    if (place === undefined) return undefined;
    document.addEventListener('scroll', hide, true);
    return () => document.removeEventListener('scroll', hide, true);
  }, [place, hide]);
  return (
    <span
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
