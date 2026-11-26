import { Fragment, type RefObject } from 'react';
import { InspectButton, ObservedTime, Value } from './cells.js';
import { inspectName, TABLE_COPY } from './copy.js';
import type { EntityRow } from './row-model.js';
import type { Column } from './row-table.js';
import { SelectableTable } from './selectable-table.js';

const COLUMNS: readonly Column<EntityRow>[] = [
  { header: TABLE_COPY.entity, className: 'table-cell-id', names: true, cell: (row) => <Value value={row.title} /> },
  { header: TABLE_COPY.type, cell: (row) => row.typeName },
  {
    header: TABLE_COPY.keyProperty,
    className: 'table-cell-muted',
    cell: (row) =>
      row.keyValues.map((value, at) => (
        // the same value can stand twice, so the place is what tells the values apart
        <Fragment key={at}>
          {at === 0 ? null : ' · '}
          <Value value={value} />
        </Fragment>
      )),
  },
  { header: TABLE_COPY.lastObserved, headerName: TABLE_COPY.lastObservedName, className: 'table-cell-time', cell: (row) => <ObservedTime instant={row.lastObserved} /> },
  { header: '', headerName: TABLE_COPY.inspectColumn, className: 'table-cell-inspect', cell: (row) => <InspectButton name={inspectName(row.title.text)} /> },
];

export function EntityTable({ rows, label, scroller }: { readonly rows: readonly EntityRow[]; readonly label: string; readonly scroller: RefObject<HTMLElement | null> }) {
  return <SelectableTable label={label} layout="table-entities" columns={COLUMNS} rows={rows} scroller={scroller} />;
}
