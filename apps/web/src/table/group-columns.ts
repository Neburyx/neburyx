import type { GraphEdge, GraphNode, GraphProperty, SourceProfile } from '@neburyx/contracts';
import { COLUMN_COPY } from './column-copy.js';
import { GROUP_COPY } from './group-copy.js';
import { NO_GROUPING, type GroupChoice } from './group-by.js';
import { summarisedColumns, summaryLines, type SummaryCell, type SummaryColumn } from './group-summary.js';
import { entityPropertyCell, isNumericColumn, relationshipPropertyCell, relationshipRowsOf, type PropertyCell } from './property-cells.js';
import type { PropertyColumn } from './property-columns.js';
import { propertySpec, type ColumnSpec } from './columns.js';
import { propertyGroupCell, type GroupCell, type RowGroup } from './row-groups.js';
import { propertySortKind } from './sort-keys.js';

/** How a tab's rows read a property: each row's cell and value, what the listing types declare its kind to be, and its loaded values. */
export interface PropertyReader {
  cell(key: string, item: string): { readonly cell: PropertyCell; readonly property: GraphProperty | undefined; readonly id?: string | undefined } | undefined;
  declared(key: string): readonly (string | undefined)[];
  values(key: string): readonly (GraphProperty | undefined)[];
}

/** The Entities tab's reader over the loaded entities, by item key. */
export function entityReader(profile: SourceProfile | undefined, byKey: ReadonlyMap<string, GraphNode>): PropertyReader {
  return {
    cell(key, item) {
      const node = byKey.get(item);
      return node === undefined ? undefined : { cell: entityPropertyCell(node, profile, key), property: node.properties.find((property) => property.key === key), id: node.ref.stableId };
    },
    declared: (key) => (profile?.entityTypes ?? []).filter((type) => type.properties.includes(key)).map((type) => type.filterKinds?.[key]),
    values: (key) => [...byKey.values()].map((node) => node.properties.find((property) => property.key === key)),
  };
}

/** The Relationships tab's reader over the loaded relationships, by item key. */
export function relationshipReader(profile: SourceProfile | undefined, byKey: ReadonlyMap<string, GraphEdge>): PropertyReader {
  return {
    cell(key, item) {
      const edge = byKey.get(item);
      return edge === undefined ? undefined : { cell: relationshipPropertyCell(edge, profile, key), property: edge.properties.find((property) => property.key === key) };
    },
    declared: (key) => (profile === undefined ? [] : [...byKey.values()].flatMap((edge) => relationshipRowsOf(profile, edge)).filter((row) => row.properties.includes(key)).map((row) => row.filterKinds?.[key])),
    values: (key) => [...byKey.values()].map((edge) => edge.properties.find((property) => property.key === key)),
  };
}

/**
 * What **Group by** offers on a tab: None, the type (on the Relationships tab, the relationship), then every property the loaded types list, shown or not, as the Columns menu
 * names it; a property whose column the mask rule takes (a masked value in a listed row, or personal data while the mask is on) is left out.
 */
export function groupChoices(tab: 'entities' | 'relationships', properties: readonly PropertyColumn[], masked: ReadonlySet<string>): readonly GroupChoice[] {
  return [
    { id: NO_GROUPING, name: GROUP_COPY.none },
    { id: 'type', name: tab === 'entities' ? GROUP_COPY.type : GROUP_COPY.relationship },
    ...properties
      .map((property) => ({ property, id: propertySpec(property).id }))
      .filter(({ id }) => !masked.has(id))
      .map(({ property, id }): GroupChoice => ({ id, name: property.label ?? property.key, unit: property.unit, ...(property.label === undefined ? { key: true as const } : {}) })),
  ];
}

/** Where each row goes when grouped by a property, read as the property's kind, a number group named as its cells write it; a row whose item is gone is unavailable. */
export function propertyGrouper(reader: PropertyReader, property: PropertyColumn): (item: string) => GroupCell {
  const { key } = property;
  const kind = propertySortKind(reader.declared(key), reader.values(key));
  // an amount's cells carry separators; an identifier without a unit stays as written
  const amount = property.unit !== undefined && isNumericColumn(reader.declared(key), reader.values(key));
  return (item) => {
    const read = reader.cell(key, item);
    return read === undefined ? { kind: 'blank', blank: 'unavailable' } : propertyGroupCell(read.cell, read.property, kind, amount, { item, id: read.id });
  };
}

const summaryCell = (read: ReturnType<PropertyReader['cell']>): SummaryCell => {
  if (read === undefined) return { kind: 'unavailable' };
  const { cell, property } = read;
  if (cell.kind === 'word') return { kind: cell.text === COLUMN_COPY.notMapped ? 'notMapped' : cell.text === COLUMN_COPY.unavailable ? 'unavailable' : 'empty' };
  return { kind: 'value', value: property?.value };
};

/**
 * Each group row's summary lines, by the group's key: one for each shown numeric property column, by its name with the unit every listing type agrees on, less the columns the
 * mask rule takes, which get no line and no count in any group.
 */
export function groupSummaries<Row extends { readonly key: string }>(reader: PropertyReader, shown: readonly ColumnSpec[], masked: ReadonlySet<string>): (groups: readonly RowGroup<Row>[]) => ReadonlyMap<string, readonly string[]> {
  const numeric = shown.flatMap((spec) => (spec.property !== undefined && isNumericColumn(reader.declared(spec.property.key), reader.values(spec.property.key)) ? [{ id: spec.id, property: spec.property }] : []));
  const summarised = summarisedColumns(numeric, masked);
  const columns = summarised.map(({ property }): SummaryColumn => ({ name: property.label ?? property.key, unit: property.unit }));
  return (groups) => new Map(groups.map((group) => [group.key, summaryLines(columns, (at) => group.rows.map((row) => summaryCell(reader.cell(summarised[at]?.property.key ?? '', row.key))))]));
}
