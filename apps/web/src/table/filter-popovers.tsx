import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { formatNumber } from '../workspace/scope-text.js';
import { COLUMN_COPY } from './column-copy.js';
import { choiceKey, type FilterKind, type ValueChoice } from './filter-model.js';
import type { ValueEntry } from './filter-values.js';
import { dateRange, numberRange } from './filter-match.js';
import { crossedDates, crossedNumbers, filterName, NARROWING_COPY, numberFilterTitle, textFilterTitle, unreadableDate, unreadableNumber, valuesFilterTitle } from './narrowing-copy.js';

interface FunnelProps {
  /** The column's ID, by which its popover finds it. */
  readonly id: string;
  readonly column: string;
  readonly active: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly funnelRef?: RefObject<HTMLButtonElement | null>;
}

/** The funnel of a filterable heading: a second button beside the label, filled while the column's filter narrows. */
export function FilterFunnel({ id, column, active, open, onToggle, funnelRef }: FunnelProps) {
  return (
    <button ref={funnelRef} type="button" tabIndex={-1} className="table-funnel" data-funnel={id} data-active={active ? '' : undefined} aria-label={filterName(column, active)} aria-haspopup="dialog" aria-expanded={open} onClick={onToggle}>
      <span className="table-funnel-icon" aria-hidden="true" />
    </button>
  );
}

/** What every popover is given by the heading that opens it: where it stands, its funnel, and how it closes. */
export interface PopoverChrome {
  readonly style: CSSProperties;
  readonly funnel: RefObject<HTMLElement | null>;
  /** Closes it and puts focus on the funnel: Esc. */
  readonly onClose: () => void;
  /** Closes it after a press outside it, which leaves focus where the press put it, or on the funnel when what was pressed cannot take focus. */
  readonly onDismiss: () => void;
}

const FIRST_CONTROL = 'input, button';

interface FrameProps {
  /** Which popover it is, for the spacing each is drawn with. */
  readonly kind: FilterKind;
  readonly title: string;
  /** The words beside **Clear** at the popover's foot. */
  readonly note?: string;
  readonly chrome: PopoverChrome;
  readonly onClear: () => void;
  readonly children: ReactNode;
}

/**
 * The box every filter popover shares: its title, its fields, and **Clear**, which removes only this column's filter. Opening it puts focus on its first control; Shift+Tab from
 * there goes back to the funnel, Esc closes it onto the funnel, and a press outside it closes it where the press landed.
 */
function PopoverFrame({ kind, title, note, chrome, onClear, children }: FrameProps) {
  const titleId = useId();
  const box = useRef<HTMLDivElement>(null);
  const { funnel, onClose, onDismiss } = chrome;
  useEffect(() => {
    box.current?.querySelector<HTMLElement>(FIRST_CONTROL)?.focus();
  }, []);
  useEffect(() => {
    const press = (event: PointerEvent): void => {
      const target = event.target;
      if (!(target instanceof Node) || box.current?.contains(target) === true || funnel.current?.contains(target) === true) return;
      onDismiss();
      // the press moves focus after this handler runs; when what was pressed cannot take it, focus would fall to the page, so it goes back to the funnel
      window.setTimeout(() => {
        const now = document.activeElement;
        if (now === null || now === document.body) funnel.current?.focus();
      }, 0);
    };
    document.addEventListener('pointerdown', press, true);
    return () => document.removeEventListener('pointerdown', press, true);
  }, [funnel, onDismiss]);
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape') {
      event.stopPropagation();
      onClose();
      return;
    }
    if (event.key !== 'Tab' || !event.shiftKey) return;
    if (event.target !== box.current?.querySelector(FIRST_CONTROL)) return;
    event.preventDefault();
    funnel.current?.focus();
  };
  return (
    <div ref={box} role="dialog" aria-labelledby={titleId} className="table-filter" data-kind={kind} style={chrome.style} onKeyDown={onKeyDown}>
      <p id={titleId} className="table-filter-title">
        {title}
      </p>
      {children}
      <div className="table-filter-foot">
        <button type="button" className="table-filter-clear" onClick={onClear}>
          {NARROWING_COPY.clear}
        </button>
        {note === undefined ? null : <span className="table-filter-note">{note}</span>}
      </div>
    </div>
  );
}

