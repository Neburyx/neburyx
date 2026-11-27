import { useMemo, type RefObject } from 'react';
import type { GraphEdge, SourceProfile } from '@neburyx/contracts';
import { InspectButton, ObservedTime, PropertyValue } from './cells.js';
import { COLUMN_COPY } from './column-copy.js';
import type { ColumnSpec } from './columns.js';
import { inspectName, openInEntities, TABLE_COPY } from './copy.js';
import { isNumericColumn, relationshipPropertyCell, relationshipRowsOf } from './property-cells.js';
import type { RelationshipRow } from './row-model.js';
import type { Column } from './row-table.js';
import { SelectableTable } from './selectable-table.js';
import { relationshipName } from './selected-rows.js';
import { NameLink } from './table-link.js';

const COLUMNS: readonly Column<RelationshipRow>[] = [
  { id: 'relationship', header: TABLE_COPY.relationship, names: true, cell: (row) => <span className="table-value">{row.name}</span> },
  { id: 'from', header: TABLE_COPY.from, className: 'table-cell-end', cell: (row) => <NameLink value={row.from} item={row.fromKey} step="open" tip={openInEntities(row.from.text)} /> },
  { id: 'to', header: TABLE_COPY.to, className: 'table-cell-end', cell: (row) => <NameLink value={row.to} item={row.toKey} step="open" tip={openInEntities(row.to.text)} /> },
  { id: 'origin', header: TABLE_COPY.origin, className: 'table-cell-muted', cell: (row) => row.origin },
  { id: 'lastObserved', header: TABLE_COPY.lastObserved, className: 'table-cell-time', cell: (row) => <ObservedTime instant={row.lastObserved} /> },
];

const INSPECT: Column<RelationshipRow> = { id: 'inspect', header: '', headerName: TABLE_COPY.inspectColumn, className: 'table-cell-inspect', cell: (row) => <InspectButton name={inspectName(relationshipName(row))} /> };

/** What the columns past the built-in ones read: the loaded relationships by key, the source's name and the profile. */
export interface RelationshipColumnsContext {
  readonly byKey: ReadonlyMap<string, GraphEdge>;
  readonly sourceName: string;
  readonly profile: SourceProfile | undefined;
}

function propertyColumn(spec: ColumnSpec, key: string, context: RelationshipColumnsContext): Column<RelationshipRow> {
  const { profile } = context;
  const declared = profile === undefined ? [] : [...context.byKey.values()].flatMap((edge) => relationshipRowsOf(profile, edge)).filter((row) => row.properties.includes(key)).map((row) => row.filterKinds?.[key]);
  const values = [...context.byKey.values()].map((edge) => edge.properties.find((property) => property.key === key));
  const numeric = isNumericColumn(declared, values);
  return {
    id: spec.id,
    header: spec.label,
    className: numeric ? 'table-cell-muted table-cell-number' : 'table-cell-muted',
    cell: (row) => {
      const edge = context.byKey.get(row.key);
      return edge === undefined ? null : <PropertyValue cell={relationshipPropertyCell(edge, profile, key)} />;
    },
  };
}

function relationshipColumns(shown: readonly ColumnSpec[], context: RelationshipColumnsContext): readonly Column<RelationshipRow>[] {
  const source: Column<RelationshipRow> = { id: 'source', header: COLUMN_COPY.source, className: 'table-cell-muted', cell: () => context.sourceName };
  const properties = shown.flatMap((spec) => (spec.property === undefined ? [] : [propertyColumn(spec, spec.property.key, context)]));
  return [...COLUMNS, source, ...properties];
}

export function RelationshipTable({ rows, label, scroller, shown, compact, context }: { readonly rows: readonly RelationshipRow[]; readonly label: string; readonly scroller: RefObject<HTMLElement | null>; readonly shown: readonly ColumnSpec[]; readonly compact: boolean; readonly context: RelationshipColumnsContext }) {
  const columns = useMemo(() => relationshipColumns(shown, context), [shown, context]);
  return <SelectableTable label={label} layout="table-relationships" columns={columns} inspect={INSPECT} shown={shown} compact={compact} rows={rows} scroller={scroller} />;
}
