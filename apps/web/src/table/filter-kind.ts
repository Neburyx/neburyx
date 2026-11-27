import type { GraphProperty } from '@neburyx/contracts';
import type { FilterKind } from './filter-model.js';
import { isNumericColumn } from './property-cells.js';

const DATE_KINDS: ReadonlySet<string> = new Set(['date', 'dateTime', 'localDateTime']);

/**
 * How a property column is filtered: a number range when the column is numeric as its alignment reads it, a date range when every listing type declares a calendar kind, else a
 * choice of values. With no declared kind the answer depends on what is loaded, so a filter keeps the kind it was set with until it is cleared.
 */
export function propertyFilterKind(declared: readonly (string | undefined)[], properties: readonly (GraphProperty | undefined)[]): FilterKind {
  if (isNumericColumn(declared, properties)) return 'number';
  const kinds = declared.filter((kind): kind is string => kind !== undefined && kind !== 'unknown');
  if (kinds.length > 0 && kinds.length === declared.length && kinds.every((kind) => DATE_KINDS.has(kind))) return 'date';
  return 'values';
}
