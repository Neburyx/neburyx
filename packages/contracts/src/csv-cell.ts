/** A cell that starts with one of these runs as a formula in a spreadsheet tool: the ASCII four and their full-width forms. */
const FORMULA_START = /^\s*[=+\-@＝＋－＠]/u;
const CONTROL_START = /^[\t\r\n]/;

export type CsvCell = string | number | null;

/** A text cell a spreadsheet could read as a formula gets a leading apostrophe, which the tool shows as plain text. */
export function guardedText(text: string): string {
  return CONTROL_START.test(text) || FORMULA_START.test(text) ? `'${text}` : text;
}

/** Text is always quoted (RFC 4180, quotes doubled) and guarded; a number is written as it is, so a negative number stays a number; no value is an empty cell. */
export function csvCell(cell: CsvCell): string {
  if (cell === null) return '';
  if (typeof cell === 'number') return String(cell);
  return `"${guardedText(cell).replace(/"/g, '""')}"`;
}

export const csvRow = (cells: readonly CsvCell[]): string => cells.map(csvCell).join(',');
