import type { ApiFailure } from '../../api/client.js';
import { canRetry } from '../../failure-notice.js';
import { formatNumber } from '../../workspace/scope-text.js';
import { titleHoldsId } from './id-in-title.js';
import { failureView, maskedRemedy, type FailureView } from '../copy.js';
import { propertyName, reasonOf } from '../../failure-words.js';

/** The words of the run screens: the frames' own where the frames give them, and proposed copy where they do not (listed with the frame differences). Every number comes from an answer. */
export const RUN_COPY = {
  previewTitle: 'Preview pattern',
  runningTitle: 'Running pattern',
  pausedTitle: 'Run paused',
  resultTitle: 'Pattern result',
  draft: 'Draft · not saved',
  changesNotSaved: 'Changes not saved',
  closeDraftTitle: 'Discard this draft?',
  closeDraftText: 'The pattern you have built is not saved.',
  closeDraftConfirm: 'Discard draft',
  closeChangesTitle: 'Discard these changes?',
  closeChangesText: 'The changes you have made to this pattern are not saved.',
  closeChangesConfirm: 'Discard changes',
  keepEditing: 'Keep editing',
  mappingOk: 'The mapping can follow this pattern',
  inPlainWords: 'In plain words',
  start: 'Start',
  bounds: 'Bounds',
  readOnly: 'Read-only',
  searchPlaceholder: 'Search by name or ID',
  savePattern: 'Save pattern…',
  saveChanges: 'Save changes…',
  saveAsNew: 'Save as new…',
  save: 'Save…',
  edit: 'Edit',
  copyToBuilder: 'Copy to builder',
  builtInTitle: 'Built-in typology',
  builtInNote: 'A built-in typology. Copy to builder opens a copy of it; the built-in itself does not change.',
  run: 'Run pattern',
  runAgain: 'Run again',
  loadingPreview: 'Reading the pattern in words…',
  previewFailed: 'The preview could not be made.',
  countsAlways: 'Counts are always labelled Exact, Lower bound or Estimated. When a count is unknown, no number is shown.',
  aboutCounts: 'About these counts',
  cancelled: 'Run cancelled. Nothing was added to the graph. Your draft is kept.',
  cancelRun: 'Cancel run',
  cancelNote: 'Cancelling stops the run and keeps your draft.',
  startingFrom: 'Starting from',
  slow: 'Large sources can take longer.',
  noCounts: 'No counts until the run finishes',
  noCountsLine: 'Matches appear together with an exact count or a labelled lower bound. Nothing is changed in the source.',
  runningStatus: 'Running',
  estimated: 'Estimated',
  lowerBound: 'Lower bound',
  exact: 'Exact',
  heavyNumberUnknown: 'The number is not known; it could be higher.',
  heavyStopped: 'The run stopped before reading matches, to protect the source. Nothing was changed.',
  choose: 'What would you like to do?',
  refine: 'Refine filters',
  refineLine: 'Add conditions or a date window, then run again. No matches are shown yet.',
  cancel: 'Cancel',
  editPattern: 'Edit pattern',
  matches: 'Matches',
  match: 'Match',
  showAllProperties: (count: number): string => `Show all properties (${count})`,
  showFewerProperties: 'Show fewer properties',
  evidence: 'Evidence',
  noEvidence: 'No evidence reference came with this match.',
  addToGraph: 'Add to graph',
  onGraph: 'On the graph',
  path: 'Path',
  gap: 'an entity without an ID',
  hiddenEntity: 'an entity',
  unusableRelationship: 'a relationship',
  previous: 'Previous',
  next: 'Next',
  readingPage: 'Reading the next page…',
  chosen: 'Chosen',
  chooseOne: 'Choose one',
  none: 'No match found',
  runFailed: 'The run could not be made.',
  tryAgain: 'Try again',
  pickOne: 'You must pick one to run.',
  maskedByPolicy: 'masked by policy',
  maskedNeverMatch: 'Masked values are never used to match.',
  hiddenValue: 'A value of this pattern is hidden from you, so its steps cannot be shown in words. Running it uses the stored value.',
  draftName: 'Draft',
} as const;

