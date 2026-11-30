import { useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { emptyFilter, type ColumnFilter } from './filter-model.js';
import { isFunnelInView, placePopover } from './filter-placement.js';
import { DateFilterPopover, NumberFilterPopover, TextFilterPopover, ValuesFilterPopover, type PopoverChrome } from './filter-popovers.js';
import type { ValueEntry } from './filter-values.js';
import { NARROWING_COPY } from './narrowing-copy.js';
import type { ColumnFilterSpec } from './row-table.js';

// a heading reaches this far past its column on each side, for its ring
const CELL_REACH = 8;

/** Where the focus goes as a popover closes: its funnel (Esc, the funnel), its column's heading (the funnel went under a fixed column), or where it is (a press outside). */
export type CloseTo = 'funnel' | 'heading' | 'stay';

interface Spot {
  readonly host: HTMLElement;
  readonly left: number;
  readonly bottom: number;
  readonly maxHeight: number;
}

interface Props {
  readonly id: string;
  readonly name: string;
  readonly spec: ColumnFilterSpec;
  readonly filter: ColumnFilter | undefined;
  /** The values list of a values filter. */
  readonly entries: readonly ValueEntry[];
  readonly drawer: RefObject<HTMLElement | null>;
  readonly scroller: RefObject<HTMLElement | null>;
  readonly onFilter: (filter: ColumnFilter | undefined) => void;
  readonly onClose: (to: CloseTo) => void;
}

/** The funnel of a column in the table, its heading, and the label the popover lines up with. */
function anchorOf(scroller: HTMLElement, id: string) {
  const funnel = [...scroller.querySelectorAll<HTMLElement>('.table-funnel')].find((candidate) => candidate.dataset.funnel === id);
  const heading = funnel?.closest<HTMLElement>('[role="columnheader"]');
  const row = heading?.closest<HTMLElement>('[role="row"]');
  if (funnel === undefined || heading === null || heading === undefined || row === null || row === undefined) return undefined;
  return { funnel, heading, row, label: heading.querySelector<HTMLElement>('.table-sort-label') ?? heading };
}

/** The part of the drawer a funnel can be seen and pressed in: past the fixed first column and before the pinned last one while the table scrolls sideways. */
function openPart(scroller: HTMLElement, heading: HTMLElement, row: HTMLElement): { readonly left: number; readonly right: number } {
  const box = scroller.getBoundingClientRect();
  if (scroller.dataset.sideways === undefined) return { left: box.left, right: box.right };
  const first = row.firstElementChild;
  const last = row.lastElementChild;
  return {
    left: first === null || first === heading ? box.left : first.getBoundingClientRect().right,
    right: last === null || last === heading ? box.right : last.getBoundingClientRect().left,
  };
}

/**
 * The open filter popover of a column: placed over the canvas above the heading row, following its funnel while the drawer scrolls, and closed when the funnel goes under a fixed
 * column or out of the drawer. It shows the popover of the filter's own kind, which is the column's until a filter is set.
 */
export function FilterHost({ id, name, spec, filter, entries, drawer, scroller, onFilter, onClose }: Props) {
  const [spot, setSpot] = useState<Spot | undefined>(undefined);
  const funnel = useRef<HTMLElement>(null);
  const closing = useRef(onClose);
  closing.current = onClose;
  const measuring = useRef<() => void>(() => undefined);
  useLayoutEffect(() => {
    const measure = (): void => {
      const box = scroller.current;
      const host = drawer.current?.closest<HTMLElement>('.canvas-column');
      const anchor = box === null ? undefined : anchorOf(box, id);
      if (box === null || host === null || host === undefined || anchor === undefined) {
        closing.current('heading');
        return;
      }
      funnel.current = anchor.funnel;
      const funnelBox = anchor.funnel.getBoundingClientRect();
      if (!isFunnelInView(funnelBox, openPart(box, anchor.heading, anchor.row))) {
        closing.current('heading');
        return;
      }
      const frame = host.getBoundingClientRect();
      const drawerBox = drawer.current?.getBoundingClientRect() ?? frame;
      const headingBox = anchor.heading.getBoundingClientRect();
      const placed = placePopover({
        headingTop: anchor.row.getBoundingClientRect().top - frame.top,
        canvasTop: 0,
        drawerLeft: drawerBox.left - frame.left,
        drawerRight: drawerBox.right - frame.left,
        labelLeft: anchor.label.getBoundingClientRect().left - frame.left,
        columnRight: headingBox.right - CELL_REACH - frame.left,
        numeric: anchor.heading.classList.contains('table-cell-number'),
      });
      setSpot((held) => (held?.host === host && held.left === placed.left && held.bottom === frame.height - placed.foot && held.maxHeight === placed.maxHeight ? held : { host, left: placed.left, bottom: frame.height - placed.foot, maxHeight: placed.maxHeight }));
    };
    measuring.current = measure;
    measure();
    // the drawer narrows when a dock opens beside it, and its heading row moves when a bar above it comes or goes
    const sizes = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(measure);
    if (drawer.current !== null) sizes?.observe(drawer.current);
    const row = scroller.current?.querySelector('.table-row-head');
    if (row !== null && row !== undefined) sizes?.observe(row);
    document.addEventListener('scroll', measure, true);
    window.addEventListener('resize', measure);
    return () => {
      sizes?.disconnect();
      document.removeEventListener('scroll', measure, true);
      window.removeEventListener('resize', measure);
    };
  }, [id, drawer, scroller]);
  // a render of the drawer can move the heading row without resizing it, as a note bar going above it
  useLayoutEffect(() => measuring.current());
  const chrome = useMemo(
    (): PopoverChrome | undefined => (spot === undefined ? undefined : { style: { left: spot.left, bottom: spot.bottom, maxHeight: spot.maxHeight }, funnel, onClose: () => closing.current('funnel'), onDismiss: () => closing.current('stay') }),
    [spot],
  );
  if (spot === undefined || chrome === undefined) return null;
  const current = filter ?? emptyFilter(spec.kind);
  const clear = (): void => onFilter(undefined);
  const popover = (() => {
    switch (current.kind) {
      case 'text':
        return <TextFilterPopover column={name} text={current.text} chrome={chrome} onText={(text) => onFilter({ kind: 'text', text })} onClear={clear} />;
      case 'number':
        return <NumberFilterPopover column={name} unit={spec.unit} low={current.minimum} high={current.maximum} chrome={chrome} onLow={(minimum) => onFilter({ ...current, minimum })} onHigh={(maximum) => onFilter({ ...current, maximum })} onClear={clear} />;
      case 'date':
        return <DateFilterPopover column={name} note={spec.note ?? NARROWING_COPY.utc} low={current.from} high={current.to} chrome={chrome} onLow={(from) => onFilter({ ...current, from })} onHigh={(to) => onFilter({ ...current, to })} onClear={clear} />;
      case 'values':
        return <ValuesFilterPopover column={name} entries={entries} chosen={current.chosen} chrome={chrome} onChosen={(chosen) => onFilter({ kind: 'values', chosen })} onClear={clear} />;
      default: {
        const unreachable: never = current;
        return unreachable;
      }
    }
  })();
  return createPortal(popover, spot.host);
}
