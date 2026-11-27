export type ExportFormat = 'json' | 'csv';
type ExportKind = 'view' | 'table-csv';

const EXTENSION: Readonly<Record<ExportFormat | 'png', string>> = { json: 'json', csv: 'zip', png: 'png' };

const stampOf = (exportedAt: Date): string => exportedAt.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}Z$/, 'Z');

/** `neburyx-export-20261110T101500Z.json`: the time is the only variable part, so a name never holds a title, a source or an identifier. */
export function exportFilename(format: ExportFormat | 'png', exportedAt: Date): string {
  return `neburyx-export-${stampOf(exportedAt)}.${EXTENSION[format]}`;
}

/** The one CSV file of a table export, named by the time alone as the view export is: `neburyx-table-20261110T101500Z.csv`. */
export function tableExportFilename(exportedAt: Date): string {
  return `neburyx-table-${stampOf(exportedAt)}.csv`;
}

export function contentTypeOf(kind: ExportKind, format: ExportFormat): string {
  if (kind === 'table-csv') return 'text/csv; charset=utf-8';
  return format === 'json' ? 'application/json' : 'application/zip';
}