export const typesMatching = (typeName: string, text: string): string => `${typeName}s matching “${text}”`;
export const typesOnCanvas = (typeName: string): string => `${typeName}s on the canvas`;
export const startFrom = (typeName: string): string => `Start from: ${typeName}`;
export const startHelper = (typeName: string): string => `From the ${typeName} selected on the canvas, or search.`;
export const boundsLine = (limit: number, cap: number): string => `${RUN_COPY.readOnly} · up to ${formatNumber(limit)} matches per page · a count above ${formatNumber(cap)} shows as “at least ${formatNumber(cap)}”`;
export const startingFromLine = (name: string, typeName: string, id: string | undefined): string => [name, typeName, id !== undefined && titleHoldsId(name, id) ? undefined : id].filter((part) => part !== undefined && part !== '').join(' · ');
export const elapsedText = (seconds: number): string => `${seconds} s elapsed. ${RUN_COPY.slow}`;
export const pausedHeadline = (count: number): string => `Estimated ≥ ${formatNumber(count)} matches`;
export const pausedLine = (name: string): string => `This pattern may match a lot from ${name}. ${RUN_COPY.heavyNumberUnknown}`;
export const continueLine = (limit: number, count: number): string => `Shows the first ${formatNumber(limit)} matches. The count stays a lower bound: “at least ${formatNumber(count)}”.`;
export const searchSummary = (shown: number, total: string | undefined): string => `${formatNumber(shown)} ${shown === 1 ? 'match' : 'matches'} on this page${total === undefined ? '' : ` of ${total}`}. Type more to narrow.`;
export const noMatchText = (name: string): string => `Nothing in this source follows this pattern from ${name}. Try fewer conditions or a longer date window.`;
export const runFromAnother = (typeName: string): string => `Run from another ${typeName}`;
export const countedBy = (time: string): string => `Counted by the source. Run at ${time} UTC.`;
export const estimatedBy = (time: string): string => `Estimated by the source. Run at ${time} UTC.`;
export const noCountBy = (time: string): string => `The source gave no count. Run at ${time} UTC.`;
export const showingFirst = (returned: number): string => `Showing the first ${formatNumber(returned)}; the total is not known.`;
export const showingPage = (from: number, to: number): string => `Showing ${formatNumber(from)} to ${formatNumber(to)}; the total is not known.`;
export const showingHeading = (from: number, to: number, of: string | undefined): string => `${RUN_COPY.matches} · showing ${formatNumber(from)} to ${formatNumber(to)}${of === undefined ? '' : ` of ${of}`}`;
export const cutMatchesLine = (count: number): string => `${formatNumber(count)} ${count === 1 ? 'match has' : 'matches have'} a cut value.`;
export const matchesWord = (count: number): string => `${formatNumber(count)} ${count === 1 ? 'match' : 'matches'}`;
export const addAll = (count: number): string => `Add all ${formatNumber(count)} to graph`;
export const addThese = (count: number): string => `Add these ${formatNumber(count)} to graph`;
export const utcTime = (at: Date): string => at.toISOString().slice(11, 16);

/** The masked property a run was refused for, when it was refused for one the server named. */
export function maskedConditionOf(failure: ApiFailure | undefined): string | undefined {
  if (failure === undefined || reasonOf(failure) !== 'pattern-masked-condition') return undefined;
  const property = 'details' in failure ? failure.details?.property : undefined;
  return typeof property === 'string' ? propertyName(property) : undefined;
}

/** The sentence of a failed pattern run, in the table's words, with Try again only where a retry can help: the server says so, or for the client's own failures when the network or the page failed. */
export function runFailureView(failure: ApiFailure, sourceName: string, maskLocked = false): FailureView {
  const view = failureView(failure, sourceName);
  const property = maskedConditionOf(failure);
  // a refusal for masking says why, and sending it again gives the same answer
  if (property !== undefined) return { text: maskedRemedy(property, maskLocked), detail: view.detail };
  const retryable = canRetry(failure) && ('retryable' in failure ? failure.retryable : failure.code === 'NETWORK_UNAVAILABLE' || failure.code === 'UNEXPECTED_FAILURE');
  const trace = 'traceId' in failure && (failure.code === 'CONFLICT' || failure.code === 'ACCESS_DENIED' || failure.code === 'INTERNAL_ERROR') ? ` Trace ${failure.traceId}.` : '';
  const { action, ...rest } = view;
  return { ...rest, text: `${view.text}${trace}`, ...(action !== undefined && retryable ? { action } : {}) };
}
