import { canonicalNumberText, compareNumbers, momentKey } from '@neburyx/contracts';
import { choiceKey, type CellReading, type ColumnFilter, type TabNarrowing, type ValueChoice } from './filter-model.js';

/** Case and width are ignored: "Ａ" and "a" match "A". */
const fold = (text: string): string => text.normalize('NFKC').toLowerCase();

/** The text a cell shows that may be matched: its values, joined as the table joins key properties; nothing for a blank or a masked value. */
function matchableText(cell: CellReading): string | undefined {
  if ('blank' in cell) return undefined;
  // the "…" ends a cut start by the web, not by the source: it is never matched
  if ('cut' in cell) return cell.text === '' ? undefined : cell.text.replace(/…$/, '');
  if ('parts' in cell) {
    const texts = cell.parts.map(matchableText).filter((text): text is string => text !== undefined);
    return texts.length === 0 ? undefined : texts.join(' · ');
  }
  return cell.text;
}

export function cellChoice(cell: CellReading): ValueChoice | undefined {
  // a cut start is not a value: no choice lists it, and two cut values are never the same choice
  if ('cut' in cell) return undefined;
  if ('blank' in cell) return cell.blank === 'empty' || cell.blank === 'notMapped' ? { blank: cell.blank } : undefined;
  if (!('parts' in cell) && !('cut' in cell) && cell.choice !== undefined) return { value: cell.choice };
  const text = matchableText(cell);
  return text === undefined ? undefined : { value: text };
}

type BoundProblem = 'unreadable' | 'order';

/** A range as typed: nothing set, bounds that cannot be used (which narrows nothing), or the bounds to apply. */
type Range<Bound> = { readonly state: 'none' } | { readonly state: 'bad'; readonly problem: BoundProblem; readonly field: 'low' | 'high' } | { readonly state: 'ok'; readonly low?: Bound; readonly high?: Bound };

// separators of thousands as people type them: commas, spaces and the narrow and non-breaking spaces a copied number may hold
const GROUP_SEPARATORS = /[,\s  ]/g;

/** A typed number as decimal text, nothing when the field is empty, or `false` when it cannot be read. */
function readNumber(typed: string): string | undefined | false {
  const trimmed = typed.trim();
  if (trimmed === '') return undefined;
  return canonicalNumberText(trimmed.replace(GROUP_SEPARATORS, '').replace(/^\+/, '')) ?? false;
}

export function numberRange(minimum: string, maximum: string): Range<string> {
  const low = readNumber(minimum);
  const high = readNumber(maximum);
  if (low === false) return { state: 'bad', problem: 'unreadable', field: 'low' };
  if (high === false) return { state: 'bad', problem: 'unreadable', field: 'high' };
  if (low === undefined && high === undefined) return { state: 'none' };
  if (low !== undefined && high !== undefined && (compareNumbers(low, high) ?? 0) > 0) return { state: 'bad', problem: 'order', field: 'low' };
  return { state: 'ok', ...(low === undefined ? {} : { low }), ...(high === undefined ? {} : { high }) };
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'] as const;
// "28 Oct 2026, 09:40:12" as the table writes times (the comma, the seconds and the time are optional), or "2026-10-28T09:40:12" in ISO-8601 with an optional "Z"
const SHOWN_TIME = /^(\d{1,2}) ([a-z]{3}) (\d{4})(?:,? (\d{2}):(\d{2})(?::(\d{2}))?)?$/i;
const ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2}))?)?Z?$/i;

const NANOS_PER_MILLI = 1_000_000n;
const SECOND_NANOS = 1_000_000_000n;
const MINUTE_NANOS = 60n * SECOND_NANOS;
const DAY_NANOS = 24n * 60n * MINUTE_NANOS;

/** A typed bound read as a calendar time: the instant it starts at, in nanoseconds, and how long it lasts (its second, its minute, or its day when no time is typed). */
interface TypedSpan {
  readonly start: bigint;
  readonly length: bigint;
}

