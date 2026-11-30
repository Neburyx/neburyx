import type { FilterKind as ValueKind } from '@neburyx/contracts';
import { NARROWING_COPY } from './narrowing-copy.js';
import type { ColumnFilterSpec } from './row-table.js';

/**
 * How a property column is filtered, from the kind sort reads for it (one reading for both, so a column ordered as numbers is filtered as numbers): a number range, a date range
 * (in UTC for a zoned time, on the value as written for a date or a local time), else a choice of values. A filter keeps the kind it was set with until it is cleared.
 */
export function propertyFilter(kind: ValueKind, unit: string | undefined): ColumnFilterSpec {
  switch (kind) {
    case 'number':
      return { kind: 'number', unit };
    case 'dateTime':
      return { kind: 'date', note: NARROWING_COPY.utc };
    case 'date':
    case 'localDateTime':
      return { kind: 'date', note: NARROWING_COPY.asWritten };
    default:
      return { kind: 'values' };
  }
}
