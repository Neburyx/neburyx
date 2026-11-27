import { useId, type CSSProperties, type ReactNode } from 'react';
import { formatNumber } from '../workspace/scope-text.js';
import { COLUMN_COPY } from './column-copy.js';
import { choiceKey, type ValueChoice } from './filter-model.js';
import type { ValueEntry } from './filter-values.js';
import { filterName, NARROWING_COPY, numberFilterTitle, textFilterTitle, valuesFilterTitle } from './narrowing-copy.js';

interface FunnelProps {
  readonly column: string;
  readonly active: boolean;
  readonly open: boolean;
  readonly onToggle: () => void;
}

/** The funnel of a filterable heading: a second button beside the label, filled while the column's filter narrows. */
export function FilterFunnel({ column, active, open, onToggle }: FunnelProps) {
  return (
    <button type="button" className="table-funnel" data-active={active ? '' : undefined} aria-label={filterName(column, active)} aria-haspopup="dialog" aria-expanded={open} onClick={onToggle}>
      <span className="table-funnel-icon" aria-hidden="true" />
    </button>
  );
}

interface FrameProps {
  readonly title: string;
  /** The words beside **Clear** at the popover's foot. */
  readonly note?: string;
  readonly style: CSSProperties;
  readonly onClear: () => void;
  readonly children: ReactNode;
}

/** The box every filter popover shares: its title, its fields, and **Clear**, which removes only this column's filter. */
function PopoverFrame({ title, note, style, onClear, children }: FrameProps) {
  const titleId = useId();
  return (
    <div role="dialog" aria-labelledby={titleId} className="table-filter" style={style}>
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
  readonly style: CSSProperties;
  readonly onText: (text: string) => void;
  readonly onClear: () => void;
}

/** A text column's filter: the rows whose cell contains the typed text. */
export function TextFilterPopover({ column, text, style, onText, onClear }: TextProps) {
  const fieldId = useId();
  return (
    <PopoverFrame title={textFilterTitle(column)} style={style} onClear={onClear}>
      <label htmlFor={fieldId} className="table-filter-label">
        {NARROWING_COPY.contains}
      </label>
      <input id={fieldId} type="text" className="table-filter-field" autoComplete="off" value={text} onChange={(event) => onText(event.target.value)} />
    </PopoverFrame>
  );
}

interface Bound {
  readonly label: string;
  readonly value: string;
  readonly placeholder?: string;
  readonly onValue: (value: string) => void;
}

function BoundField({ label, value, placeholder, onValue }: Bound) {
  const fieldId = useId();
  return (
    <div className="table-filter-bound">
      <label htmlFor={fieldId} className="table-filter-label">
        {label}
      </label>
      <input id={fieldId} type="text" className="table-filter-field" autoComplete="off" value={value} placeholder={placeholder} onChange={(event) => onValue(event.target.value)} />
    </div>
  );
}

interface RangeProps {
  readonly column: string;
  readonly low: string;
  readonly high: string;
  readonly style: CSSProperties;
  readonly onLow: (value: string) => void;
  readonly onHigh: (value: string) => void;
  readonly onClear: () => void;
}

/** A number column's filter: an inclusive range, either end open; a row with no value is left out. */
export function NumberFilterPopover({ column, unit, low, high, style, onLow, onHigh, onClear }: RangeProps & { readonly unit: string | undefined }) {
  return (
    <PopoverFrame title={numberFilterTitle(column, unit)} style={style} onClear={onClear}>
      <div className="table-filter-range">
        <BoundField label={NARROWING_COPY.minimum} value={low} onValue={onLow} />
        <BoundField label={NARROWING_COPY.maximum} value={high} onValue={onHigh} />
      </div>
      <p className="table-filter-hint">{NARROWING_COPY.noValueLeftOut}</p>
    </PopoverFrame>
  );
}

/** A time column's filter: From and To, either one "Any time". `note` says how the times are read. */
export function DateFilterPopover({ column, low, high, style, note, onLow, onHigh, onClear }: RangeProps & { readonly note: string }) {
  return (
    <PopoverFrame title={column} note={note} style={style} onClear={onClear}>
      <div className="table-filter-dates">
        <BoundField label={NARROWING_COPY.from} value={low} placeholder={NARROWING_COPY.anyTime} onValue={onLow} />
        <BoundField label={NARROWING_COPY.to} value={high} placeholder={NARROWING_COPY.anyTime} onValue={onHigh} />
      </div>
    </PopoverFrame>
  );
}

const choiceLabel = (choice: ValueChoice): string => ('value' in choice ? choice.value : choice.blank === 'empty' ? COLUMN_COPY.empty : COLUMN_COPY.notMapped);

interface ValuesProps {
  readonly column: string;
  readonly entries: readonly ValueEntry[];
  readonly chosen: readonly ValueChoice[];
  readonly style: CSSProperties;
  readonly onChosen: (chosen: readonly ValueChoice[]) => void;
  readonly onClear: () => void;
}

/** A values column's filter: a box for each loaded value with how many rows hold it; ticking boxes lists the rows holding one of them. */
export function ValuesFilterPopover({ column, entries, chosen, style, onChosen, onClear }: ValuesProps) {
  const ticked = new Set(chosen.map(choiceKey));
  const toggle = (choice: ValueChoice): void => {
    const key = choiceKey(choice);
    onChosen(ticked.has(key) ? chosen.filter((other) => choiceKey(other) !== key) : [...chosen, choice]);
  };
  return (
    <PopoverFrame title={valuesFilterTitle(column)} note={NARROWING_COPY.loadedCounts} style={style} onClear={onClear}>
      <ul className="table-filter-values">
        {entries.map((entry) => (
          <li key={choiceKey(entry.choice)} className="table-filter-value" data-blank={'blank' in entry.choice ? '' : undefined}>
            <label className="table-filter-choice">
              <input type="checkbox" checked={ticked.has(choiceKey(entry.choice))} onChange={() => toggle(entry.choice)} />
              <span className="table-filter-choice-text">{choiceLabel(entry.choice)}</span>
            </label>
            <span className="table-filter-count">{formatNumber(entry.count)}</span>
          </li>
        ))}
      </ul>
    </PopoverFrame>
  );
}