interface TextProps {
  readonly column: string;
  readonly text: string;
  readonly chrome: PopoverChrome;
  readonly onText: (text: string) => void;
  readonly onClear: () => void;
}

/** A text column's filter: the rows whose cell contains the typed text. */
export function TextFilterPopover({ column, text, chrome, onText, onClear }: TextProps) {
  const fieldId = useId();
  return (
    <PopoverFrame kind="text" title={textFilterTitle(column)} chrome={chrome} onClear={onClear}>
      <label htmlFor={fieldId} className="table-filter-label">
        {NARROWING_COPY.contains}
      </label>
      <input id={fieldId} type="text" className="table-filter-field" autoComplete="off" value={text} onChange={(event) => onText(event.target.value)} />
    </PopoverFrame>
  );
}

type End = 'low' | 'high';

interface Bound {
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly invalid: boolean;
  readonly problemId: string;
  readonly onValue: (value: string) => void;
  /** The field is left, by Enter or by moving away: the moment a problem with it is said. */
  readonly onLeave: () => void;
}

function BoundField({ label, value, placeholder, invalid, problemId, onValue, onLeave }: Bound) {
  const fieldId = useId();
  return (
    <div className="table-filter-bound">
      <label htmlFor={fieldId} className="table-filter-label">
        {label}
      </label>
      <input
        id={fieldId}
        type="text"
        className="table-filter-field"
        autoComplete="off"
        value={value}
        placeholder={placeholder}
        aria-invalid={invalid ? true : undefined}
        aria-describedby={invalid ? problemId : undefined}
        onChange={(event) => onValue(event.target.value)}
        onBlur={onLeave}
        onKeyDown={(event) => {
          if (event.key === 'Enter') onLeave();
        }}
      />
    </div>
  );
}

interface RangeWords {
  readonly low: string;
  readonly high: string;
  readonly unreadable: (field: string) => string;
  readonly crossed: string;
}

const NUMBER_WORDS: RangeWords = { low: NARROWING_COPY.minimum, high: NARROWING_COPY.maximum, unreadable: unreadableNumber, crossed: crossedNumbers };
const DATE_WORDS: RangeWords = { low: NARROWING_COPY.from, high: NARROWING_COPY.to, unreadable: unreadableDate, crossed: crossedDates };

/** The problem a range shows once a field is left: which field is marked and what is said, or nothing while the range reads. */
function useRangeProblem(problem: { readonly kind: 'unreadable' | 'order'; readonly field: End } | undefined, words: RangeWords) {
  const [left, setLeft] = useState<End | undefined>(undefined);
  // once the range reads, a problem made by later typing waits for the next Enter or leaving
  if (problem === undefined && left !== undefined) setLeft(undefined);
  const shown = problem !== undefined && left !== undefined;
  const marked: End | undefined = !shown ? undefined : problem.kind === 'unreadable' ? problem.field : left;
  const text = !shown ? undefined : problem.kind === 'order' ? words.crossed : words.unreadable(problem.field === 'low' ? words.low : words.high);
  return { marked, text, leave: (end: End) => setLeft(end) };
}

interface RangeProps {
  readonly column: string;
  readonly low: string;
  readonly high: string;
  readonly chrome: PopoverChrome;
  readonly onLow: (value: string) => void;
  readonly onHigh: (value: string) => void;
  readonly onClear: () => void;
}

const problemOf = (range: ReturnType<typeof numberRange> | ReturnType<typeof dateRange>) => (range.state === 'bad' ? { kind: range.problem, field: range.field } : undefined);

function RangeFields({ low, high, words, placeholder, problem, onLow, onHigh }: Pick<RangeProps, 'low' | 'high' | 'onLow' | 'onHigh'> & { readonly words: RangeWords; readonly placeholder?: string; readonly problem: ReturnType<typeof problemOf> }) {
  const problemId = useId();
  const { marked, text, leave } = useRangeProblem(problem, words);
  return (
    <>
      <div className={placeholder === undefined ? 'table-filter-range' : 'table-filter-dates'}>
        <BoundField label={words.low} value={low} placeholder={placeholder} invalid={marked === 'low'} problemId={problemId} onValue={onLow} onLeave={() => leave('low')} />
        <BoundField label={words.high} value={high} placeholder={placeholder} invalid={marked === 'high'} problemId={problemId} onValue={onHigh} onLeave={() => leave('high')} />
      </div>
      {text === undefined ? null : (
        <p id={problemId} role="alert" className="table-filter-problem">
          {text}
        </p>
      )}
    </>
  );
}

