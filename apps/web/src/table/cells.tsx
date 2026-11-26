import { formatUtcUnzoned } from '../sources/health-facts.js';
import { TABLE_COPY } from './copy.js';
import type { CellValue } from './row-model.js';

export function Value({ value }: { readonly value: CellValue }) {
  return (
    <>
      <span className="table-value">{value.text}</span>
      {value.masked ? <span className="table-chip">{TABLE_COPY.masked}</span> : null}
    </>
  );
}

export function ObservedTime({ instant }: { readonly instant: number | undefined }) {
  return instant === undefined ? <span className="table-no-time">{TABLE_COPY.noTime}</span> : <>{formatUtcUnzoned(instant)}</>;
}

export function InspectButton({ name }: { readonly name: string }) {
  return (
    <button type="button" tabIndex={-1} className="table-inspect" aria-disabled="true" aria-label={name}>
      {TABLE_COPY.inspect}
    </button>
  );
}
