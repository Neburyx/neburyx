import { Fragment } from 'react';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { inspectName, TABLE_COPY } from './copy.js';
import { MaskedChip } from './masked-chip.js';
import type { CellValue, EntityRow } from './row-model.js';

function Value({ value }: { readonly value: CellValue }) {
  return (
    <>
      <span className="table-value">{value.text}</span>
      {value.masked ? <MaskedChip /> : null}
    </>
  );
}

function Row({ row }: { readonly row: EntityRow }) {
  return (
    <div role="row" className="table-row">
      <span role="rowheader" className="table-cell table-cell-id">
        <Value value={row.title} />
      </span>
      <span role="cell" className="table-cell">
        {row.typeName}
      </span>
      <span role="cell" className="table-cell table-cell-muted">
        {row.keyValues.map((value, at) => (
          // the same value can stand twice, so the place is what tells the values apart
          <Fragment key={at}>
            {at === 0 ? null : ' · '}
            <Value value={value} />
          </Fragment>
        ))}
      </span>
      <span role="cell" className="table-cell table-cell-time">
        {row.lastObserved === undefined ? TABLE_COPY.noTime : formatUtcUnzoned(row.lastObserved)}
      </span>
      <span role="cell" className="table-cell table-cell-inspect">
        <button type="button" className="table-inspect" aria-disabled="true" aria-label={inspectName(row.title.text)}>
          {TABLE_COPY.inspect}
        </button>
      </span>
    </div>
  );
}

export function EntityTable({ rows, label }: { readonly rows: readonly EntityRow[]; readonly label: string }) {
  return (
    <div role="table" aria-label={label} className="table-grid">
      <div role="rowgroup" className="table-head">
        <div role="row" className="table-row table-row-head">
          <span role="columnheader" className="table-cell">
            {TABLE_COPY.entity}
          </span>
          <span role="columnheader" className="table-cell">
            {TABLE_COPY.type}
          </span>
          <span role="columnheader" className="table-cell">
            {TABLE_COPY.keyProperty}
          </span>
          <span role="columnheader" className="table-cell" aria-label={TABLE_COPY.lastObservedName}>
            {TABLE_COPY.lastObserved}
          </span>
          <span role="columnheader" className="table-cell table-cell-inspect" aria-label={TABLE_COPY.inspectColumn} />
        </div>
      </div>
      <div role="rowgroup">
        {rows.map((row) => (
          <Row key={row.key} row={row} />
        ))}
      </div>
    </div>
  );
}
