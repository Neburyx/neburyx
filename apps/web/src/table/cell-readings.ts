import type { GraphProperty } from '@neburyx/contracts';
import { UNAVAILABLE } from '../inspector/copy.js';
import { formatUtcUnzoned } from '../sources/health-facts.js';
import { formatNumber } from '../workspace/scope-text.js';
import type { EntityColumnsContext } from './entity-table.js';
import type { CellReading } from './filter-model.js';
import { entityPropertyCell, relationshipPropertyCell, type PropertyCell } from './property-cells.js';
import type { RelationshipColumnsContext } from './relationship-table.js';
import type { CellValue, EntityRow, RelationshipRow } from './row-model.js';
import { COLUMN_COPY } from './column-copy.js';
import type { ColumnSpec } from './columns.js';

const text = (shown: string): CellReading => ({ kind: 'text', value: shown, text: shown });

/** A title or key value: its text, or a masked blank, so a mask is never matched. */
const valueReading = (value: CellValue): CellReading => (value.masked ? { blank: 'masked' } : text(value.text));

const instantReading = (instant: number | undefined): CellReading => (instant === undefined ? { blank: 'empty' } : { kind: 'number', value: instant, text: formatUtcUnzoned(instant) });

/** A key property the type lists but the item does not hold reads "unavailable" in the row model, which is a word and not a value. */
const keyReading = (value: CellValue): CellReading => (!value.masked && value.text === UNAVAILABLE ? { blank: 'unavailable' } : valueReading(value));

function propertyReading(cell: PropertyCell, property: GraphProperty | undefined): CellReading {
  if (cell.kind === 'word') {
    if (cell.text === COLUMN_COPY.notMapped) return { blank: 'notMapped' };
    return cell.text === COLUMN_COPY.unavailable ? { blank: 'unavailable' } : { blank: 'empty' };
  }
  if (cell.value.masked || property === undefined) return { blank: 'masked' };
  return { kind: property.dataClass, value: property.value, text: cell.value.text };
}

/** What an entity row's cell holds in a column, read as the table shows it. */
export function entityReading(row: EntityRow, column: ColumnSpec, context: EntityColumnsContext): CellReading {
  switch (column.id) {
    case 'entity':
      return valueReading(row.title);
    case 'type':
      return text(row.typeName);
    case 'keyProperty':
      return row.keyValues.length === 0 ? { blank: 'notMapped' } : { parts: row.keyValues.map(keyReading) };
    case 'lastObserved':
      return instantReading(row.lastObserved);
    case 'source':
      return text(context.sourceName);
    case 'neighbors': {
      const count = context.neighbors.get(row.key) ?? 0;
      return { kind: 'number', value: count, text: formatNumber(count) };
    }
    default: {
      const key = column.property?.key;
      const node = context.byKey.get(row.key);
      if (key === undefined || node === undefined) return { blank: 'notMapped' };
      return propertyReading(
        entityPropertyCell(node, context.profile, key),
        node.properties.find((property) => property.key === key),
      );
    }
  }
}

/** The kind an origin is chosen by in a values filter: "Aggregate · 42 members · exact" is an Aggregate. */
const originKind = (origin: string): string => origin.split(' · ')[0] ?? origin;

/** What a relationship row's cell holds in a column, read as the table shows it. */
export function relationshipReading(row: RelationshipRow, column: ColumnSpec, context: RelationshipColumnsContext): CellReading {
  switch (column.id) {
    case 'relationship':
      return text(row.name);
    case 'from':
      return valueReading(row.from);
    case 'to':
      return valueReading(row.to);
    case 'origin':
      return { kind: 'text', value: row.origin, text: row.origin, choice: originKind(row.origin) };
    case 'lastObserved':
      return instantReading(row.lastObserved);
    case 'source':
      return text(context.sourceName);
    default: {
      const key = column.property?.key;
      const edge = context.byKey.get(row.key);
      if (key === undefined || edge === undefined) return { blank: 'notMapped' };
      return propertyReading(
        relationshipPropertyCell(edge, context.profile, key),
        edge.properties.find((property) => property.key === key),
      );
    }
  }
}
