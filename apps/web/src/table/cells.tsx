import { formatUtcUnzoned } from '../sources/health-facts.js';
import { TABLE_COPY } from './copy.js';
import { useMatchedLimit } from './cut-match-context.js';
import { matchedInStart } from './narrowing-copy.js';
import { leftOutCell } from './cut-copy.js';
import { CutMark } from './cut-mark.js';
import type { PropertyCell } from './property-cells.js';
import type { CellValue } from './row-model.js';

export function Value({ value }: { readonly value: CellValue }) {
  if (value.cut !== undefined && !value.masked) {
    return value.leftOut === true ? (
      <span className="table-value table-left-out">{leftOutCell(value.cut.limit)}</span>
    ) : (
      <>
        <span className="table-value">{value.text}</span>
        <CutMark cut={value.cut} />
      </>
    );
  }
  return (
    <>
      <span className="table-value">{value.text}</span>
      {value.masked ? <span className="table-chip">{TABLE_COPY.masked}</span> : null}
    </>
  );
}

/** A property column's cell: the value with its mask chip, or the grey word that says why there is none. */
export function PropertyValue({ cell, row, column }: { readonly cell: PropertyCell; readonly row?: string; readonly column?: string }) {
  const matched = useMatchedLimit(row ?? '', column ?? '');
  if (cell.kind !== 'value') return <span className="table-word">{cell.text}</span>;
  return (
    <>
      <Value value={cell.value} />
      {matched === undefined ? null : <span className="table-cut-matched">{matchedInStart(matched)}</span>}
    </>
  );
}

export function ObservedTime({ instant }: { readonly instant: number | undefined }) {
  return instant === undefined ? <span className="table-no-time">{TABLE_COPY.noTime}</span> : <>{formatUtcUnzoned(instant)}</>;
}

export function InspectButton({ name }: { readonly name: string }) {
  return (
    <button type="button" tabIndex={-1} className="table-inspect" aria-label={name}>
      {TABLE_COPY.inspect}
    </button>
  );
}
