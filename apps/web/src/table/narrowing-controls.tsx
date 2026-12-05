import { useRef, type RefObject } from 'react';
import { cutNotTested, matchingRows, NARROWING_COPY } from './narrowing-copy.js';

interface SearchProps {
  readonly text: string;
  readonly onText: (text: string) => void;
  /** The field, so **Clear all** can put focus in it. */
  readonly fieldRef?: RefObject<HTMLInputElement | null>;
}

/** The tab's **Search rows** field; "×" clears it and gives the focus back to the field. */
export function SearchRows({ text, onText, fieldRef }: SearchProps) {
  const own = useRef<HTMLInputElement>(null);
  const field = fieldRef ?? own;
  return (
    <div className="table-search">
      <span className="table-search-icon" aria-hidden="true" />
      <input
        ref={field}
        type="text"
        className="table-search-field"
        aria-label={NARROWING_COPY.search}
        placeholder={NARROWING_COPY.search}
        autoComplete="off"
        value={text}
        onChange={(event) => onText(event.target.value)}
      />
      {text === '' ? null : (
        <button
          type="button"
          className="table-search-clear"
          aria-label={NARROWING_COPY.clearSearch}
          onClick={() => {
            onText('');
            field.current?.focus();
          }}
        >
          {NARROWING_COPY.clearSearchMark}
        </button>
      )}
    </div>
  );
}

interface CountProps {
  readonly listed: number;
  readonly shown: number;
  readonly onClearAll: () => void;
  /** How many rows a cut or left-out value kept from being tested; none when 0. */
  readonly untested?: number;
}

/** "n of m loaded rows" and **Clear all**, shown while the tab's search or a filter narrows its rows. */
export function NarrowingCount({ listed, shown, onClearAll, untested = 0 }: CountProps) {
  return (
    <>
      <span className="table-count">{matchingRows(listed, shown)}</span>
      {untested > 0 ? <span className="table-count table-cut-untested">{cutNotTested(untested)}</span> : null}
      <button type="button" className="table-clear-all" aria-label={NARROWING_COPY.clearAllName} onClick={onClearAll}>
        {NARROWING_COPY.clearAll}
      </button>
    </>
  );
}

/** What stands in place of rows when the canvas shows rows but the table's own search and filters leave none. */
export function NoMatch({ onClearAll }: { readonly onClearAll: () => void }) {
  return (
    <div className="table-empty table-no-match">
      <p className="table-empty-text">{NARROWING_COPY.noMatch}</p>
      <div className="table-empty-controls">
        <button type="button" className="secondary" aria-label={NARROWING_COPY.clearAllName} onClick={onClearAll}>
          {NARROWING_COPY.clearAll}
        </button>
      </div>
      <p className="table-empty-hint">{NARROWING_COPY.noMatchNote}</p>
    </div>
  );
}
