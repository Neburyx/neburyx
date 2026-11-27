import { useEffect, useId, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { formatNumber } from '../workspace/scope-text.js';
import { COLUMN_COPY } from './column-copy.js';
import { choiceKey, type ValueChoice } from './filter-model.js';
import type { ValueEntry } from './filter-values.js';
import { dateRange, numberRange } from './filter-match.js';
import { crossedDates, crossedNumbers, filterName, NARROWING_COPY, numberFilterTitle, textFilterTitle, unreadableDate, unreadableNumber, valuesFilterTitle } from './narrowing-copy.js';

interface FunnelProps {
  readonly column: string;
  readonly active: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
  readonly funnelRef?: RefObject<HTMLButtonElement | null>;
}

/** The funnel of a filterable heading: a second button beside the label, filled while the column's filter narrows. */
export function FilterFunnel({ column, active, open, onToggle, funnelRef }: FunnelProps) {
  return (
    <button ref={funnelRef} type="button" className="table-funnel" data-active={active ? '' : undefined} aria-label={filterName(column, active)} aria-haspopup="dialog" aria-expanded={open} onClick={onToggle}>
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
function PopoverFrame({ title, note, chrome, onClear, children }: FrameProps) {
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
    <div ref={box} role="dialog" aria-labelledby={titleId} className="table-filter" style={chrome.style} onKeyDown={onKeyDown}>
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
    <PopoverFrame title={textFilterTitle(column)} chrome={chrome} onClear={onClear}>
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
    <PopoverFrame title={numberFilterTitle(column, unit)} chrome={chrome} onClear={onClear}>
      <RangeFields low={low} high={high} words={NUMBER_WORDS} problem={problemOf(numberRange(low, high))} onLow={onLow} onHigh={onHigh} />
      <p className="table-filter-hint">{NARROWING_COPY.noValueLeftOut}</p>
    </PopoverFrame>
  );
}

/** A time column's filter: From and To, either one "Any time". `note` says how the times are read. */
export function DateFilterPopover({ column, low, high, chrome, note, onLow, onHigh, onClear }: RangeProps & { readonly note: string }) {
  return (
    <PopoverFrame title={column} note={note} chrome={chrome} onClear={onClear}>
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

/** A value cut to fit its row, shown whole in a tip beside the popover while it is hovered or focused. */
interface CutTip {
  readonly text: string;
  readonly top: number;
}

function ValueRow({ entry, ticked, onToggle, onTip }: { readonly entry: ValueEntry; readonly ticked: boolean; readonly onToggle: () => void; readonly onTip: (tip: CutTip | undefined) => void }) {
  const label = choiceLabel(entry.choice);
  const text = useRef<HTMLSpanElement>(null);
  const show = (row: HTMLElement): void => {
    const shown = text.current;
    onTip(shown !== null && shown.scrollWidth > shown.clientWidth ? { text: label, top: row.offsetTop } : undefined);
  };
  return (
    <li className="table-filter-value" data-blank={'blank' in entry.choice ? '' : undefined} onPointerEnter={(event) => show(event.currentTarget)} onPointerLeave={() => onTip(undefined)}>
      <label className="table-filter-choice">
        <input type="checkbox" checked={ticked} onChange={onToggle} onFocus={(event) => show(event.currentTarget.closest('li') ?? event.currentTarget)} onBlur={() => onTip(undefined)} />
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
  const firstBlank = entries.findIndex((entry) => 'blank' in entry.choice);
  return (
    <PopoverFrame title={valuesFilterTitle(column)} note={NARROWING_COPY.loadedCounts} chrome={chrome} onClear={onClear}>
      <ul className="table-filter-values" onScroll={() => setTip(undefined)}>
        {entries.map((entry, at) => (
          <ValueRowWithDivider key={choiceKey(entry.choice)} divided={at === firstBlank && at > 0}>
            <ValueRow entry={entry} ticked={ticked.has(choiceKey(entry.choice))} onToggle={() => toggle(entry.choice)} onTip={setTip} />
          </ValueRowWithDivider>
        ))}
      </ul>
      {tip === undefined ? null : (
        <span role="tooltip" className="table-filter-tip" style={{ top: tip.top }}>
          {tip.text}
        </span>
      )}
    </PopoverFrame>
  );
}

function ValueRowWithDivider({ divided, children }: { readonly divided: boolean; readonly children: ReactNode }) {
  return (
    <>
      {divided ? <li className="table-filter-divider" aria-hidden="true" /> : null}
      {children}
    </>
  );
}
