import type { AgentRunStatusResponse } from '@neburyx/contracts';
import { formatNumber } from '../workspace/scope-text.js';
import { agentCountText } from './count-text.js';
import { durationText } from './run-elapsed.js';
import type { StartRefusal } from './run-session.js';
import type { StartOrigin } from './run-start.js';

type RunState = AgentRunStatusResponse['state'];
type Cause = NonNullable<AgentRunStatusResponse['cause']>;
type StepState = AgentRunStatusResponse['steps'][number]['state'];
type StepReason = NonNullable<AgentRunStatusResponse['steps'][number]['reason']>;

export const AGENT_COPY = {
  title: 'Look for me',
  close: 'Close',
  intro:
    'Runs a fixed set of checks on what is loaded and on the source around it, then ranks what stands out. No model is used. Every read is bounded and read-only, on this investigation’s source only.',
  nothingAdded: 'Nothing is added to the canvas unless you choose it.',
  startsFrom: 'Starts from',
  limitsHeading: 'Server-authored limits',
  budgetHeading: 'Server-authored budget',
  start: 'Start',
  starting: 'Starting…',
  cancel: 'Cancel',
  cancellingButton: 'Cancelling…',
  checkAgain: 'Check again',
  runAgain: 'Run again',
  tryAgain: 'Try again',
  showThatRun: 'Show that run',
  showLeads: 'Show leads',
  checkedList: 'Checked list',
  steps: 'Phases',
  leads: 'Leads',
  notCurrent: 'not current',
  partial: 'partial',
  stepsLabel: 'Phases',
  cancellingNotice: 'Stopping the run. This can take a moment.',
  cancelFailed: 'Could not reach the server to cancel. The run may still be going.',
  lostContact: 'Lost contact with the run. It may still be going. Checking again every few seconds.',
  sessionEndedRunning: 'Your session ended. This panel cannot say how the run is going.',
  alreadyEnded: 'This run had already ended.',
  noLongerAvailable: 'This run is no longer available.',
  nothingAddedSentence: 'Nothing was added to the canvas.',
  stepWaiting: 'A step is waiting for your confirmation',
  readingStep: 'Reading what this step needs…',
  confirmAndRun: 'Confirm and run',
  confirming: 'Confirming…',
  decline: 'Decline',
  declining: 'Declining…',
  confirmed: 'Confirmed. The check is about to run.',
  updatesItself: 'This updates by itself.',
  decisionNotRecorded: 'This could not be recorded, so nothing was run.',
  decisionNotSent: 'Not sent. Could not reach the server. Nothing ran and nothing was skipped.',
} as const;

const readsText = (reads: number): string => `${formatNumber(reads)} ${reads === 1 ? 'read' : 'reads'}`;

/** The cost of the waiting check: its declared maximum, labelled, or not known; then the reads left of the run's budget. The figure is returned apart so the card can set it off. Where the server sends no reads left, no figure is drawn at all. */
export function waitCostText(cost: { readonly reads: number } | undefined, readsLeft: number | undefined): { readonly before: string; readonly figure?: string; readonly after: string } {
  if (readsLeft === undefined) return { before: 'This check reads wider than a normal one.', after: '' };
  const left = `${readsText(readsLeft)} ${readsLeft === 1 ? 'is' : 'are'} left.`;
  if (cost === undefined) return { before: `This check reads wider than a normal one. Its cost is not known. ${left}`, after: '' };
  return { before: 'This check reads wider than a normal one. It needs ', figure: `up to ${readsText(cost.reads)} · maximum`, after: `; ${left}` };
}

/** The note under the waiting check's buttons, with the time left to decide. */
export const waitNoteText = (timeLeftMs: number): string =>
  `It runs once, on the reads that are left, not on a new budget. The time limit is paused while you decide. Decline skips this check and the run goes on. The confirmation lapses if you cancel the run, after ${durationText(timeLeftMs)}, or if the server restarts.`;

/** A call of a step that did not run: its line after the pattern's label, and the sentence under it where the frame gives one. */
export const CALL_NOT_RUN_WORDS: { readonly [R in StepReason]: { readonly line: string; readonly sentence?: string } } = {
  declined: { line: 'not run · declined', sentence: 'You declined this check, so it did not run. The run goes on.' },
  'confirmation-expired': { line: 'not run · confirmation expired', sentence: 'The confirmation was not given in time, so the check did not run. The run went on.' },
  'over-allowance': { line: 'not run · over limit' },
};

