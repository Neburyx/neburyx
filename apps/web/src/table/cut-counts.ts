import type { ColumnSpec } from './columns.js';
import type { TableSort } from '../state/presentation-state.js';
import type { SortKey } from './sort-keys.js';
import { cutBand } from './cut-copy.js';
import type { TableBand } from './table-lines.js';

interface Keyed<Row> {
  readonly id: string;
  readonly sortKey?: ((row: Row) => SortKey) | undefined;
}

const isCut = (key: SortKey | undefined): boolean => key !== undefined && ('cut' in key || ('parts' in key && key.parts.some(isCut)));

/**
 * How many of the rows held have a cut value: in any column shown, and in the sorted column. Counted from the rows the table holds, so exact; never a count of the source.
 */
export function cutCountsOf<Row>(rows: readonly Row[], columns: readonly Keyed<Row>[], shown: readonly ColumnSpec[], sort: TableSort | undefined): { readonly rows: number; readonly sorted: number } {
  const listed = columns.filter((column) => shown.some((spec) => spec.id === column.id));
  const sorted = sort === undefined ? undefined : columns.find((column) => column.id === sort.column);
  return {
    rows: rows.filter((row) => listed.some((column) => isCut(column.sortKey?.(row)))).length,
    sorted: sorted === undefined ? 0 : rows.filter((row) => isCut(sorted.sortKey?.(row))).length,
  };
}

/** The band of a sorted, ungrouped table: it stands before the first row whose sorted value is cut (the sort puts the cut values together, after the whole ones). */
export function cutBandOf<Row>(rows: readonly Row[], columns: readonly Keyed<Row>[], shown: readonly ColumnSpec[], sort: TableSort | undefined): TableBand | undefined {
  const { sorted } = cutCountsOf(rows, columns, shown, sort);
  const column = sort === undefined ? undefined : columns.find((candidate) => candidate.id === sort.column);
  const first = column === undefined ? -1 : rows.findIndex((row) => isCut(column.sortKey?.(row)));
  return sorted === 0 || first < 0 ? undefined : { before: first, text: cutBand(sorted) };
}
