import type { RowGroup } from './row-groups.js';

/** One line of a grouped table: a group row, or a row of an expanded group. */
export type TreeEntry<Row> =
  | { readonly kind: 'group'; readonly key: string; readonly group: RowGroup<Row>; readonly expanded: boolean }
  | { readonly kind: 'row'; readonly key: string; readonly row: Row; readonly group: RowGroup<Row> };

/**
 * The lines the table draws while grouped, in order: each group row, then its rows when it is expanded. A group is folded when its key is in `folded`, so a group that
 * appears while the grouping holds starts expanded.
 */
export function treeEntries<Row extends { readonly key: string }>(groups: readonly RowGroup<Row>[], folded: ReadonlySet<string>): readonly TreeEntry<Row>[] {
  return groups.flatMap((group): TreeEntry<Row>[] => {
    const expanded = !folded.has(group.key);
    const head: TreeEntry<Row> = { kind: 'group', key: group.key, group, expanded };
    return expanded ? [head, ...group.rows.map((row): TreeEntry<Row> => ({ kind: 'row', key: row.key, row, group }))] : [head];
  });
}

/** The rows copy and export carry: the drawn rows in order, without the group rows; the rows of a folded group are not carried. */
export function carriedRows<Row>(groups: readonly RowGroup<Row>[], folded: ReadonlySet<string>): readonly Row[] {
  return groups.flatMap((group) => (folded.has(group.key) ? [] : group.rows));
}

/** The tree grid's numbering: the headings are row 1, so a line's `aria-rowindex` is its place plus 2, and `aria-rowcount` is the lines plus the headings. */
export const treeRowCount = (entries: readonly unknown[]): number => entries.length + 1;
export const treeRowIndex = (place: number): number => place + 2;
export const treeLevel = (entry: { readonly kind: TreeEntry<unknown>['kind'] }): 1 | 2 => (entry.kind === 'group' ? 1 : 2);

/** A group row is one line high, and a line more for each further line of its summaries; a data row is one line. */
const GROUP_LINE_STEP = 17;
export const entryHeight = (rowHeight: number, lines: number): number => rowHeight + GROUP_LINE_STEP * Math.max(0, lines - 1);

/** Where each line starts, by a running sum of the heights, with the total height last. */
export function entryOffsets(heights: readonly number[]): readonly number[] {
  const offsets = [0];
  for (const height of heights) offsets.push((offsets.at(-1) ?? 0) + height);
  return offsets;
}

/** The line at a height from the top: the last whose start is at or above it, found by halving. */
export function entryAt(offsets: readonly number[], top: number): number {
  const lines = offsets.length - 1;
  if (lines <= 0) return 0;
  let low = 0;
  let high = lines - 1;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if ((offsets[middle] ?? 0) <= top) low = middle;
    else high = middle - 1;
  }
  return low;
}
