import { entryHeight, treeEntries, type TreeEntry } from './group-tree.js';
import type { RowGroup } from './row-groups.js';
import { entryLayout, evenLayout, type RowLayout } from './row-window.js';

/** A tab's grouping as the table draws it. */
export interface TableGroups<Row> {
  readonly groups: readonly RowGroup<Row>[];
  readonly folded: ReadonlySet<string>;
  /** Each group row's summary lines, by the group's key; a group with none takes one line. */
  readonly summaries: ReadonlyMap<string, readonly string[]>;
  /** How many lines each group row takes, by the group's key, when its summaries wrap; else one for each summary. */
  readonly lineCounts?: ReadonlyMap<string, number> | undefined;
  readonly onFold: (group: RowGroup<Row>, folded: boolean) => void;
}

/** One line the table draws: a row, or while grouped a group row or a row of an expanded group. */
export type TableLine<Row> = { readonly kind: 'row'; readonly key: string; readonly row: Row; readonly group?: undefined } | TreeEntry<Row>;

export interface TableLines<Row> {
  readonly lines: readonly TableLine<Row>[];
  /** The lines' keys in order: the grid's places, and what the selection scrolls to. */
  readonly keys: readonly string[];
  readonly layout: RowLayout;
  readonly groups: TableGroups<Row> | undefined;
}

/** How many lines a group row takes: one at least, one for each summary, or as its summaries wrap. */
export function groupLines<Row>(groups: TableGroups<Row>, key: string): number {
  return Math.max(1, groups.lineCounts?.get(key) ?? groups.summaries.get(key)?.length ?? 1);
}

/** The lines of a table of `rows`, ungrouped or grouped, with where each stands. */
export function tableLines<Row extends { readonly key: string }>(rows: readonly Row[], groups: TableGroups<Row> | undefined, rowHeight: number): TableLines<Row> {
  if (groups === undefined) {
    return { lines: rows.map((row) => ({ kind: 'row', key: row.key, row })), keys: rows.map((row) => row.key), layout: evenLayout(rows.length, rowHeight), groups };
  }
  const lines = treeEntries(groups.groups, groups.folded);
  const heights = lines.map((line) => (line.kind === 'group' ? entryHeight(rowHeight, groupLines(groups, line.key)) : rowHeight));
  return { lines, keys: lines.map((line) => line.key), layout: entryLayout(heights), groups };
}