/** A number column's filter: an inclusive range, either end open; a row with no value is left out. A range that does not read is said once a field is left, and narrows nothing. */
export function NumberFilterPopover({ column, unit, low, high, chrome, onLow, onHigh, onClear }: RangeProps & { readonly unit: string | undefined }) {
  return (
    <PopoverFrame kind="number" title={numberFilterTitle(column, unit)} chrome={chrome} onClear={onClear}>
      <RangeFields low={low} high={high} words={NUMBER_WORDS} problem={problemOf(numberRange(low, high))} onLow={onLow} onHigh={onHigh} />
      <p className="table-filter-hint">{NARROWING_COPY.noValueLeftOut}</p>
    </PopoverFrame>
  );
}

/** A time column's filter: From and To, either one "Any time". `note` says how the times are read. */
export function DateFilterPopover({ column, low, high, chrome, note, onLow, onHigh, onClear }: RangeProps & { readonly note: string }) {
  return (
    <PopoverFrame kind="date" title={column} note={note} chrome={chrome} onClear={onClear}>
      <RangeFields low={low} high={high} words={DATE_WORDS} placeholder={NARROWING_COPY.anyTime} problem={problemOf(dateRange(low, high))} onLow={onLow} onHigh={onHigh} />
    </PopoverFrame>
  );
}

const choiceLabel = (choice: ValueChoice): string => ('value' in choice ? choice.value : choice.blank === 'empty' ? COLUMN_COPY.empty : COLUMN_COPY.notMapped);

interface ValuesProps {
  readonly column: string;
  readonly entries: readonly ValueEntry[];
  readonly chosen: readonly ValueChoice[];
  readonly chrome: PopoverChrome;
  readonly onChosen: (chosen: readonly ValueChoice[]) => void;
  readonly onClear: () => void;
}

/** A value cut to fit its row, shown whole in a tip 8 px to the popover's left while it is hovered or focused, or under the row where the popover has no room to its left. */
interface CutTip {
  readonly text: string;
  readonly top: number;
  readonly below: boolean;
}

// the room a tip takes to the popover's left: its width at most, its gap and the canvas's edge
const TIP_ROOM = 280 + 8 + 16;

interface RowProps {
  readonly entry: ValueEntry;
  readonly index: number;
  readonly top: number;
  readonly ticked: boolean;
  readonly onToggle: () => void;
  readonly onTip: (tip: CutTip | undefined) => void;
}

function ValueRow({ entry, index, top, ticked, onToggle, onTip }: RowProps) {
  const label = choiceLabel(entry.choice);
  const text = useRef<HTMLSpanElement>(null);
  const show = (row: HTMLElement): void => {
    const shown = text.current;
    if (shown === null || shown.scrollWidth <= shown.clientWidth) {
      onTip(undefined);
      return;
    }
    const popover = row.closest('.table-filter')?.getBoundingClientRect();
    const box = row.getBoundingClientRect();
    const below = popover !== undefined && popover.left < TIP_ROOM;
    onTip({ text: label, top: (below ? box.bottom : box.top) - (popover?.top ?? 0), below });
  };
  return (
    <li className="table-filter-value" style={{ top }} data-blank={'blank' in entry.choice ? '' : undefined} onPointerEnter={(event) => show(event.currentTarget)} onPointerLeave={() => onTip(undefined)}>
      <label className="table-filter-choice">
        {/* the box covers its row, so its focus ring is the row's, as drawn; the square is drawn beside it */}
        <input type="checkbox" className="table-filter-check" data-index={index} checked={ticked} onChange={onToggle} onFocus={(event) => show(event.currentTarget.closest('li') ?? event.currentTarget)} onBlur={() => onTip(undefined)} />
        <span className="table-filter-box" aria-hidden="true" />
        <span ref={text} className="table-filter-choice-text">
          {label}
        </span>
      </label>
      <span className="table-filter-count">{formatNumber(entry.count)}</span>
    </li>
  );
}

