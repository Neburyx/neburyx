import { entryHeight, treeEntries, type TreeEntry } from './group-tree.js';
import type { RowGroup } from './row-groups.js';
import { entryLayout, evenLayout, type RowLayout } from './row-window.js';
import { summaryWidth, wrapSummaries, type Measure } from './group-wrap.js';

/** A tab's grouping as the table draws it. */
export interface TableGroups<Row> {
  /** What the rows are grouped by: the same while the grouping holds, whatever its groups. */
  readonly id: string;
  readonly groups: readonly RowGroup<Row>[];
  readonly folded: ReadonlySet<string>;
  /** Each group row's summary lines, by the group's key; a group with none takes one line. */
  readonly summaries: ReadonlyMap<string, readonly string[]>;
  /** Under 1100 px a group row's summary lines stand under its name, on lines of their own. */
  readonly narrow?: boolean | undefined;
  /** Each group row's summary lines as drawn, wrapped at " · " to the view's width, by the group's key; else the summaries as they are. */
  readonly drawn?: ReadonlyMap<string, readonly string[]> | undefined;
  readonly onFold: (group: RowGroup<Row>, folded: boolean) => void;
  /** Opens the folded group that holds an item's row, as the table brings the row into view; true when it opened one. */
  readonly reveal?: ((item: string) => boolean) | undefined;
}

/** A band between the rows of a sorted table: not a row, and never a place the focus or the selection stops at; `before` is the place of the row it stands before. */
export interface TableBand {
  readonly before: number;
  readonly text: string;
}

/** The key of the band line: no row has it. */
const BAND_KEY = '\u0000band';

/** One line the table draws: a row, or while grouped a group row or a row of an expanded group, or the band of a sorted table. */
type TableLine<Row> = { readonly kind: 'row'; readonly key: string; readonly row: Row; readonly group?: undefined } | TreeEntry<Row> | { readonly kind: 'band'; readonly key: string; readonly text: string; readonly group?: undefined };

export interface TableLines<Row> {
  readonly lines: readonly TableLine<Row>[];
  /** The lines' keys in order: the grid's places, and what the selection scrolls to. */
  readonly keys: readonly string[];
  readonly layout: RowLayout;
  readonly groups: TableGroups<Row> | undefined;
}

/** A group row's summary lines as drawn. */
export const drawnSummaries = <Row,>(groups: TableGroups<Row>, key: string): readonly string[] => groups.drawn?.get(key) ?? groups.summaries.get(key) ?? [];

/** How many lines a group row takes: its summary lines beside the name, or, under 1100 px, the name's line and the summary lines under it. */
function groupLines<Row>(groups: TableGroups<Row>, key: string): number {
  const lines = drawnSummaries(groups, key).length;
  return groups.narrow === true ? 1 + lines : Math.max(1, lines);
}

/** The groups with each group row's summary lines wrapped to the width they may take in a view `viewWidth` wide. */
export function withDrawnSummaries<Row>(groups: TableGroups<Row>, viewWidth: number, measure: Measure | undefined): TableGroups<Row> {
  const width = summaryWidth(viewWidth, groups.narrow === true);
  if (measure === undefined || viewWidth <= 0) return groups;
  return { ...groups, drawn: new Map([...groups.summaries].map(([key, lines]) => [key, wrapSummaries(lines, width, measure)])) };
}

/** A band is a little lower than a row. */
export const bandHeight = (rowHeight: number): number => Math.round(rowHeight * 0.75);

/** The lines of a table of `rows`, ungrouped or grouped, with where each stands. */
export function tableLines<Row extends { readonly key: string }>(rows: readonly Row[], groups: TableGroups<Row> | undefined, rowHeight: number, band?: TableBand): TableLines<Row> {
  if (groups === undefined && band !== undefined && band.before >= 0 && band.before <= rows.length) {
    const lines: TableLine<Row>[] = rows.map((row) => ({ kind: 'row', key: row.key, row }));
    lines.splice(band.before, 0, { kind: 'band', key: BAND_KEY, text: band.text });
    return { lines, keys: lines.map((line) => line.key), layout: entryLayout(lines.map((line) => (line.kind === 'band' ? bandHeight(rowHeight) : rowHeight))), groups };
  }
  if (groups === undefined) {
    return { lines: rows.map((row) => ({ kind: 'row', key: row.key, row })), keys: rows.map((row) => row.key), layout: evenLayout(rows.length, rowHeight), groups };
  }
  const lines = treeEntries(groups.groups, groups.folded);
  const heights = lines.map((line) => (line.kind === 'group' ? entryHeight(rowHeight, groupLines(groups, line.key)) : rowHeight));
  return { lines, keys: lines.map((line) => line.key), layout: entryLayout(heights), groups };
}
