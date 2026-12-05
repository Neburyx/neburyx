import { useId, useState } from 'react';
import { cutLabel } from '../cut/cut-label.js';
import { CUT_TIP_BODY, CUT_MARK } from './cut-copy.js';

/** The "Cut" mark of a cell: it takes no tab stop of its own (the grid keeps its single one) and says what it is to a screen reader as an image; it shows the tip on hover and on focus, and Escape closes it. */
export function CutMark({ cut }: { readonly cut: { readonly limit: number } }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className="table-cut-wrap" onMouseEnter={() => setOpen(true)} onMouseLeave={() => setOpen(false)}>
      <span
        className="table-chip table-cut-mark"
        role="img"
        tabIndex={-1}
        aria-label={cutLabel(cut)}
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
