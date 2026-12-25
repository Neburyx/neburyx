import { EXPORT_HIDDEN_NOTE } from '@neburyx/contracts';
import type { ScreeningElement } from '@neburyx/contracts';

type SkipReason = NonNullable<ScreeningElement['skipReason']>;
type NotComparedReason = ScreeningElement['notCompared'][number]['reason'];

const plural = (count: number, one: string, many: string): string => `${count.toLocaleString('en-US')} ${count === 1 ? one : many}`;

/** The words of the Screening panel, as the approved design draws them. No domain word: the names of types and lists come from the source profile and the response. */
export const SCREENING_COPY = {
  title: 'Screening',
  loadedOn: (date: string): string => `loaded ${date}`,
  sourceLine: (source: string, published: string | undefined): string => `Source: ${source}${published === undefined ? '' : ` · published ${published}`}`,
  reasonLine: (phrase: string, entryId: string): string => `${phrase} · entry ${entryId}`,
  capNote: (label: string, cap: number, reached: boolean): string => `${label} · configured cap: ${cap} per run${reached ? ', reached' : ''}`,
  noMatchNote: (lists: string): string => `screened against ${lists}, nothing close`,
  close: 'Close',
  loading: 'Reading the screening result',
  noNetwork: 'no network',
  listsUsed: 'Lists used',
  possibleMatches: 'Possible matches',
  /** The note of Not shown when no Possible matches heading is drawn (every shown match is partly screened): the cap as the design words it, with how the counts are known. */
  capStated: (cap: number, reached: boolean, quality: 'exact' | 'lowerBound'): string => `configured cap: ${cap} per run${reached ? ', reached' : ''} · counts ${quality === 'exact' ? 'exact' : 'a lower bound'}`,
  partlyScreened: 'Partly screened',
  /** The collapse row of frame O under the first cards of a long Partly screened group; "show fewer" is not drawn and is the product's. */
  morePartly: (count: number): string => `··· ${count.toLocaleString('en-US')} more partly screened ···`,
  showFewerPartly: '··· show fewer ···',
  partlyScreenedNote: 'some values were not compared',
  skipped: 'Skipped',
  notReached: 'Not reached',
  notShown: 'Not shown',
  noMatch: 'No match',
  notScreened: 'not screened, so not “no match”',
  possibleMatch: 'Possible match',
  notAFinding: 'A possible match is not a finding. Check it against the source before you rely on it.',
  selectOnCanvas: 'Select on canvas',
  outsideView: 'Outside the current view',
  foot: 'Local lists only. Nothing left this server.',
  partlyScreenedChip: 'Partly screened',
  matchesNotShownUncounted: 'Matches not shown, cap reached',
  /** Stands wherever no figure is sent, whether or not anything was left out, so it says nothing about what the person cannot read. */
  readableOnly: EXPORT_HIDDEN_NOTE,
  noMatchAmongCompared: 'No match among the values compared',
  nothingScreenedTitle: 'Nothing was screened',
  nothingScreenedNoList: 'No operator list is loaded on this server, so there was nothing to compare against. This is not “no match”.',
  nothingScreenedLoad: 'An operator loads lists on this server.',
  stoppedBody: 'Entities not reached were not screened, so they are not “no match”.',
  stoppedIn: (listId: string): string => `It stopped in ${listId}.`,
  stoppedEarly: 'The run stopped early.',
  unavailableNote: 'The entity is gone or you cannot read it. The two are not told apart.',
  notComparedLabel: 'Not compared:',
  partlyNotCompared: 'Partly screened · not compared:',
  readAgain: 'Read the screening result again',
  nothingScreenedAllSkipped: 'Every entity was skipped, so nothing was compared. This is not “no match”. The reasons are listed below.',
  stoppedTitle: 'Screening stopped at its comparison limit',
  stopped: 'stopped',
  expiredTitle: 'This result has expired',
  expiredBody: 'Screening results are kept for a short time and are checked again each time they are opened.',
  expiredAction: 'Run the screening again for a current result.',
  maskingTitle: 'Masking is on in your view',
  maskingBody: 'Some values are masked in your view and were not shown.',
  reasons: {
    masked: 'Skipped · masked',
    unavailable: 'Skipped · not available',
    'no-roles': 'Skipped · no name mapped',
    'nothing-to-compare': 'Skipped · nothing to compare',
    'no-list-for-kind': 'Skipped · no list for kind',
  } satisfies Record<SkipReason, string>,
  notReachedChip: 'Not reached',
} as const;

export const entitiesText = (count: number): string => plural(count, 'entity', 'entities');
export const listsText = (count: number): string => `${count.toLocaleString('en-US')} operator ${count === 1 ? 'list' : 'lists'}`;
type CountQuality = 'exact' | 'estimated' | 'lowerBound' | 'unknown';

/** A list's entry count with its label, in the words of the frames; every quality is drawn so that a wider contract needs no change here. */
export function entriesText(count: number, quality: CountQuality): string {
  switch (quality) {
    case 'exact':
      return `${plural(count, 'entry', 'entries')} · exact`;
    case 'estimated':
      return `~${plural(count, 'entry', 'entries')} · estimated`;
    case 'lowerBound':
      return `≥ ${plural(count, 'entry', 'entries')} · lower bound`;
    case 'unknown':
      return 'number of entries not known';
  }
}

/** The frame's phrase for why a match was found, from the reason's code and the kind of term; an unknown code keeps the server's own text. */
export function reasonPhrase(match: { readonly reasons: readonly { readonly code: string }[]; readonly term: { readonly kind: 'name' | 'identifier' }; readonly explanation: string }): string {
  const [first] = match.reasons;
  if (match.reasons.length !== 1 || first === undefined) return match.explanation;
  if (first.code === 'exact') return match.term.kind === 'name' ? 'Same name' : 'Identifier of the same kind and value';
  if (first.code === 'token-order') return 'Same words in another order';
  if (first.code === 'edit-distance' && match.term.kind === 'name') return 'Name differs by one or two characters';
  return match.explanation;
}
export const capNote = (quality: 'exact' | 'lowerBound'): string => `cap reached · counts ${quality === 'exact' ? 'exact' : 'a lower bound'}`;
export const matchesNotShown = (count: number, quality: 'exact' | 'lowerBound'): string => `${quality === 'lowerBound' ? '≥ ' : ''}${plural(count, 'match', 'matches')} not shown, cap reached`;

/** One phrase of "Not compared:" for a reason and a count; the words of the design. */
export function notComparedPhrase(reason: NotComparedReason, count: number): string {
  switch (reason) {
    case 'masked':
      return plural(count, 'value masked', 'values masked');
    case 'empty-or-too-long':
      return plural(count, 'value empty or too long', 'values empty or too long');
    case 'past-the-first-ten':
      return `${plural(count, 'value', 'values')} past the first 10 of their kind`;
    case 'no-list-for-kind':
      return `${plural(count, 'identifier', 'identifiers')} of a kind no list carries`;
    case 'names-not-mapped':
      return 'names (none mapped)';
    case 'identifiers-not-mapped':
      return 'identifiers (none mapped)';
    case 'budget-spent':
      return `${plural(count, 'value', 'values')}, comparison limit spent`;
  }
}

export const capLabel = (quality: 'exact' | 'lowerBound'): string => (quality === 'exact' ? 'exact' : 'lower bound');
