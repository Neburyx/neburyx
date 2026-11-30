/** The causes that change the canvas's set, in the order a pair applies them: each later one can still reach what it acts on. */
export const CANVAS_CAUSES = ['Hide', 'entity-type filter', 'relationship-type filter', 'entity property filter', 'relationship property filter', 'time window', 'mask', 'neighbourhood focus', 'collapsed canvas group', 'Show only these'] as const;
/** Each kind of column filter the drawer offers, a cause of its own: contains text, a choice of values (a true-or-false column is one), a number range, a date range as written and a date-and-time range in UTC. */
export const COLUMN_FILTERS = ['text filter', 'values filter', 'number filter', 'date filter', 'date-and-time filter'] as const;
/** The table's own causes, which narrow the table and never the canvas, in the order a pair applies them. */
export const TABLE_CAUSES = [...COLUMN_FILTERS, 'search', 'sort', 'grouping with a fold', 'drill'] as const;

export type CanvasCause = (typeof CANVAS_CAUSES)[number];
export type ColumnFilter = (typeof COLUMN_FILTERS)[number];
export type TableCause = (typeof TABLE_CAUSES)[number];
type Cause = CanvasCause | TableCause;
export type Pair = readonly [Cause, Cause];

const pairsOf = <One extends Cause, Other extends Cause>(ones: readonly One[], others: readonly Other[], within: boolean): Pair[] =>
  ones.flatMap((one, at) => (within ? others.slice(at + 1) : others).map((other): Pair => [one, other]));

/** Every pair the matrix runs: two canvas causes, a canvas and a table cause, two table causes; each once, in application order. */
export const PAIRS: readonly Pair[] = [...pairsOf(CANVAS_CAUSES, CANVAS_CAUSES, true), ...pairsOf(CANVAS_CAUSES, TABLE_CAUSES, false), ...pairsOf(TABLE_CAUSES, TABLE_CAUSES, true)];

const named = (pair: Pair): string => [...pair].sort().join(' + ');

/** The pairs of `required` that `cases` leaves out, and the ones it holds twice; both empty when the cases are complete. */
export function gaps(required: readonly Pair[], cases: readonly Pair[]): { readonly missing: readonly string[]; readonly repeated: readonly string[] } {
  const held = cases.map(named);
  return { missing: required.map(named).filter((pair) => !held.includes(pair)), repeated: [...new Set(held.filter((pair, at) => held.indexOf(pair) !== at))] };
}
