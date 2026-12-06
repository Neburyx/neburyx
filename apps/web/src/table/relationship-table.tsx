import { cutBandOf } from './cut-counts.js';
import type { RefObject } from 'react';
import type { GraphEdge, SourceProfile } from '@neburyx/contracts';
import { useClientState } from '../state/context.js';
import { isSourceChanged } from '../state/investigation-state.js';
import { useStoreSelector } from '../state/store.js';
import { InspectButton, ObservedTime, PropertyValue } from './cells.js';
import { COLUMN_COPY } from './column-copy.js';
import type { ColumnSpec } from './columns.js';
import { inspectName, openInEntities, TABLE_COPY } from './copy.js';
import { isNumericColumn, relationshipPropertyCell, relationshipRowsOf } from './property-cells.js';
import type { CellValue, RelationshipRow } from './row-model.js';
import { withMask, type Column, type ColumnFilterSpec, type Funnels } from './row-table.js';
import { propertyFilter } from './filter-kind.js';
import { NARROWING_COPY } from './narrowing-copy.js';
import { blankKey, cutKey, instantKey, propertySortKind, textKey, wordsKey, type SortKey } from './sort-keys.js';
import { propertyCellKey } from './sort-rules.js';
import { amountCell } from './number-format.js';
import type { TableSort } from '../state/presentation-state.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { SelectableTable } from './selectable-table.js';
import type { TableGroups } from './table-lines.js';
import { relationshipName } from './selected-rows.js';
import { NameLink } from './table-link.js';

/** An end is ordered by its shown title; a masked title stands after the others. */
const endKey = (end: CellValue): SortKey => (end.masked ? blankKey('masked') : end.cut !== undefined ? cutKey(end.text, end.cut.limit) : textKey(end.text));

const TEXT: ColumnFilterSpec = { kind: 'text', keptUnderMask: true };
const VALUES: ColumnFilterSpec = { kind: 'values' };

/** The kind an origin is chosen by in a values filter: "Aggregate · 42 members · exact" is an Aggregate. */
const originKind = (origin: string): string => origin.split(' · ')[0] ?? origin;

const COLUMNS: readonly Column<RelationshipRow>[] = [
  { id: 'relationship', header: TABLE_COPY.relationship, names: true, filter: VALUES, cell: (row) => <span className="table-value">{row.name}</span>, sortKey: (row) => textKey(row.name) },
  { id: 'from', header: TABLE_COPY.from, className: 'table-cell-end', filter: TEXT, cell: (row) => <NameLink value={row.from} item={row.fromKey} step="open" tip={openInEntities(row.from.text)} />, sortKey: (row) => endKey(row.from) },
  { id: 'to', header: TABLE_COPY.to, className: 'table-cell-end', filter: TEXT, cell: (row) => <NameLink value={row.to} item={row.toKey} step="open" tip={openInEntities(row.to.text)} />, sortKey: (row) => endKey(row.to) },
  // an origin is ordered by its words, so an aggregate's count, exact or not, never places it by a number
  { id: 'origin', header: TABLE_COPY.origin, className: 'table-cell-muted', filter: VALUES, cell: (row) => row.origin, sortKey: (row) => wordsKey(row.origin), cellKey: (row) => ({ kind: 'text', value: row.origin, text: row.origin, choice: originKind(row.origin) }) },
  { id: 'lastObserved', header: TABLE_COPY.lastObserved, className: 'table-cell-time', filter: { kind: 'date', note: NARROWING_COPY.utc }, cell: (row) => <ObservedTime instant={row.lastObserved} />, sortKey: (row) => (row.lastObserved === undefined ? blankKey('empty') : instantKey(row.lastObserved, formatUtcUnzoned(row.lastObserved))) },
];

const INSPECT: Column<RelationshipRow> = { id: 'inspect', header: '', headerName: TABLE_COPY.inspectColumn, className: 'table-cell-inspect', cell: (row) => <InspectButton name={inspectName(relationshipName(row))} /> };

/** The same closing column without its control, where the source was re-pointed or removed and no evidence can be opened. */
const NO_INSPECT: Column<RelationshipRow> = { ...INSPECT, cell: () => null };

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
    filter: propertyFilter(kind, spec.property?.unit),
    cell: (row) => {
      const edge = context.byKey.get(row.key);
      if (edge === undefined) return null;
      const cell = relationshipPropertyCell(edge, profile, key);
      return <PropertyValue cell={amount ? amountCell(cell, edge.properties.find((property) => property.key === key)) : cell} row={row.key} column={spec.id} />;
    },
    sortKey: (row) => {
      const edge = context.byKey.get(row.key);
      return edge === undefined ? blankKey('unavailable') : propertyCellKey(relationshipPropertyCell(edge, profile, key), edge.properties.find((property) => property.key === key), kind);
    },
  };
}

/** The columns of the Relationships tab, each with its cell and the key it sorts by. */
export function relationshipColumns(shown: readonly ColumnSpec[], context: RelationshipColumnsContext): readonly Column<RelationshipRow>[] {
  const source: Column<RelationshipRow> = { id: 'source', header: COLUMN_COPY.source, className: 'table-cell-muted', filter: VALUES, cell: () => context.sourceName, sortKey: () => textKey(context.sourceName) };
  const properties = shown.flatMap((spec) => (spec.property === undefined ? [] : [propertyColumn(spec, spec.property.key, context)]));
  return withMask([...COLUMNS, source, ...properties], context.masked);
}

interface RelationshipTableProps {
  /** The rows in the tab's order. */
  readonly rows: readonly RelationshipRow[];
  readonly columns: readonly Column<RelationshipRow>[];
  readonly label: string;
  readonly scroller: RefObject<HTMLElement | null>;
  readonly shown: readonly ColumnSpec[];
  readonly compact: boolean;
  readonly sort: TableSort | undefined;
  readonly onSort: (column: string, name: string) => void;
  readonly funnels: Funnels;
  readonly onEmptied: () => boolean;
  readonly groups: TableGroups<RelationshipRow> | undefined;
}

export function RelationshipTable({ rows, columns, label, scroller, shown, compact, sort, onSort, funnels, onEmptied, groups }: RelationshipTableProps) {
  const state = useClientState();
  const changed = useStoreSelector(state.investigation, (held) => isSourceChanged(held.record?.sourceState));
  return <SelectableTable label={label} layout="table-relationships" columns={columns} inspect={changed ? NO_INSPECT : INSPECT} shown={shown} compact={compact} rows={rows} scroller={scroller} sort={sort} onSort={onSort} funnels={funnels} onEmptied={onEmptied} groups={groups} band={groups === undefined ? cutBandOf(rows, columns, shown, sort) : undefined} />;
}
