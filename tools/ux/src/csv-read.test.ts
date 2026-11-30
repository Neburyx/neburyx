import { describe, expect, it } from 'vitest';
import { parseCsv } from './csv-read.ts';

describe('reading a CSV file', () => {
  it('drops the byte order mark and splits CRLF lines into cells, a final line end making no row', () => {
    expect(parseCsv('﻿"a","b"\r\n"c",\r\n')).toEqual([['a', 'b'], ['c', '']]);
  });

  it('keeps commas, line breaks and doubled quotes inside a quoted cell', () => {
    expect(parseCsv('"x, y","line\r\nbreak","say ""hi"""\n')).toEqual([['x, y', 'line\r\nbreak', 'say "hi"']]);
  });

  it('reads unquoted and empty cells as written, and LF line ends', () => {
    expect(parseCsv('a,,c\nd')).toEqual([['a', '', 'c'], ['d']]);
  });

  it('(failure) refuses a quote left open', () => {
    expect(() => parseCsv('"open')).toThrow('CSV_UNCLOSED_QUOTE');
  });
});
