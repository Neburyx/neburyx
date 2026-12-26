import { CLEARED_LINE, UNCHECKED_LINE } from '../access/copy.js';
import { SOURCE_REFUSED_HEADLINE, SOURCE_REFUSED_TEXT } from '../exports/copy.js';
import { COPY_REFUSED_SENTENCE } from '../workspace/clipboard.js';
import type { OutOfDate } from '../access/held-made.js';

const count = (value: number): string => value.toLocaleString('en-US');
const rowsWord = (value: number): string => `${count(value)} ${value === 1 ? 'row' : 'rows'}`;
const columnsWord = (value: number): string => `${count(value)} ${value === 1 ? 'column' : 'columns'}`;

/** The words of the table's copy and export actions and their messages (frames T8 and T8s). */
export const CSV_WORDS = {
  copy: 'Copy table as CSV',
  export: 'Export table (CSV)',
  copyRefused: COPY_REFUSED_SENTENCE,
  download: 'Download CSV',
  tryAgain: 'Try again',
  viewer: 'A Viewer cannot export.',
  oversight: ['Not available in oversight.', 'You can explore, but cannot save, export or use AI features.'],
  noRows: 'No rows are listed.',
  /** Every group of the table is collapsed, so no row is carried; one sentence to a line. */
  allCollapsed: ['Every group is collapsed.', 'Expand a group to copy or export its rows.'],
  expired: 'This export has expired. Export again to make a new file.',
  viewChanged: 'Some listed items are no longer available to you. No file was made. Reload the view, then export again.',
  readyClosed: 'Table export ready. Open the Columns menu to download.',
  failed: 'Export failed. No file was made.',
  auditFailed: 'The record of this export could not be kept, so no file was made.',
  rateLimited: 'Too many requests. No file was made.',
  sourceChanged: 'This source now points to a different database or is no longer configured. No file was made.',
  notReached: 'The server could not be reached. No file was made.',
  accessRefused: 'You may not export from this source. No file was made.',
  /** A download that failed while the file is still kept, in its two sentences, drawn one under the other. */
  downloadFailed: ['Could not download.', 'The file is still ready.'],
} as const;

export const sourceBusyText = (source: string): string => `${source} is busy. No file was made.`;
export const sourceUnavailableText = (source: string): string => `${source} is unavailable. No file was made.`;
export const timedOutText = (source: string, seconds: number): string => `${source} did not answer within ${count(seconds)} s. No file was made.`;
export const tryAgainIn = (seconds: number): string => `Try again in ${count(seconds)} s`;
export const traceText = (traceId: string): string => `Trace ${traceId}`;

/** "n rows" when every listed row is carried; "n of m rows" when filters, a drill or a collapsed group leave rows out (T8s, rule 5). */
const carried = (rows: number, of: number): string => (rows === of ? rowsWord(rows) : `${count(rows)} of ${count(of)} rows`);

export const copiedText = (rows: number, of: number, columns: number): string => `Copied ${carried(rows, of)} · ${columnsWord(columns)}`;
export const exportingText = (rows: number): string => `Exporting ${rowsWord(rows)}…`;
export const readyText = (rows: number, loaded: number): string => `Export ready · ${count(rows)} of ${count(loaded)} loaded rows`;

/** What went over a limit: the listed rows themselves, the entities at the ends of the listed relationships, or the relationships the shown computed columns need. */
export type TooLarge =
  | { readonly kind: 'listed'; readonly listed: number; readonly what: 'entities' | 'relationships' | 'aggregated or derived relationships'; readonly limit: number }
  | { readonly kind: 'ends'; readonly ends: number; readonly limit: number }
  | { readonly kind: 'computed'; readonly columns: readonly string[]; readonly needed: number; readonly aggregated: boolean; readonly limit: number };

const joined = (names: readonly string[]): string => (names.length <= 1 ? (names[0] ?? '') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1] ?? ''}`);

/** The refusal of an export too large (T8, T8b and T8s): a computed-column refusal never calls what went over "listed". */
export function tooLargeText(cause: TooLarge): string {
  if (cause.kind === 'listed') return `Too large to export: ${count(cause.listed)} ${cause.what} listed, the limit is ${count(cause.limit)}. Filter the table or hide items, then export again.`;
  if (cause.kind === 'ends') return `Too large to export: the listed relationships have ${count(cause.ends)} entities at their ends, and the limit is ${count(cause.limit)}. Filter the table or hide items, then export again.`;
  const one = cause.columns.length === 1;
  const what = cause.aggregated ? 'aggregated or derived relationships' : 'relationships';
  return `Too large to export: ${joined(cause.columns)} ${one ? 'needs' : 'need'} ${count(cause.needed)} ${what}, and the limit is ${count(cause.limit)}. Turn off ${one ? 'that column' : 'those columns'} or hide items, then export again.`;
}

/** A file dropped for a change of access, one dropped because its source is another, and one whose access cannot be checked. */
export const clearedText = (why: OutOfDate): string => (why === 'repointed' ? `${SOURCE_REFUSED_HEADLINE} ${SOURCE_REFUSED_TEXT}` : why === 'changed' ? CLEARED_LINE : UNCHECKED_LINE);