export const STATE_CHIPS: { readonly [S in RunState]: string } = {
  running: 'Running',
  waiting: 'Waiting for you',
  finished: 'Finished',
  'found-nothing': 'Finished · found nothing',
  cancelled: 'Cancelled',
  failed: 'Failed',
  'limit-reached': 'Limit reached',
};

export const CANCELLING_CHIP = 'Cancelling';

/** The headline and the sentence of how a run ended, one entry for every cause (a missing one does not compile). The numbers of a limit are the record's. */
export interface EndWords {
  readonly headline: string;
  readonly sentence: string;
}

export interface LimitFigures {
  readonly reads: number;
  readonly timeMs: number;
  readonly steps: number;
  readonly rows: number;
}

const REACHED_LEAD_STEP = 'had finished and the plan had reached its lead step. What was found so far is shown and marked partial.';

export const CAUSE_WORDS: { readonly [C in Cause]: (limits: LimitFigures) => EndWords } = {
  'cancelled-by-user': () => ({ headline: 'You stopped this run', sentence: 'Nothing was added to the canvas.' }),
  'access-lost': () => ({ headline: 'What you may see changed', sentence: 'Your access, the masking or the investigation changed during the run, so it ended. Nothing was added to the canvas.' }),
  'access-unchecked': () => ({ headline: 'Your access could not be checked', sentence: 'Whether you may still see this could not be checked, so the run stopped. Nothing was added to the canvas.' }),
  'plan-error': () => ({ headline: 'The run could not follow its plan', sentence: 'The plan did not run as written. Nothing was added to the canvas. The Checked list shows what ran.' }),
  'dispatch-error': () => ({ headline: 'A check could not be started', sentence: 'The run stopped before the check began. Nothing was added to the canvas.' }),
  audit: () => ({ headline: 'The run stopped because it could not be recorded', sentence: 'A run goes on only while it can be recorded. Nothing was added to the canvas.' }),
  store: () => ({ headline: 'The run could not be kept', sentence: 'Its record could not be saved, so the run stopped. Nothing was added to the canvas.' }),
  restart: () => ({ headline: 'The run was interrupted', sentence: 'The server restarted or stopped while the run was going. Nothing was added to the canvas.' }),
  reads: (limits) => ({ headline: `Stopped at the read limit (${limits.reads} reads)`, sentence: '' }),
  time: (limits) => ({ headline: `Stopped at the time limit (${durationText(limits.timeMs)})`, sentence: '' }),
  steps: (limits) => ({ headline: `Stopped at the step limit (${limits.steps} steps)`, sentence: '' }),
  rows: (limits) => ({ headline: `Stopped at the row limit (${limits.rows} rows)`, sentence: '' }),
  'record-size': () => ({ headline: 'Stopped at the size limit of a run’s record', sentence: '' }),
};

/** The sentence under a limit's headline: whether the plan reached its lead step, and whether its leads could be read, decide what it says of them. */
export function limitSentence(finishedPhases: number, leads: 'before-leads' | 'leads-shown' | 'leads-not-read'): string {
  const phases = `${formatNumber(finishedPhases)} ${finishedPhases === 1 ? 'phase' : 'phases'}`;
  switch (leads) {
    case 'before-leads':
      return `${phases} had finished. The plan stopped before it ranked leads, so there are none to show. What ran is in the Checked list.`;
    case 'leads-shown':
      return `${phases} ${REACHED_LEAD_STEP}`;
    case 'leads-not-read':
      return `${phases} had finished and the plan ranked leads, but they could not be read just now. Try again to show them.`;
    default: {
      const unreachable: never = leads;
      return unreachable;
    }
  }
}

/** The headline of a finished run: the leads its result shows, labelled exact, or a lower bound when the result says more were found than shown. */
export function leadsHeadline(shown: number, moreNotShown: boolean): string {
  const noun = shown === 1 && !moreNotShown ? 'lead' : 'leads';
  return agentCountText({ value: shown, quality: moreNotShown ? 'lowerBound' : 'exact' }, `${noun}, ranked`);
}

export const FOUND_NOTHING_WORDS: EndWords = {
  headline: 'Nothing stood out',
  sentence: 'No lead was ranked from what was checked. That is not a clean result: see which checks ran and which did not.',
};

/** Added to the sentence of a run the person stopped, only where the Checked list is offered. */
export const CHECKED_LIST_AFTER_STOP = 'The Checked list shows what ran before you stopped it.';

type StepsOfRun = ReadonlyArray<AgentRunStatusResponse['steps'][number]>;
const RAN: ReadonlySet<StepState> = new Set(['done', 'partial']);
/** Endings that carry no "partial" on their count line. */
const NEVER_PARTIAL: ReadonlySet<RunState> = new Set(['cancelled', 'failed']);

