import type { RefObject } from 'react';
import { InspectButton, ObservedTime, Value } from './cells.js';
import { inspectName, TABLE_COPY } from './copy.js';
import type { RelationshipRow } from './row-model.js';
import type { Column } from './row-table.js';
import { SelectableTable } from './selectable-table.js';
import { relationshipName } from './selected-rows.js';

const COLUMNS: readonly Column<RelationshipRow>[] = [
  { header: TABLE_COPY.relationship, names: true, cell: (row) => <span className="table-value">{row.name}</span> },
  { header: TABLE_COPY.from, className: 'table-cell-end', cell: (row) => <Value value={row.from} /> },
  { header: TABLE_COPY.to, className: 'table-cell-end', cell: (row) => <Value value={row.to} /> },
  { header: TABLE_COPY.origin, className: 'table-cell-muted', cell: (row) => row.origin },
  { header: TABLE_COPY.lastObserved, className: 'table-cell-time', cell: (row) => <ObservedTime instant={row.lastObserved} /> },
  { header: '', headerName: TABLE_COPY.inspectColumn, className: 'table-cell-inspect', cell: (row) => <InspectButton name={inspectName(relationshipName(row))} /> },
];

export function RelationshipTable({ rows, label, scroller }: { readonly rows: readonly RelationshipRow[]; readonly label: string; readonly scroller: RefObject<HTMLElement | null> }) {
  return <SelectableTable label={label} layout="table-relationships" columns={COLUMNS} rows={rows} scroller={scroller} />;
}
