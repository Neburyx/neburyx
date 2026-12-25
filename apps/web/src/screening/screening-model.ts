import type { ScreeningElement, ScreeningResponse } from '@neburyx/contracts';

/** What the panel shows of one element: its caption as the canvas shows it (masked as the canvas masks it) and its type's name. An element the canvas does not hold has no caption: it is never named from the result. */
export interface ScreeningSubject {
  readonly caption: string | undefined;
  readonly typeName: string;
  readonly drawn: boolean;
}

export type ScreeningMatch = ScreeningElement['matches'][number];

type ScreeningCounts = Extract<ScreeningResponse['coverage'], { readonly matches: unknown }>;

export interface ScreeningEntry {
  readonly element: ScreeningElement;
  readonly subject: ScreeningSubject;
}

export interface ScreeningView {
  readonly lists: ScreeningResponse['lists'];
  /** The figures of the run; absent where the server sends none, and then no count is drawn. */
  readonly counts: ScreeningCounts | undefined;
  /** Every element, as the result lists them. */
  readonly total: number;
  /** Fully screened elements with at least one possible match shown: the cards of Possible matches. */
  readonly matched: readonly ScreeningEntry[];
  readonly partly: readonly ScreeningEntry[];
  readonly skipped: readonly ScreeningEntry[];
  readonly notReached: readonly ScreeningEntry[];
  /** Elements that have possible matches the cap left out, whether or not some of their matches are shown. */
  readonly notShown: readonly ScreeningEntry[];
  /** Fully screened elements with no match: counted, and named by the lists they were screened against. */
  readonly noMatch: number;
  /** No list was loaded, or no element was compared at all: the panel says so and never "no match". Where no figure is sent, elements may have been left out, so it is never said that none was compared. */
  readonly nothingScreened: 'no-list' | 'all-skipped' | undefined;
  readonly stopped: boolean;
  /** The session's masking is on and the result holds an element that is masked now. */
  readonly maskedNow: boolean;
}

/** The matches of an element the cap left out. */
const hiddenCount = (element: ScreeningElement): number => Math.max(0, element.matchedCount - element.matches.length);

/** The sections of the panel from a result and the way the canvas names each element. Every element lands in exactly one of the sections that say what was done with it; "no match" is only a count of fully screened elements. */
export function screeningViewOf(response: ScreeningResponse, subjectOf: (element: ScreeningElement) => ScreeningSubject, masked: boolean): ScreeningView {
  const entries = response.elements.map((element): ScreeningEntry => ({ element, subject: subjectOf(element) }));
  const by = (keep: (entry: ScreeningEntry) => boolean): readonly ScreeningEntry[] => entries.filter(keep);
  const screened = by((entry) => entry.element.state === 'screened');
  const matched = screened.filter((entry) => entry.element.matches.length > 0);
  const compared = entries.filter((entry) => entry.element.state === 'screened' || entry.element.state === 'partly-screened').length;
  const counts = 'matches' in response.coverage ? response.coverage : undefined;
  return {
    lists: response.lists,
    counts,
    total: entries.length,
    matched,
    partly: by((entry) => entry.element.state === 'partly-screened'),
    skipped: by((entry) => entry.element.state === 'skipped'),
    notReached: by((entry) => entry.element.state === 'not-reached'),
    notShown: by((entry) => hiddenCount(entry.element) > 0),
    noMatch: screened.filter((entry) => entry.element.matchedCount === 0).length,
    nothingScreened: response.lists.length === 0 ? 'no-list' : counts !== undefined && compared === 0 && entries.every((entry) => entry.element.state === 'skipped') ? 'all-skipped' : undefined,
    stopped: !response.coverage.complete,
    maskedNow: masked && entries.some((entry) => entry.element.skipReason === 'masked'),
  };
}

/** The list IDs and versions a "no match" was said against: "internal-review v3 and synthetic-sanctions v14". */
export function listsLine(lists: ScreeningResponse['lists']): string {
  const names = lists.map((list) => `${list.listId} ${list.version}`);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

/** A date in the frame's form, "20 Nov 2026", from an ISO time; the text as given when it does not parse. */
export function shortDate(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return `${date.getUTCDate()} ${date.toLocaleString('en-US', { month: 'short', timeZone: 'UTC' })} ${date.getUTCFullYear()}`;
}