/** The status line of an ended run: its elapsed time where the server sends it, how many of the plan's phases ended done or partial by the server's per-phase list, and "partial" in words where the status says so, except on a cancelled or failed run. */
export const stepsRanLine = (time: string | undefined, state: RunState, steps: StepsOfRun, partial: boolean): string =>
  `${time === undefined ? '' : `${time} · `}${steps.filter((step) => RAN.has(step.state)).length} of ${steps.length} ${steps.length === 1 ? 'phase' : 'phases'} ran${partial && !NEVER_PARTIAL.has(state) ? ' · partial' : ''}`;

/** How a finished run's phases ended, counted from the server's per-phase list: completed, partial and not run (a stopped phase reads as not run), and refused or failed only where a phase has it; it points to the Checked list only where that is offered. */
export function endCountsLine(steps: StepsOfRun, checkedListShown: boolean): string {
  const count = (...states: StepState[]): number => steps.filter((step) => states.includes(step.state)).length;
  const others = (['refused', 'failed'] as const).filter((state) => count(state) > 0).map((state) => `${count(state)} ${state}`);
  return `${[`${count('done')} ${count('done') === 1 ? 'phase' : 'phases'} completed`, `${count('partial')} partial`, ...others, `${count('not run', 'stopped')} not run`].join(', ')}.${checkedListShown ? ' See what was checked.' : ''}`;
}

const REASON_WORDS: { readonly [R in StepReason]: string } = { declined: 'declined', 'confirmation-expired': 'confirmation expired', 'over-allowance': 'over limit' };

/** Which phases ended partial, did not run, were refused or failed, by name, grouped in that order of outcome and in the plan's order within each group, with the reason a phase did not run where the server gave one; empty when every phase is done. */
export function unfinishedPhasesLine(steps: StepsOfRun): string {
  const named = (states: readonly StepState[]): string =>
    steps
      .filter((step) => states.includes(step.state))
      .map((step) => (step.reason === undefined ? stepNameOf(step.key) : `${stepNameOf(step.key)} (${REASON_WORDS[step.reason]})`))
      .join(', ');
  const parts: [string, readonly StepState[]][] = [['Partial', ['partial']], ['Not run', ['not run', 'stopped']], ['Refused', ['refused']], ['Failed', ['failed']]];
  return parts.flatMap(([label, states]) => (named(states) === '' ? [] : [`${label}: ${named(states)}.`])).join(' ');
}

/** The name of each phase of the plan by its key, in the server's order. A key the table lacks shows the generic name. */
const STEP_NAMES: Readonly<Record<string, string>> = {
  'read-selection': 'Read the selection',
  widen: 'Widen to related elements',
  'run-patterns': 'Run the mapped patterns',
  'find-cycles': 'Find cycles',
  'rank-and-group': 'Rank and group',
  'flow-summary': 'Summarize flows',
  'shared-identifiers': 'Find shared identifiers',
};

export const GENERIC_STEP_NAME = 'An unnamed phase';

export const stepNameOf = (key: string): string => (Object.hasOwn(STEP_NAMES, key) ? (STEP_NAMES[key] ?? GENERIC_STEP_NAME) : GENERIC_STEP_NAME);

/** The words of a phase's state on its line, where the state has its own words; a stopped phase reads as not run. */
export const STEP_STATE_WORDS: { readonly [S in StepState]: string } = {
  'not run': 'Not run',
  waiting: 'Waiting for you',
  running: 'Running',
  done: 'Done',
  partial: 'Partial',
  refused: 'Refused',
  failed: 'Failed',
  stopped: 'Not run · stopped',
};

/** Why a phase did not run, after "Not run", with the Checked list's labels. */
export const STEP_REASON_WORDS: { readonly [R in StepReason]: string } = {
  declined: 'Not run · declined',
  'confirmation-expired': 'Not run · confirmation expired',
  'over-allowance': 'Not run · over limit',
};

/** What a phase counts: the read phases the rows they read, the analysis phases what they found; a key with no name counts without a unit. */
const READ_PHASES: ReadonlySet<string> = new Set(['read-selection', 'widen', 'run-patterns']);
const ANALYSIS_PHASES: ReadonlySet<string> = new Set(['find-cycles', 'rank-and-group', 'flow-summary', 'shared-identifiers']);

type PhaseCount = NonNullable<AgentRunStatusResponse['steps'][number]['count']>;

