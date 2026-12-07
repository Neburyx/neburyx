import { formatNumber } from '../workspace/scope-text.js';

export const LEADS_COPY = {
  listName: 'Leads',
  addToCanvas: 'Add to canvas',
  adding: 'Adding…',
  onCanvas: 'On canvas',
  notOnCanvas: 'Not on the canvas',
  selectOnCanvas: 'Select on canvas',
  notAdded: 'Not added. Nothing on the canvas changed.',
  dropped: 'Not added. This changed while it was working. Nothing on the canvas changed.',
  closed: 'This investigation is closed',
  outOfDate: 'Out of date. Refresh the leads to add.',
  readBeforeChange: 'These leads were read before something changed.',
  refresh: 'Refresh',
  notAvailable: 'Not available',
  noElement: 'No element can be shown',
  elementNotAvailable: 'This element is not available.',
  nothingChanged: 'Nothing on the canvas changed.',
  readOnly: 'Read only. Nothing is added to the canvas until you press Add to canvas.',
  maskedOnly: 'Masked values only. Source data is unchanged.',
  reading: 'Reading…',
  readingElement: 'Reading this element…',
  pressToRead: 'Press an element to read it.',
  close: 'Close',
  notShown: 'More leads were found than are shown; how many is not known.',
  showFewer: 'Show fewer leads',
  footer: 'Adding a lead puts its cited elements on the canvas. Nothing changes until you click it.',
  closedFooter: 'This investigation is closed. You can read the leads and open their elements. Nothing can be added.',
  selected: 'Selected on the canvas.',
  loading: 'Reading the leads…',
  pattern: 'Pattern',
} as const;

export interface FailureWords {
  readonly headline: string;
  readonly sentence: string;
  readonly retry: boolean;
}

export const FAILURE_WORDS: { readonly [K in 'could-not-read' | 'no-longer-valid' | 'not-found' | 'unavailable']: FailureWords } = {
  'could-not-read': { headline: 'The leads could not be read', sentence: 'Nothing on the canvas changed. Try again.', retry: true },
  'no-longer-valid': { headline: 'This result is no longer valid', sentence: 'Run it again to get leads for the investigation as it is now.', retry: false },
  'not-found': { headline: 'This result was not found', sentence: 'Run it again to get a new result.', retry: false },
  unavailable: { headline: 'Leads are not available right now', sentence: 'Try again in a moment.', retry: true },
};

export const TRY_AGAIN = 'Try again';

export const showMoreText = (count: number): string => `Show ${formatNumber(count)} more lead${count === 1 ? '' : 's'}`;

export const onCanvasText = (drawn: number, of: number): string => `${formatNumber(drawn)} of ${formatNumber(of)} on the canvas · exact`;

export const notOnCanvasText = (count: number): string => `${formatNumber(count)} not on the canvas · exact`;

export const addSomeText = (count: number): string => `Add ${formatNumber(count)} to canvas`;

export const rangeTitle = (first: number, last: number): string => `Cited elements ${first}–${last}`;

export const leadName = (rank: number, title: string, type: string | undefined): string => [`Lead ${rank}`, title, ...(type === undefined ? [] : [type])].join(', ');

export const citationName = (number: number, title: string | undefined, type: string | undefined): string =>
  title === undefined ? `Citation ${number}, ${LEADS_COPY.notAvailable.toLowerCase()}` : [`Citation ${number}`, title, ...(type === undefined ? [] : [type])].join(', ');

export const rangeName = (first: number, last: number): string => `Citations ${first} to ${last}`;
