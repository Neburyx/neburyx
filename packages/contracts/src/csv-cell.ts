/** A cell that starts with one of these runs as a formula in a spreadsheet tool: the ASCII four and their full-width forms. */
const FORMULA_START = /^\s*[=+\-@＝＋－＠]/u;
const CONTROL_START = /^[\t\r\n]/;

export type CsvCell = string | number | null;

/** A text cell a spreadsheet could read as a formula gets a leading apostrophe, which the tool shows as plain text. */
export function guardedText(text: string): string {
  return CONTROL_START.test(text) || FORMULA_START.test(text) ? `'${text}` : text;
}

const LIMIT_FORMAT = new Intl.NumberFormat('en-US');

/**
 * A value or title over the source's byte limit, as an export cell shows it: a cut text keeps its start and ends with ` [cut at <limit> bytes]`; a value left out is `[left out: over <limit> bytes]`
 * alone. The limit is written with a thousands separator (1,024), as the web shows it. Neither marker starts with a formula character, so it opens no formula; a cut text that does is guarded like any other text.
 */
export const cutCellText = (text: string | undefined, limit: number): string => {
  const shown = LIMIT_FORMAT.format(limit);
  return text === undefined ? `[left out: over ${shown} bytes]` : `${text} [cut at ${shown} bytes]`;
};

/** Text is always quoted (RFC 4180, quotes doubled) and guarded; a number is written as it is, so a negative number stays a number; no value is an empty cell. */
export function csvCell(cell: CsvCell): string {
  if (cell === null) return '';
  if (typeof cell === 'number') return String(cell);
  return `"${guardedText(cell).replace(/"/g, '""')}"`;
}

export const csvRow = (cells: readonly CsvCell[]): string => cells.map(csvCell).join(',');
