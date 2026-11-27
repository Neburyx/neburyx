import { choiceKey, type CellReading, type ValueChoice } from './filter-model.js';
import { cellChoice } from './filter-match.js';

/** One entry of a values filter: the choice and how many of the counted rows hold it. */
export interface ValueEntry {
  readonly choice: ValueChoice;
  readonly count: number;
}

const COLLATOR = new Intl.Collator('en', { sensitivity: 'base', numeric: true });
const BLANK_ORDER = ['empty', 'notMapped'] as const;

const blankRank = (choice: ValueChoice): number => ('blank' in choice ? BLANK_ORDER.indexOf(choice.blank) : -1);

function compareEntries(left: ValueEntry, right: ValueEntry): number {
  const blanks = blankRank(left.choice) - blankRank(right.choice);
  if (blanks !== 0) return blanks;
  if ('value' in left.choice && 'value' in right.choice) return right.count - left.count || COLLATOR.compare(left.choice.value, right.choice.value);
  return 0;
}

/**
 * The choices of a values filter over the cells of the rows it counts: each shown value with its count, most rows first, then by its text; the rows with no value and those whose type
 * does not list the column last. A masked or unread cell offers no choice. A chosen value no row holds any more stays, with a count of 0, so it can be seen and cleared.
 */
export function valueEntries(cells: readonly CellReading[], chosen: readonly ValueChoice[]): readonly ValueEntry[] {
  const counts = new Map<string, ValueEntry>();
  for (const cell of cells) {
    const choice = cellChoice(cell);
    if (choice === undefined) continue;
    const key = choiceKey(choice);
    counts.set(key, { choice, count: (counts.get(key)?.count ?? 0) + 1 });
  }
  for (const choice of chosen) {
    const key = choiceKey(choice);
    if (!counts.has(key)) counts.set(key, { choice, count: 0 });
  }
  return [...counts.values()].sort(compareEntries);
}