/** A phase's count with its unit and its label after the number ("3 rows read · exact", "≥ 4 found · lower bound", "Count 6 · exact"); "so far" while the phase runs. */
export function phaseCountText(key: string, count: PhaseCount, soFar: boolean): string {
  const unit = READ_PHASES.has(key) ? 'rows read' : ANALYSIS_PHASES.has(key) ? 'found' : undefined;
  if (count.quality === 'unknown') return unit === 'rows read' ? 'Rows read not known' : unit === 'found' ? 'Found not known' : 'Count not known';
  const number = count.quality === 'lowerBound' ? `≥ ${formatNumber(count.value)}` : count.quality === 'estimated' ? `~${formatNumber(count.value)}` : formatNumber(count.value);
  const label = count.quality === 'lowerBound' ? 'lower bound' : count.quality;
  const figure = unit === undefined ? `Count ${number}` : `${number} ${unit}${soFar ? ' so far' : ''}`;
  return `${figure} · ${label}`;
}

/** A server fault or a repeated request: one answer for both, which does not say whether a run started. */
const START_NOT_THROUGH = 'Start did not go through. Try again.';

/** The words of a refused start: the line, and whether Start stays on because a retry can help. */
export const REFUSAL_WORDS: { readonly [K in StartRefusal['kind']]: { readonly text: string; readonly tone: 'amber' | 'red' | 'neutral'; readonly retry: boolean } } = {
  'read-only': { text: 'This investigation is closed, so a run cannot start.', tone: 'amber', retry: false },
  'not-found': { text: 'Look for me is not available for this investigation.', tone: 'amber', retry: false },
  'access-denied': { text: 'Look for me is not available for this investigation.', tone: 'amber', retry: false },
  'source-unavailable': { text: 'Look for me is not available for this investigation.', tone: 'amber', retry: false },
  'run-in-progress': { text: 'A run is already going. Only one can go at a time.', tone: 'amber', retry: false },
  'audit-unavailable': { text: 'The run was not started because it could not be recorded. Try again.', tone: 'red', retry: true },
  'invalid-request': { text: 'That selection could not be used. Select again, then press Start.', tone: 'red', retry: true },
  'key-conflict': { text: START_NOT_THROUGH, tone: 'red', retry: true },
  'internal-error': { text: START_NOT_THROUGH, tone: 'red', retry: true },
  'no-contact': { text: 'Could not reach the server. Nothing was started. Try again.', tone: 'red', retry: true },
  'session-ended': { text: 'Your session ended. Nothing was started.', tone: 'neutral', retry: true },
};

/** What Start will look at, as the frame writes it. */
export function startSourceText(origin: StartOrigin, sent: number, sendable: number): { readonly line: string; readonly note?: string } {
  if (sendable > sent) return { line: `The first ${sent} of ${sendable} loaded elements · exact`, note: 'The rest are not used. Select the ones you want to choose.' };
  if (origin === 'selection') return { line: `${sent} selected ${sent === 1 ? 'element' : 'elements'} · exact` };
  return { line: `The ${sent} ${sent === 1 ? 'element' : 'elements'} loaded on the canvas · exact` };
}

export const NOTHING_LOADED = { line: 'Nothing is loaded on the canvas.', note: 'There is nothing to start from. Load a view first.' } as const;
/** Only rule-derived relationships are selected or loaded, which a run never takes: what is there, and why Start is not offered. */
export function nothingSendableText(origin: StartOrigin, selected: number): { readonly line: string; readonly note: string } {
  if (origin === 'loaded') return { line: 'Only rule-derived relationships are loaded.', note: NOTHING_LOADED.note };
  const which =
    selected === 1 ? '1 selected relationship, rule-derived' : selected === 2 ? '2 selected relationships, both rule-derived' : `${formatNumber(selected)} selected relationships, all rule-derived`;
  return { line: `${which} · exact`, note: 'A run cannot start from rule-derived relationships. Select an entity or a sourced relationship.' };
}

export const planLine = (version: string, phases: number): string => `Plan ${version} · ${phases} ${phases === 1 ? 'phase' : 'phases'}`;
export const fixedPlanLine = (version: string | undefined): string => `${version === undefined ? 'Fixed plan' : `Fixed plan ${version}`} · no model is used · reads this investigation’s source only`;
export const limitsLine = (reads: number, timeMs: number): string => `Up to ${reads} reads · up to ${durationText(timeMs)}`;
export const elapsedOf = (elapsedMs: number, limitMs: number): string => `${durationText(elapsedMs)} of ${durationText(limitMs)}`;
export const readsLine = (used: number, limit: number): string => `Reads ${formatNumber(used)} of ${formatNumber(limit)} · exact`;
