import type { CSSProperties } from 'react';
import type { TableColumnChoices, TableTab } from '../state/presentation-state.js';
import { COLUMN_COPY } from './column-copy.js';
import { TABLE_COPY } from './copy.js';
import type { PropertyColumn } from './property-columns.js';

/** A column the Columns menu lists, with its width from the frames. */
export interface ColumnSpec {
  readonly id: string;
  readonly label: string;
  readonly width: number;
  /** The width when no data column follows it, where the frames draw it wider. */
  readonly lastWidth?: number;
  /** The column that names the row: always shown, and its box cannot be cleared. */
  readonly always?: true;
  readonly shownByDefault: boolean;
  /** The mapping's property the column shows. */
  readonly property?: PropertyColumn;
}

const LAST_OBSERVED: ColumnSpec = { id: 'lastObserved', label: TABLE_COPY.lastObserved, width: 200, lastWidth: 304, shownByDefault: true };
const SOURCE: ColumnSpec = { id: 'source', label: COLUMN_COPY.source, width: 120, shownByDefault: false };
const NEIGHBORS: ColumnSpec = { id: 'neighbors', label: COLUMN_COPY.neighbors, width: 144, shownByDefault: false };
const PROPERTY_WIDTH = 124;

export const ENTITY_COLUMNS: readonly ColumnSpec[] = [
  { id: 'entity', label: TABLE_COPY.entity, width: 220, always: true, shownByDefault: true },
  { id: 'type', label: TABLE_COPY.type, width: 144, shownByDefault: true },
  { id: 'keyProperty', label: TABLE_COPY.keyProperty, width: 430, shownByDefault: true },
  LAST_OBSERVED,
  SOURCE,
  NEIGHBORS,
];

export const RELATIONSHIP_COLUMNS: readonly ColumnSpec[] = [
  { id: 'relationship', label: TABLE_COPY.relationship, width: 220, always: true, shownByDefault: true },
  { id: 'from', label: TABLE_COPY.from, width: 144, shownByDefault: true },
  { id: 'to', label: TABLE_COPY.to, width: 144, shownByDefault: true },
  { id: 'origin', label: TABLE_COPY.origin, width: 270, shownByDefault: true },
  LAST_OBSERVED,
  SOURCE,
];

const propertyColumnId = (key: string): string => `property:${key}`;

/** A property's name as a heading gives it: the label, or the key when the mapping gives none, then the unit in parentheses. */
const propertyName = (property: PropertyColumn): string => {
  const name = property.label ?? property.key;
  return property.unit === undefined ? name : `${name} (${property.unit})`;
};

export const propertySpec = (property: PropertyColumn): ColumnSpec => ({ id: propertyColumnId(property.key), label: propertyName(property), width: PROPERTY_WIDTH, shownByDefault: false, property });

/** Every column a tab offers: its own, then the configured properties of the loaded types. */
export const columnsOfTab = (tab: TableTab, properties: readonly PropertyColumn[] = []): readonly ColumnSpec[] => [...(tab === 'entities' ? ENTITY_COLUMNS : RELATIONSHIP_COLUMNS), ...properties.map(propertySpec)];

export const isShown = (spec: ColumnSpec, choices: TableColumnChoices, tab: TableTab): boolean => spec.always === true || (choices[tab][spec.id] ?? spec.shownByDefault);

/** The shown columns of a tab in their order. */
export const shownColumns = (tab: TableTab, choices: TableColumnChoices, properties: readonly PropertyColumn[] = []): readonly ColumnSpec[] => columnsOfTab(tab, properties).filter((spec) => isShown(spec, choices, tab));

/** The widths of the shown data columns, the last one at its last width. */
export function columnWidths(shown: readonly ColumnSpec[]): readonly number[] {
  return shown.map((spec, at) => (at === shown.length - 1 ? (spec.lastWidth ?? spec.width) : spec.width));
}

/** The grid's column widths, with **Inspect →** taking what is left, or its own width where the table scrolls sideways; the reading state's bars stand in the same columns. */
export function gridColumns(shown: readonly ColumnSpec[]): CSSProperties {
  const widths = columnWidths(shown).map((width) => `${width}px`).join(' ');
  // React's style type names no custom property
  return { '--table-columns': `${widths} minmax(max-content, 1fr)`, '--table-columns-sideways': `${widths} var(--table-inspect-width)` } as CSSProperties;
}

/** The bar a column of the reading state draws: the frames' four lengths, by what the column holds. */
export function skeletonBar(id: string): 'id' | 'type' | 'key' | 'time' {
  if (id === 'entity' || id === 'relationship') return 'id';
  if (id === 'keyProperty' || id === 'origin') return 'key';
  return id === 'lastObserved' ? 'time' : 'type';
}
