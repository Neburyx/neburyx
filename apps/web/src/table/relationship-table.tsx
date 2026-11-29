import { useMemo, type RefObject } from 'react';
import type { GraphEdge, SourceProfile } from '@neburyx/contracts';
import { InspectButton, ObservedTime, PropertyValue } from './cells.js';
import { COLUMN_COPY } from './column-copy.js';
import type { ColumnSpec } from './columns.js';
import { inspectName, openInEntities, TABLE_COPY } from './copy.js';
import { isNumericColumn, relationshipPropertyCell, relationshipRowsOf } from './property-cells.js';
import type { CellValue, RelationshipRow } from './row-model.js';
import { withMask, type Column } from './row-table.js';
import { blankKey, instantKey, propertySortKind, sortedRows, textKey, wordsKey, type SortKey } from './sort-keys.js';
import { propertyCellKey } from './sort-rules.js';
import { amountCell } from './number-format.js';
import type { TableSort } from '../state/presentation-state.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { SelectableTable } from './selectable-table.js';
import { relationshipName } from './selected-rows.js';
import { NameLink } from './table-link.js';

/** An end is ordered by its shown title; a masked title stands after the others. */
const endKey = (end: CellValue): SortKey => (end.masked ? blankKey('masked') : textKey(end.text));

const COLUMNS: readonly Column<RelationshipRow>[] = [
  { id: 'relationship', header: TABLE_COPY.relationship, names: true, cell: (row) => <span className="table-value">{row.name}</span>, sortKey: (row) => textKey(row.name) },
  { id: 'from', header: TABLE_COPY.from, className: 'table-cell-end', cell: (row) => <NameLink value={row.from} item={row.fromKey} step="open" tip={openInEntities(row.from.text)} />, sortKey: (row) => endKey(row.from) },
  { id: 'to', header: TABLE_COPY.to, className: 'table-cell-end', cell: (row) => <NameLink value={row.to} item={row.toKey} step="open" tip={openInEntities(row.to.text)} />, sortKey: (row) => endKey(row.to) },
  // an origin is ordered by its words, so an aggregate's count, exact or not, never places it by a number
  { id: 'origin', header: TABLE_COPY.origin, className: 'table-cell-muted', cell: (row) => row.origin, sortKey: (row) => wordsKey(row.origin) },
  { id: 'lastObserved', header: TABLE_COPY.lastObserved, className: 'table-cell-time', cell: (row) => <ObservedTime instant={row.lastObserved} />, sortKey: (row) => (row.lastObserved === undefined ? blankKey('empty') : instantKey(row.lastObserved, formatUtcUnzoned(row.lastObserved))) },
];

const INSPECT: Column<RelationshipRow> = { id: 'inspect', header: '', headerName: TABLE_COPY.inspectColumn, className: 'table-cell-inspect', cell: (row) => <InspectButton name={inspectName(relationshipName(row))} /> };

/** What the columns past the built-in ones read: the loaded relationships by key, the source's name and the profile. */
export interface RelationshipColumnsContext {
  readonly byKey: ReadonlyMap<string, GraphEdge>;
  readonly sourceName: string;
  readonly profile: SourceProfile | undefined;
  /** The columns that offer no sort because of the mask. */
  readonly masked: ReadonlySet<string>;
}

function propertyColumn(spec: ColumnSpec, key: string, context: RelationshipColumnsContext): Column<RelationshipRow> {
  const { profile } = context;
  const declared = profile === undefined ? [] : [...context.byKey.values()].flatMap((edge) => relationshipRowsOf(profile, edge)).filter((row) => row.properties.includes(key)).map((row) => row.filterKinds?.[key]);
  const values = [...context.byKey.values()].map((edge) => edge.properties.find((property) => property.key === key));
  const numeric = isNumericColumn(declared, values);
  const kind = propertySortKind(declared, values);
  // an amount, a number column whose heading shows a unit, takes separators; an identifier without a unit stays as written
  const amount = numeric && spec.property?.unit !== undefined;
  return {
    id: spec.id,
    header: spec.label,
    className: numeric ? 'table-cell-muted table-cell-number' : 'table-cell-muted',
    cell: (row) => {
      const edge = context.byKey.get(row.key);
      if (edge === undefined) return null;
      const cell = relationshipPropertyCell(edge, profile, key);
      return <PropertyValue cell={amount ? amountCell(cell, edge.properties.find((property) => property.key === key)) : cell} />;
    },
    sortKey: (row) => {
      const edge = context.byKey.get(row.key);
      return edge === undefined ? blankKey('unavailable') : propertyCellKey(relationshipPropertyCell(edge, profile, key), edge.properties.find((property) => property.key === key), kind);
    },
  };
}

function relationshipColumns(shown: readonly ColumnSpec[], context: RelationshipColumnsContext): readonly Column<RelationshipRow>[] {
  const source: Column<RelationshipRow> = { id: 'source', header: COLUMN_COPY.source, className: 'table-cell-muted', cell: () => context.sourceName, sortKey: () => textKey(context.sourceName) };
  const properties = shown.flatMap((spec) => (spec.property === undefined ? [] : [propertyColumn(spec, spec.property.key, context)]));
  return withMask([...COLUMNS, source, ...properties], context.masked);
}

interface RelationshipTableProps {
  readonly rows: readonly RelationshipRow[];
  readonly label: string;
  readonly scroller: RefObject<HTMLElement | null>;
  readonly shown: readonly ColumnSpec[];
  readonly compact: boolean;
  readonly context: RelationshipColumnsContext;
  readonly sort: TableSort | undefined;
  readonly onSort: (column: string, name: string) => void;
}

export function RelationshipTable({ rows, label, scroller, shown, compact, context, sort, onSort }: RelationshipTableProps) {
  const columns = useMemo(() => relationshipColumns(shown, context), [shown, context]);
  const ordered = useMemo(() => sortedRows(rows, columns, sort), [rows, columns, sort]);
  return <SelectableTable label={label} layout="table-relationships" columns={columns} inspect={INSPECT} shown={shown} compact={compact} rows={ordered} scroller={scroller} sort={sort} onSort={onSort} />;
}
