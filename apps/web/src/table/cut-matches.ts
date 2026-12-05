import { cellTest, holdsSearchWord } from './filter-match.js';
import type { CellReading, TabNarrowing } from './filter-model.js';

/** What the table's search and filters did with the cut values it holds. */
export interface CutNarrowing {
  /** The cells (`row key`, a tab character, `column id`) whose cut start holds the search or the filter text: the row matched on the part that was read. */
  readonly matched: ReadonlyMap<string, number>;
  /** The rows the filters left out where a cut or left-out value could not be tested; counted from the rows held, so exact. */
  readonly untested: number;
}

export const matchedAt = (row: string, column: string): string => `${row}\t${column}`;

const isCut = (cell: CellReading): cell is Extract<CellReading, { readonly cut: true }> => 'cut' in cell;

/** Which cut values the narrowing matched on their kept start, and how many rows it left out because a cut value could not be tested. Without a search or a filter on a column it says nothing. */
export function cutNarrowing<Row extends { readonly key: string }>(rows: readonly Row[], kept: readonly Row[], narrowing: TabNarrowing, shown: readonly string[], readCell: (row: Row, column: string) => CellReading): CutNarrowing {
  const tests = shown.flatMap((column) => {
    const filter = narrowing.filters.get(column);
    const test = filter === undefined ? undefined : cellTest(filter);
    return test === undefined ? [] : [{ column, test }];
  });
  const searching = narrowing.search.trim() !== '';
  const matched = new Map<string, number>();
  if (tests.length === 0 && !searching) return { matched, untested: 0 };
  const keptKeys = new Set(kept.map((row) => row.key));
  let untested = 0;
  for (const row of rows) {
    const inside = keptKeys.has(row.key);
    let missed = false;
    for (const column of shown) {
      const cell = readCell(row, column);
      if (!isCut(cell)) continue;
      const own = tests.find((test) => test.column === column);
      const holds = own?.test(cell) === true || (searching && holdsSearchWord(narrowing.search, cell));
      if (inside && holds && cell.text !== '') matched.set(matchedAt(row.key, column), cell.limit);
      if (!inside && own !== undefined && !own.test(cell)) missed = true;
      if (!inside && own === undefined && searching && !holds) missed = true;
    }
    if (missed) untested += 1;
  }
  return { matched, untested };
}
