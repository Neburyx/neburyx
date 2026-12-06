import { cutBandOf } from './cut-counts.js';
import { Fragment, type RefObject } from 'react';
import type { GraphNode, SourceProfile } from '@neburyx/contracts';
import { InspectButton, ObservedTime, PropertyValue, Value } from './cells.js';
import { COLUMN_COPY } from './column-copy.js';
import type { ColumnSpec } from './columns.js';
import { inspectName, showRelationshipsOf, TABLE_COPY } from './copy.js';
import { entityPropertyCell, isNumericColumn } from './property-cells.js';
import type { EntityRow } from './row-model.js';
import { withMask, type Column, type ColumnFilterSpec, type Funnels } from './row-table.js';
import { propertyFilter } from './filter-kind.js';
import { NARROWING_COPY } from './narrowing-copy.js';
import { SelectableTable } from './selectable-table.js';
import type { TableGroups } from './table-lines.js';
import { NameLink } from './table-link.js';
import { blankKey, cutKey, instantKey, numberKey, propertySortKind, textKey } from './sort-keys.js';
import { keyPropertyKey, keyPropertyKinds, propertyCellKey } from './sort-rules.js';
import { amountCell } from './number-format.js';
import type { TableSort } from '../state/presentation-state.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { formatNumber } from '../workspace/scope-text.js';

const TEXT: ColumnFilterSpec = { kind: 'text', keptUnderMask: true };
const VALUES: ColumnFilterSpec = { kind: 'values' };
const UTC_DATES: ColumnFilterSpec = { kind: 'date', note: NARROWING_COPY.utc };

const KEY_PROPERTY: Column<EntityRow> = {
  id: 'keyProperty',
  filter: TEXT,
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
  { id: 'entity', header: TABLE_COPY.entity, className: 'table-cell-id', names: true, filter: TEXT, cell: (row) => <NameLink value={row.title} item={row.key} step="drill" tip={showRelationshipsOf(row.title.text)} />, sortKey: (row) => (row.title.masked ? blankKey('masked') : row.title.cut !== undefined ? cutKey(row.title.text, row.title.cut.limit) : textKey(row.title.text)) },
  { id: 'type', header: TABLE_COPY.type, filter: VALUES, cell: (row) => row.typeName, sortKey: (row) => textKey(row.typeName) },
  KEY_PROPERTY,
  { id: 'lastObserved', header: TABLE_COPY.lastObserved, headerName: TABLE_COPY.lastObservedName, tip: COLUMN_COPY.lastObservedTip, className: 'table-cell-time', filter: UTC_DATES, cell: (row) => <ObservedTime instant={row.lastObserved} />, sortKey: (row) => (row.lastObserved === undefined ? blankKey('empty') : instantKey(row.lastObserved, formatUtcUnzoned(row.lastObserved))) },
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
    filter: propertyFilter(kind, spec.property?.unit),
    cell: (row) => {
      const node = context.byKey.get(row.key);
      if (node === undefined) return null;
      const cell = entityPropertyCell(node, context.profile, key);
      return <PropertyValue cell={amount ? amountCell(cell, node.properties.find((property) => property.key === key)) : cell} row={row.key} column={spec.id} />;
    },
    sortKey: (row) => {
      const node = context.byKey.get(row.key);
      return node === undefined ? blankKey('unavailable') : propertyCellKey(entityPropertyCell(node, context.profile, key), node.properties.find((property) => property.key === key), kind);
    },
  };
}

/** The columns of the Entities tab, each with its cell and the key it sorts by. */
export function entityColumns(shown: readonly ColumnSpec[], context: EntityColumnsContext): readonly Column<EntityRow>[] {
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
    { id: 'source', header: COLUMN_COPY.source, className: 'table-cell-muted', filter: VALUES, cell: () => context.sourceName, sortKey: () => textKey(context.sourceName) },
    { id: 'neighbors', header: COLUMN_COPY.neighbors, className: 'table-cell-muted table-cell-number', filter: { kind: 'number' }, cell: (row) => formatNumber(neighbors(row)), sortKey: (row) => numberKey(neighbors(row), formatNumber(neighbors(row))) },
  ];
  const properties = shown.flatMap((spec) => (spec.property === undefined ? [] : [propertyColumn(spec, spec.property.key, context)]));
  return withMask([...COLUMNS.map((column) => (column.id === KEY_PROPERTY.id ? keyProperty : column)), ...extra, ...properties], context.masked);
}

interface EntityTableProps {
  /** The rows in the tab's order. */
  readonly rows: readonly EntityRow[];
  readonly columns: readonly Column<EntityRow>[];
  readonly label: string;
  readonly scroller: RefObject<HTMLElement | null>;
  readonly shown: readonly ColumnSpec[];
  readonly compact: boolean;
  readonly sort: TableSort | undefined;
  readonly onSort: (column: string, name: string) => void;
  readonly funnels: Funnels;
  readonly onEmptied: () => boolean;
  readonly groups: TableGroups<EntityRow> | undefined;
}

export function EntityTable({ rows, columns, label, scroller, shown, compact, sort, onSort, funnels, onEmptied, groups }: EntityTableProps) {
  return <SelectableTable label={label} layout="table-entities" columns={columns} inspect={INSPECT} shown={shown} compact={compact} rows={rows} scroller={scroller} sort={sort} onSort={onSort} funnels={funnels} onEmptied={onEmptied} groups={groups} band={groups === undefined ? cutBandOf(rows, columns, shown, sort) : undefined} />;
}
