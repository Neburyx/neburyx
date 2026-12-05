import { bytesText } from '../cut/cut-label.js';
import { formatNumber } from '../workspace/scope-text.js';

export const NARROWING_COPY = {
  search: 'Search rows',
  clearSearch: 'Clear the search',
  clearSearchMark: '×',
  clearAll: 'Clear all',
  clearAllName: 'Clear all filters and search',
  noMatch: 'No rows match the search and filters.',
  noMatchNote: 'The graph is not changed by the search or the filters.',
  contains: 'Contains',
  clear: 'Clear',
  minimum: 'Minimum',
  maximum: 'Maximum',
  noValueLeftOut: 'Rows with no value are left out.',
  from: 'From',
  to: 'To',
  anyTime: 'Any time',
  utc: 'Times are UTC.',
  asWritten: 'Times are as written, with no time zone.',
  loadedCounts: 'Counts are loaded rows',
} as const;

export const matchingRows = (listed: number, shown: number): string => `${formatNumber(listed)} of ${formatNumber(shown)} loaded rows`;

export const cutNotTested = (count: number): string => `${count} ${count === 1 ? 'cut value' : 'cut values'} not tested`;
export const matchedInStart = (limit: number): string => `Matched in the first ${bytesText(limit)}`;

export const filterName = (column: string, active: boolean): string => `Filter ${column}${active ? ', active' : ''}`;

export const textFilterTitle = (column: string): string => `${column} · text`;

export const numberFilterTitle = (column: string, unit: string | undefined): string => (unit === undefined ? column : `${column} · ${unit}`);

export const valuesFilterTitle = (column: string): string => `${column} · values`;

const listed = (items: readonly string[]): string => (items.length <= 1 ? items.join('') : `${items.slice(0, -1).join(', ')} and ${items.at(-1) ?? ''}`);

/** The note after the mask is turned on: what it cleared, naming a single filter's column. */
export function maskClearedNote(filters: readonly string[], search: boolean, sort: boolean): string {
  const [only] = filters;
  const items = [
    ...(filters.length === 1 && only !== undefined ? [`the filter on ${only}`] : filters.length > 1 ? [`${formatNumber(filters.length)} filters`] : []),
    ...(search ? ['the search'] : []),
    ...(sort ? ['the sort'] : []),
  ];
  return `Masking is on, so ${listed(items)} ${items.length === 1 && !(filters.length > 1) ? 'was' : 'were'} cleared.`;
}

export const columnOffNote = (column: string): string => `${column} was turned off, so its filter was cleared.`;

const NOT_APPLIED = 'This filter is not applied.';

/** Why a range narrows nothing, naming the field: a value that cannot be read, or bounds that cross. */
export const unreadableNumber = (field: string): string => `${field} is not a number. ${NOT_APPLIED}`;
export const unreadableDate = (field: string): string => `${field} is not a date. Write it like 28 Oct 2026 00:00. ${NOT_APPLIED}`;
export const crossedNumbers = `${NARROWING_COPY.minimum} is above ${NARROWING_COPY.maximum}. ${NOT_APPLIED}`;
export const crossedDates = `${NARROWING_COPY.from} is after ${NARROWING_COPY.to}. ${NOT_APPLIED}`;
