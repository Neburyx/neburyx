const count = (value: number): string => value.toLocaleString('en-US');
const rowsWord = (value: number): string => `${count(value)} ${value === 1 ? 'row' : 'rows'}`;
const columnsWord = (value: number): string => `${count(value)} ${value === 1 ? 'column' : 'columns'}`;

/** The words of the table's copy and export actions and their messages. */
export const CSV_WORDS = {
  copy: 'Copy table as CSV',
  export: 'Export table (CSV)',
  copyRefused: 'Could not copy. Nothing was copied.',
  download: 'Download CSV',
  failed: 'Export failed. No file was made.',
  tryAgain: 'Try again',
  viewer: 'A Viewer cannot export.',
  readyClosed: 'Table export ready. Open the Columns menu to download.',
} as const;

export const copiedText = (rows: number, columns: number): string => `Copied ${rowsWord(rows)} · ${columnsWord(columns)}`;
export const exportingText = (rows: number): string => `Exporting ${rowsWord(rows)}…`;
export const readyText = (rows: number, loaded: number): string => `Export ready · ${count(rows)} of ${count(loaded)} loaded rows`;

/** What went over a limit, in the table's words: listed rows, or what the computed columns or the relationship ends need. */
export type TooLargeCause = { readonly kind: 'listed'; readonly listed: number; readonly what: 'entities' | 'relationships' | 'aggregated or rule-derived relationships'; readonly limit: number };

/** The refusal of an export too large, when the listed rows are what went over (T8). The other causes have no frame yet, so they have no sentence here. */
export const tooLargeText = (cause: TooLargeCause): string => `Too large to export: ${count(cause.listed)} ${cause.what} listed, the limit is ${count(cause.limit)}. Filter the table or hide items, then export again.`;
