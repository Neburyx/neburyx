import { cutText } from '../cut/cut-label.js';
import type { GraphEdge, GraphNode, GraphProperty, SourceProfile } from '@neburyx/contracts';
import { isNotReadNode, isUnmappedNode } from '../draft/unmapped.js';
import { propertyText } from '../inspector/property-text.js';
import type { TableColumnChoices, TableSort, TableTab } from '../state/presentation-state.js';
import { COLUMN_COPY } from './column-copy.js';
import { propertySpec, type ColumnSpec } from './columns.js';
import type { PropertyCell } from './property-cells.js';
import { blankKey, cutKey, partsKey, propertySortKind, valueKey, type SortKey } from './sort-keys.js';

const columnOf = (key: string): string => propertySpec({ key }).id;
const KEY_PROPERTY = 'keyProperty';

/**
 * The columns of the Entities tab that offer no sort: one in which a listed row holds a masked value, and, while the mask is on, one whose property a type of the listed
 * rows marks as personal data, even where no row holds a value. **Key property** follows the same rule over the key properties of each row's type.
 */
export function maskedEntityColumns(listed: readonly GraphNode[], profile: SourceProfile | undefined, masking: boolean): ReadonlySet<string> {
  const masked = new Set<string>();
  const types = new Map((profile?.entityTypes ?? []).map((type) => [type.type, type]));
  for (const node of listed) {
    const type = isUnmappedNode(node) ? undefined : types.get(node.ref.entityType);
    const keys = type?.keyProperties ?? [];
    for (const property of node.properties) {
      if (!property.masked) continue;
      masked.add(columnOf(property.key));
      if (keys.includes(property.key)) masked.add(KEY_PROPERTY);
    }
    if (!masking || type === undefined) continue;
    for (const key of type.pii) {
      if (type.properties.includes(key)) masked.add(columnOf(key));
      if (keys.includes(key)) masked.add(KEY_PROPERTY);
    }
  }
  return masked;
}

/** The columns that hold personal data in any type of the profile: while the mask switch reads the graph again no row is listed, and these are the ones the mask hides. */
export function personalColumns(profile: SourceProfile | undefined): ReadonlySet<string> {
  const columns = new Set<string>();
  for (const type of profile?.entityTypes ?? []) {
    for (const key of type.pii) {
      columns.add(columnOf(key));
      if (type.keyProperties.includes(key)) columns.add(KEY_PROPERTY);
    }
  }
  return columns;
}

/** The columns of the Relationships tab that offer no sort: one in which a listed row holds a masked value. A relationship has no properties marked as personal data. */
export function maskedRelationshipColumns(listed: readonly GraphEdge[]): ReadonlySet<string> {
  return new Set(listed.flatMap((edge) => edge.properties.filter((property) => property.masked).map((property) => columnOf(property.key))));
}

/** What a property column's cell is ordered by: its value as the column's kind, or the blank its word names. */
export function propertyCellKey(cell: PropertyCell, property: GraphProperty | undefined, kind: ReturnType<typeof propertySortKind>): SortKey {
  if (cell.kind === 'word') return blankKey(cell.text === COLUMN_COPY.notMapped ? 'notMapped' : cell.text === COLUMN_COPY.unavailable ? 'unavailable' : 'empty');
  if (cell.value.masked || property === undefined) return blankKey('masked');
  if (cell.value.cut !== undefined) return cutKey(cell.value.text, cell.value.cut.limit);
  return valueKey(kind, property.value, cell.value.text);
}

/** The kind each key property of the profile is ordered as, read as a property column's kind is. */
export function keyPropertyKinds(profile: SourceProfile | undefined, loaded: readonly GraphNode[]): ReadonlyMap<string, ReturnType<typeof propertySortKind>> {
  const names = new Set((profile?.entityTypes ?? []).flatMap((type) => type.keyProperties));
  return new Map(
    [...names].map((name) => {
      const declared = (profile?.entityTypes ?? []).filter((type) => type.keyProperties.includes(name)).map((type) => type.filterKinds?.[name]);
      return [name, propertySortKind(declared, loaded.map((node) => node.properties.find((property) => property.key === name)))];
    }),
  );
}

/** What **Key property** orders a row by: its key values in turn, each by its kind, a part with no value as the word the cell shows. */
export function keyPropertyKey(node: GraphNode, profile: SourceProfile | undefined, kinds: ReadonlyMap<string, ReturnType<typeof propertySortKind>>): SortKey {
  if (isUnmappedNode(node)) return blankKey('notMapped');
  if (isNotReadNode(node)) return blankKey('unavailable');
  const type = profile?.entityTypes.find((entry) => entry.type === node.ref.entityType);
  return partsKey(
    (type?.keyProperties ?? []).map((name) => {
      const property = node.properties.find((candidate) => candidate.key === name);
      if (property === undefined) return blankKey('unavailable');
      if (property.masked) return blankKey('masked');
      if (property.truncated !== undefined) return cutKey(typeof property.value === 'string' ? cutText(property.value) : '', property.truncated.limit);
      // the cell writes a key value it has none of as "unavailable", so it sorts with those
      if (property.value === undefined || property.value === null) return blankKey('unavailable');
      return valueKey(kinds.get(name) ?? 'text', property.value, propertyText(property));
    }),
  );
}

/** Why a tab's sort can no longer stand. */
export type SortDrop = 'off' | 'gone' | 'masked';

/**
 * Whether the sort of a tab is dropped, and why: its column was turned off, left the tab with the last type that listed it, or became one that offers no sort.
 * While the mask switch reads the graph again nothing is listed, and while the source profile is not read no property column is known, so a column is not taken to have left
 * then (`unsure`): a sort is dropped only when turned off or, with the mask turned on, when its column holds personal data, and held otherwise.
 */
export function sortDrop(sort: TableSort | undefined, tab: TableTab, shown: readonly ColumnSpec[], choices: TableColumnChoices, masked: ReadonlySet<string>, unsure: boolean): SortDrop | undefined {
  if (sort === undefined) return undefined;
  if (choices[tab][sort.column] === false) return 'off';
  if (masked.has(sort.column)) return 'masked';
  return !unsure && !shown.some((spec) => spec.id === sort.column) ? 'gone' : undefined;
}
