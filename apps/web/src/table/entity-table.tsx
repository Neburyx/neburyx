import { Fragment, useMemo, type RefObject } from 'react';
import type { GraphNode, SourceProfile } from '@neburyx/contracts';
import { InspectButton, ObservedTime, PropertyValue, Value } from './cells.js';
import { COLUMN_COPY } from './column-copy.js';
import type { ColumnSpec } from './columns.js';
import { inspectName, showRelationshipsOf, TABLE_COPY } from './copy.js';
import { entityPropertyCell, isNumericColumn } from './property-cells.js';
import type { EntityRow } from './row-model.js';
import { withMask, type Column } from './row-table.js';
import { SelectableTable } from './selectable-table.js';
import { NameLink } from './table-link.js';
import { blankKey, instantKey, numberKey, propertySortKind, sortedRows, textKey } from './sort-keys.js';
import { keyPropertyKey, keyPropertyKinds, propertyCellKey } from './sort-rules.js';
import { amountCell } from './number-format.js';
import type { TableSort } from '../state/presentation-state.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { formatNumber } from '../workspace/scope-text.js';

const KEY_PROPERTY: Column<EntityRow> = {
  id: 'keyProperty',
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
};

const COLUMNS: readonly Column<EntityRow>[] = [
  { id: 'entity', header: TABLE_COPY.entity, className: 'table-cell-id', names: true, cell: (row) => <NameLink value={row.title} item={row.key} step="drill" tip={showRelationshipsOf(row.title.text)} />, sortKey: (row) => (row.title.masked ? blankKey('masked') : textKey(row.title.text)) },
  { id: 'type', header: TABLE_COPY.type, cell: (row) => row.typeName, sortKey: (row) => textKey(row.typeName) },
  KEY_PROPERTY,
  { id: 'lastObserved', header: TABLE_COPY.lastObserved, headerName: TABLE_COPY.lastObservedName, tip: COLUMN_COPY.lastObservedTip, className: 'table-cell-time', cell: (row) => <ObservedTime instant={row.lastObserved} />, sortKey: (row) => (row.lastObserved === undefined ? blankKey('empty') : instantKey(row.lastObserved, formatUtcUnzoned(row.lastObserved))) },
];

const INSPECT: Column<EntityRow> = { id: 'inspect', header: '', headerName: TABLE_COPY.inspectColumn, className: 'table-cell-inspect', cell: (row) => <InspectButton name={inspectName(row.title.text)} /> };

/** What the columns past the built-in ones read: the loaded entities by key, their loaded neighbours, the source's name and the profile. */
export interface EntityColumnsContext {
  readonly byKey: ReadonlyMap<string, GraphNode>;
  readonly neighbors: ReadonlyMap<string, number>;
  readonly sourceName: string;
  readonly profile: SourceProfile | undefined;
  /** The columns that offer no sort because of the mask. */
  readonly masked: ReadonlySet<string>;
}

function propertyColumn(spec: ColumnSpec, key: string, context: EntityColumnsContext): Column<EntityRow> {
  const declared = (context.profile?.entityTypes ?? []).filter((type) => type.properties.includes(key)).map((type) => type.filterKinds?.[key]);
  const values = [...context.byKey.values()].map((node) => node.properties.find((property) => property.key === key));
  const numeric = isNumericColumn(declared, values);
  const kind = propertySortKind(declared, values);
  // an amount, a number column whose heading shows a unit, takes separators; an identifier without a unit stays as written
  const amount = numeric && spec.property?.unit !== undefined;
  return {
    id: spec.id,
    header: spec.label,
    className: numeric ? 'table-cell-muted table-cell-number' : 'table-cell-muted',
    cell: (row) => {
      const node = context.byKey.get(row.key);
      if (node === undefined) return null;
      const cell = entityPropertyCell(node, context.profile, key);
      return <PropertyValue cell={amount ? amountCell(cell, node.properties.find((property) => property.key === key)) : cell} />;
    },
    sortKey: (row) => {
      const node = context.byKey.get(row.key);
      return node === undefined ? blankKey('unavailable') : propertyCellKey(entityPropertyCell(node, context.profile, key), node.properties.find((property) => property.key === key), kind);
    },
  };
}

function entityColumns(shown: readonly ColumnSpec[], context: EntityColumnsContext): readonly Column<EntityRow>[] {
  const kinds = keyPropertyKinds(context.profile, [...context.byKey.values()]);
  const keyProperty: Column<EntityRow> = {
    ...KEY_PROPERTY,
    sortKey: (row) => {
      const node = context.byKey.get(row.key);
      return node === undefined ? blankKey('unavailable') : keyPropertyKey(node, context.profile, kinds);
    },
  };
  const neighbors = (row: EntityRow): number => context.neighbors.get(row.key) ?? 0;
  const extra: Column<EntityRow>[] = [
    { id: 'source', header: COLUMN_COPY.source, className: 'table-cell-muted', cell: () => context.sourceName, sortKey: () => textKey(context.sourceName) },
    { id: 'neighbors', header: COLUMN_COPY.neighbors, className: 'table-cell-muted table-cell-number', cell: (row) => formatNumber(neighbors(row)), sortKey: (row) => numberKey(neighbors(row), formatNumber(neighbors(row))) },
  ];
  const properties = shown.flatMap((spec) => (spec.property === undefined ? [] : [propertyColumn(spec, spec.property.key, context)]));
  return withMask([...COLUMNS.map((column) => (column.id === KEY_PROPERTY.id ? keyProperty : column)), ...extra, ...properties], context.masked);
}

interface EntityTableProps {
  readonly rows: readonly EntityRow[];
  readonly label: string;
  readonly scroller: RefObject<HTMLElement | null>;
  readonly shown: readonly ColumnSpec[];
  readonly compact: boolean;
  readonly context: EntityColumnsContext;
  readonly sort: TableSort | undefined;
  readonly onSort: (column: string, name: string) => void;
}

export function EntityTable({ rows, label, scroller, shown, compact, context, sort, onSort }: EntityTableProps) {
  const columns = useMemo(() => entityColumns(shown, context), [shown, context]);
  const ordered = useMemo(() => sortedRows(rows, columns, sort), [rows, columns, sort]);
  return <SelectableTable label={label} layout="table-entities" columns={columns} inspect={INSPECT} shown={shown} compact={compact} rows={ordered} scroller={scroller} sort={sort} onSort={onSort} />;
}
