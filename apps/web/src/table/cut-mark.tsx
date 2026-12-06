import { useEffect, useId, useRef, useState } from 'react';
import { cutLabel } from '../cut/cut-label.js';
import { CUT_TIP_BODY, CUT_MARK } from './cut-copy.js';

/** The "Cut" mark of a cell: it takes no tab stop of its own (the grid keeps its single one) and says what it is to a screen reader as an image; it shows the tip on hover and on focus, and Escape closes it. */
export function CutMark({ cut }: { readonly cut: { readonly limit: number } }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const wrap = useRef<HTMLSpanElement>(null);
  const shown = useRef(false);
  shown.current = open;
  // the grid keeps one tab stop and the cell takes the focus, so the tip answers to the cell's focus; Escape on the cell closes it
  useEffect(() => {
    const cell = wrap.current?.closest<HTMLElement>('[data-column]');
    if (!cell) return undefined;
    const show = (event: FocusEvent): void => {
      if (event.target === cell) setOpen(true);
    };
    const hide = (): void => setOpen(false);
    const dismiss = (event: KeyboardEvent): void => {
      if (event.key !== 'Escape' || !shown.current) return;
      event.stopPropagation();
      setOpen(false);
    };
    cell.addEventListener('focus', show);
    cell.addEventListener('blur', hide);
    cell.addEventListener('keydown', dismiss);
    return () => {
      cell.removeEventListener('focus', show);
      cell.removeEventListener('blur', hide);
      cell.removeEventListener('keydown', dismiss);
    };
  }, []);
  return (
    <span ref={wrap} className="table-cut-wrap" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <span
        className="table-chip table-cut-mark"
        role="img"
        tabIndex={-1}
        aria-label={`${cutLabel(cut)}. ${CUT_TIP_BODY}`}
        aria-describedby={open ? id : undefined}
        onFocus={() => setOpen(true)}
        onBlur={() => setOpen(false)}
        onKeyDown={(event) => {
          if (event.key !== 'Escape' || !open) return;
          event.stopPropagation();
          setOpen(false);
        }}
      >
        {CUT_MARK}
      </span>
      {open ? (
        <span role="tooltip" id={id} className="table-cut-tip">
          <strong>{cutLabel(cut)}</strong>
          <span>{CUT_TIP_BODY}</span>
        </span>
      ) : null}
    </span>
  );
}