interface TypedTime {
  readonly year: number;
  readonly month: number;
  readonly day: number;
  readonly hours: string | undefined;
  readonly minutes: string | undefined;
  readonly seconds: string | undefined;
}

function spanOf({ year, month, day, hours, minutes, seconds }: TypedTime): TypedSpan | undefined {
  const hour = Number(hours ?? 0);
  const minute = Number(minutes ?? 0);
  const second = Number(seconds ?? 0);
  const milliseconds = Date.UTC(year, month, day, hour, minute, second);
  const date = new Date(milliseconds);
  // Date.UTC rolls "31 Feb" over to March and "24:10" to the next day; a time that does not come back as typed does not exist
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month || date.getUTCDate() !== day || date.getUTCHours() !== hour || date.getUTCMinutes() !== minute || date.getUTCSeconds() !== second) return undefined;
  const length = hours === undefined ? DAY_NANOS : seconds === undefined ? MINUTE_NANOS : SECOND_NANOS;
  return { start: BigInt(milliseconds) * NANOS_PER_MILLI, length };
}

function readSpan(typed: string): TypedSpan | undefined | false {
  const trimmed = typed.trim();
  if (trimmed === '') return undefined;
  const shown = SHOWN_TIME.exec(trimmed);
  if (shown !== null) {
    const [, day = '', name = '', year = '', hours, minutes, seconds] = shown;
    const month = MONTHS.findIndex((candidate) => candidate === name.toLowerCase());
    return month < 0 ? false : (spanOf({ year: Number(year), month, day: Number(day), hours, minutes, seconds }) ?? false);
  }
  const iso = ISO_TIME.exec(trimmed);
  if (iso === null) return false;
  const [, year = '', month = '', day = '', hours, minutes, seconds] = iso;
  return spanOf({ year: Number(year), month: Number(month) - 1, day: Number(day), hours, minutes, seconds }) ?? false;
}

/** A date range in nanoseconds since the epoch, UTC: From from the start of its second, minute or day, To to the last instant of its own, both included. */
export function dateRange(from: string, to: string): Range<bigint> {
  const start = readSpan(from);
  const end = readSpan(to);
  if (start === false) return { state: 'bad', problem: 'unreadable', field: 'low' };
  if (end === false) return { state: 'bad', problem: 'unreadable', field: 'high' };
  if (start === undefined && end === undefined) return { state: 'none' };
  const low = start?.start;
  const high = end === undefined ? undefined : end.start + end.length - 1n;
  if (low !== undefined && high !== undefined && low > high) return { state: 'bad', problem: 'order', field: 'low' };
  return { state: 'ok', ...(low === undefined ? {} : { low }), ...(high === undefined ? {} : { high }) };
}

/** A cell's time as nanoseconds since the epoch: an instant held in milliseconds, a zoned time, or a local one read as UTC, since the table gives every time in UTC. */
function instantOf(cell: CellReading): bigint | undefined {
  if ('blank' in cell || 'parts' in cell || 'cut' in cell) return undefined;
  if (cell.kind === 'number') return typeof cell.value === 'number' && Number.isFinite(cell.value) ? BigInt(Math.trunc(cell.value)) * NANOS_PER_MILLI : undefined;
  if (typeof cell.value !== 'string') return undefined;
  if (cell.kind === 'dateTime') {
    const key = momentKey('dateTime', cell.value);
    return typeof key === 'bigint' ? key : undefined;
  }
  if (cell.kind !== 'date' && cell.kind !== 'localDateTime') return undefined;
  const key = momentKey(cell.kind, cell.value);
  if (typeof key !== 'string') return undefined;
  // the local key is "YYYY-MM-DDTHH:MM:SS.fffffffff"
  const milliseconds = Date.parse(`${key.slice(0, 19)}Z`);
  return Number.isNaN(milliseconds) ? undefined : BigInt(milliseconds) * NANOS_PER_MILLI + BigInt(key.slice(20, 29));
}

