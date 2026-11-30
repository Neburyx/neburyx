const BYTE_ORDER_MARK = '﻿';

/**
 * The rows of a CSV file as cells: a leading byte order mark is dropped; lines end in CRLF or LF; a quoted cell may hold commas, line breaks and doubled quotes, which stand
 * for one quote; an unquoted cell is taken as written, an empty one as ''. A final line end makes no empty row.
 */
export function parseCsv(text: string): string[][] {
  const body = text.startsWith(BYTE_ORDER_MARK) ? text.slice(1) : text;
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  let at = 0;
  const endCell = (): void => {
    row.push(cell);
    cell = '';
  };
  const endRow = (): void => {
    endCell();
    rows.push(row);
    row = [];
  };
  while (at < body.length) {
    const char = body[at] ?? '';
    if (quoted) {
      if (char === '"' && body[at + 1] === '"') {
        cell += '"';
        at += 2;
        continue;
      }
      if (char === '"') quoted = false;
      else cell += char;
      at += 1;
      continue;
    }
    if (char === '"' && cell === '') quoted = true;
    else if (char === ',') endCell();
    else if (char === '\r' && body[at + 1] === '\n') {
      endRow();
      at += 1;
    } else if (char === '\n') endRow();
    else cell += char;
    at += 1;
  }
  if (quoted) throw new Error('CSV_UNCLOSED_QUOTE');
  if (cell !== '' || row.length > 0) endRow();
  return rows;
}