/**
 * A values column's filter: a box for each loaded value with how many rows hold it; ticking boxes lists the rows holding one of them. "empty" and "not mapped" stand last, after
 * a divider; the list scrolls when the popover reaches its height.
 */
export function ValuesFilterPopover({ column, entries, chosen, chrome, onChosen, onClear }: ValuesProps) {
  const [tip, setTip] = useState<CutTip | undefined>(undefined);
  const ticked = new Set(chosen.map(choiceKey));
  const toggle = (choice: ValueChoice): void => {
    const key = choiceKey(choice);
    onChosen(ticked.has(key) ? chosen.filter((other) => choiceKey(other) !== key) : [...chosen, choice]);
  };
  const layout = useMemo(() => valuesLayout(entries), [entries]);
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: VALUES_VIEW });
  const [pending, setPending] = useState<number | undefined>(undefined);
  const read = (): void => {
    const box = scroller.current;
    if (box !== null) setView({ top: box.scrollTop, height: box.clientHeight || VALUES_VIEW });
  };
  useLayoutEffect(read, []);
  // a choice reached by Tab is drawn first, then given the focus
  useLayoutEffect(() => {
    if (pending === undefined) return;
    setPending(undefined);
    scroller.current?.querySelector<HTMLElement>(`[data-index="${pending}"]`)?.focus();
  }, [pending]);
  const drawn = layout.rows.filter((row) => row.top + VALUE_ROW >= view.top - VALUES_OVERSCAN && row.top <= view.top + view.height + VALUES_OVERSCAN);
  // Tab and Shift+Tab walk every choice, also those not drawn yet, then leave the list
  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    if (event.key !== 'Tab' || !(event.target instanceof HTMLInputElement)) return;
    const next = Number(event.target.dataset.index) + (event.shiftKey ? -1 : 1);
    const row = layout.rows[next];
    const box = scroller.current;
    if (row === undefined || box === null) return;
    event.preventDefault();
    event.stopPropagation();
    if (row.top < box.scrollTop) box.scrollTop = row.top;
    else if (row.top + VALUE_ROW > box.scrollTop + box.clientHeight) box.scrollTop = row.top + VALUE_ROW - box.clientHeight;
    read();
    setPending(next);
  };
  return (
    <PopoverFrame kind="values" title={valuesFilterTitle(column)} note={NARROWING_COPY.loadedCounts} chrome={chrome} onClear={onClear}>
      <div
        ref={scroller}
        className="table-filter-values"
        onKeyDown={onKeyDown}
        onScroll={() => {
          setTip(undefined);
          read();
        }}
      >
        <ul className="table-filter-list" style={{ height: layout.height }}>
          {layout.divider === undefined ? null : <li className="table-filter-divider" aria-hidden="true" style={{ top: layout.divider }} />}
          {drawn.map((row) => (
            <ValueRow key={choiceKey(row.entry.choice)} entry={row.entry} index={row.index} top={row.top} ticked={ticked.has(choiceKey(row.entry.choice))} onToggle={() => toggle(row.entry.choice)} onTip={setTip} />
          ))}
        </ul>
      </div>
      {tip === undefined ? null : (
        <span role="tooltip" className="table-filter-tip" data-below={tip.below ? '' : undefined} style={{ top: tip.top }}>
          {tip.text}
        </span>
      )}
    </PopoverFrame>
  );
}

// a choice's row and the gap after it, the divider before the blanks, as drawn; the list draws the rows in view and a few past them
const VALUE_ROW = 26;
const VALUE_GAP = 4;
const DIVIDER = 1;
const VALUES_VIEW = 320;
const VALUES_OVERSCAN = 120;

/** Where each choice stands in the list, the divider before "empty" and "not mapped" when values come first, and the list's whole height. */
function valuesLayout(entries: readonly ValueEntry[]) {
  const firstBlank = entries.findIndex((entry) => 'blank' in entry.choice);
  let top = 0;
  let divider: number | undefined;
  const rows = entries.map((entry, index) => {
    if (index === firstBlank && index > 0) {
      divider = top;
      top += DIVIDER + VALUE_GAP;
    }
    const row = { entry, index, top };
    top += VALUE_ROW + VALUE_GAP;
    return row;
  });
  return { rows, divider, height: Math.max(0, top - VALUE_GAP) };
}