const within = <T>(value: T, low: T | undefined, high: T | undefined, compare: (left: T, right: T) => number): boolean =>
  (low === undefined || compare(value, low) >= 0) && (high === undefined || compare(value, high) <= 0);

type CellTest = (cell: CellReading) => boolean;

/** The test a filter puts to its column's cells, or nothing when it narrows nothing (empty, or bounds that cannot be used). */
export function cellTest(filter: ColumnFilter): CellTest | undefined {
  switch (filter.kind) {
    case 'text': {
      const needle = fold(filter.text.trim());
      if (needle === '') return undefined;
      return (cell) => {
        const text = matchableText(cell);
        return text !== undefined && fold(text).includes(needle);
      };
    }
    case 'values': {
      if (filter.chosen.length === 0) return undefined;
      const chosen = new Set(filter.chosen.map(choiceKey));
      return (cell) => {
        const choice = cellChoice(cell);
        return choice !== undefined && chosen.has(choiceKey(choice));
      };
    }
    case 'number': {
      const range = numberRange(filter.minimum, filter.maximum);
      if (range.state !== 'ok') return undefined;
      return (cell) => {
        if ('blank' in cell || 'parts' in cell || 'cut' in cell || cell.kind !== 'number') return false;
        const value = canonicalNumberText(cell.value);
        return value !== undefined && within(value, range.low, range.high, (left, right) => compareNumbers(left, right) ?? 0);
      };
    }
    case 'date': {
      const range = dateRange(filter.from, filter.to);
      if (range.state !== 'ok') return undefined;
      return (cell) => {
        const instant = instantOf(cell);
        return instant !== undefined && within(instant, range.low, range.high, (left, right) => (left < right ? -1 : left > right ? 1 : 0));
      };
    }
    default: {
      const unreachable: never = filter;
      return unreachable;
    }
  }
}

export const isNarrowing = (filter: ColumnFilter): boolean => cellTest(filter) !== undefined;

/** The search text as the words a row must each hold somewhere among its shown cells. */
const searchWords = (search: string): readonly string[] => fold(search).split(/\s+/).filter((word) => word !== '');

/** Whether a word of the search is contained in a cell's shown text; a blank or masked cell holds none. */
export function holdsSearchWord(search: string, cell: CellReading): boolean {
  const text = matchableText(cell);
  if (text === undefined) return false;
  const folded = fold(text);
  return searchWords(search).some((word) => folded.includes(word));
}

/** Whether the search or any filter of the tab narrows its rows; the count and "Clear all" show while one does. */
export const narrows = (narrowing: TabNarrowing): boolean => searchWords(narrowing.search).length > 0 || [...narrowing.filters.values()].some(isNarrowing);

/**
 * The rows a tab lists: those that pass every filter of a shown column and hold every search word in some shown cell. `except` leaves one column's filter out, as a values list
 * counts the rows the other filters leave. A filter on a column that is not shown is not applied.
 */
export function narrowRows<Row>(rows: readonly Row[], narrowing: TabNarrowing, shown: readonly string[], readCell: (row: Row, column: string) => CellReading, except?: string): readonly Row[] {
  const words = searchWords(narrowing.search);
  const tests = shown.flatMap((column) => {
    const filter = narrowing.filters.get(column);
    const test = filter === undefined || column === except ? undefined : cellTest(filter);
    return test === undefined ? [] : [{ column, test }];
  });
  if (words.length === 0 && tests.length === 0) return rows;
  return rows.filter((row) => {
    if (!tests.every(({ column, test }) => test(readCell(row, column)))) return false;
    if (words.length === 0) return true;
    const texts = shown.map((column) => fold(matchableText(readCell(row, column)) ?? ''));
    return words.every((word) => texts.some((text) => text.includes(word)));
  });
}
