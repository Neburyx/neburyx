import type { ReactNode } from 'react';
import './change-list.css';

const AT = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', day: 'numeric', month: 'short', year: 'numeric' });
const TIME = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });

/** Today's saves show their time and older ones their date; the whole UTC time is read out and shown on hover. */
function SavedAt({ iso }: { readonly iso: string }) {
  const at = new Date(iso);
  const day = AT.format(at);
  const whole = `${day}, ${TIME.format(at)} UTC`;
  return (
    <time dateTime={iso} title={whole}>
      <span aria-hidden="true">{day === AT.format(new Date()) ? `today ${TIME.format(at)} UTC` : day}</span>
      <span className="visually-hidden">{whole}</span>
    </time>
  );
}

interface ChangeRowProps {
  /** A short label before the change, where the list numbers its saves. */
  readonly label?: string;
  readonly by: string | null;
  readonly at: string;
  readonly className?: string;
  /** Set where the row is given the focus by the page. */
  readonly tabIndex?: -1;
  /** What changed, one list item a line. */
  readonly children: ReactNode;
}

/** One saved change in an administration page's history: what changed, who saved it and when. */
export function ChangeRow({ label, by, at, className, tabIndex, children }: ChangeRowProps) {
  return (
    <li className={className === undefined ? 'change-row' : `change-row ${className}`} tabIndex={tabIndex}>
      {label === undefined ? null : <span className="change-label">{label}</span>}
      <div>
        <ul>{children}</ul>
        <span>
          {by ?? 'A removed account'} · <SavedAt iso={at} />
        </span>
      </div>
    </li>
  );
}
