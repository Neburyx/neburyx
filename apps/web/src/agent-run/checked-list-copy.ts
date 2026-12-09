import { AGENT_CHECK_PAST_LIMIT, ASSISTANT_STEP_RUN_PREFIXES, type AgentCheckedListItem, type AgentCheckedListResponse, type AgentCheckFigure, type AgentCheckLimit, type AgentCheckNotDoneCode, type AgentCheckNotRunReason, type AgentCheckState } from '@neburyx/contracts';
import { formatNumber } from '../workspace/scope-text.js';
import { agentCountText } from './count-text.js';
import { stepNameOf, GENERIC_STEP_NAME, type LimitFigures } from './copy.js';
import { durationText } from './run-elapsed.js';

export const CHECKED_LIST_COPY = {
  listLabel: 'Checks of this run',
  countsLabel: 'Checks by state',
  loading: 'Reading the checked list',
  couldNotRead: 'The list could not be read.',
  notAvailable: 'This list is not available.',
  notEnded: 'The list is available when the run ends.',
  fromAudit: 'Shown from the record of the steps that ran. No counts are shown.',
  incomplete: 'This list is incomplete. The record does not cover every check.',
  patternsChanged: 'The mapped patterns have changed since this run. Each pattern keeps its state, without its name.',
  fixedLine: 'Figures reflect what you may see now.',
  earlierPlanCheck: 'A check of an earlier plan',
  unnamedPattern: 'A mapped pattern',
  pastLimit: 'Patterns past the plan’s limit',
  flowWindowAllDates: 'All dates were read, up to the day the run started.',
} as const;

/** The chip of each state, and the word of its count in the header; "Not run" takes its reason after it. */
export const CHECK_STATE_CHIPS: { readonly [S in AgentCheckState]: string } = { completed: 'Completed', partial: 'Partial', failed: 'Failed', 'not-run': 'Not run' };
const CHECK_STATE_COUNT_WORDS: { readonly [S in AgentCheckState]: string } = { completed: 'completed', partial: 'partial', failed: 'failed', 'not-run': 'not run' };

/** Why a check did not run: the words after "Not run" on its chip, and its sentence, as frames A and B write them. None says the check found nothing. */
export const NOT_RUN_WORDS: { readonly [R in AgentCheckNotRunReason]: { readonly chip: string; readonly sentence: string } } = {
  'not-mapped': { chip: 'not mapped', sentence: 'This source’s mapping does not provide what the check needs, so the check is not offered.' },
  'not-offered': { chip: 'not offered', sentence: 'The plan does not offer this check for this source.' },
  'no-anchor-parameter': { chip: 'no anchor parameter', sentence: 'The check has no starting point defined, so it could not start.' },
  'invalid-definition': { chip: 'invalid definition', sentence: 'The check’s definition is not valid, so it was not run.' },
  'not-recorded': { chip: 'not recorded', sentence: 'The record does not say whether this check ran.' },
  'no-anchor-found': { chip: 'no anchor found', sentence: 'The check had nothing to start from in what was read. This is not a result.' },
  refused: { chip: 'refused', sentence: 'The call for this check was refused, so it did not run.' },
  'over-limit': { chip: 'over limit', sentence: 'The check would have gone past a limit, so it did not run.' },
  stopped: { chip: 'stopped', sentence: 'The run was stopped before this check returned a result. Half a result is not shown.' },
  declined: { chip: 'declined', sentence: 'You declined this check, so it did not run.' },
  'confirmation-expired': { chip: 'confirmation expired', sentence: 'The confirmation was not given in time, so the check did not run. The run went on.' },
  'not-reached': { chip: 'not reached', sentence: 'The run ended before it reached this check.' },
};

/** What a partial check did not do, as a clause after its figures. No clause names a value or says what was masked. */
const NOT_DONE_WORDS: { readonly [C in AgentCheckNotDoneCode]: string } = {
  'page-limit': 'the page limit was reached before the end',
  'read-budget': 'the read budget ran out before the last',
  deadline: 'the time limit was reached before the last',
  stopped: 'the check was stopped before the end',
  'skipped-masked': 'some items were skipped',
  'skipped-incomplete': 'some incomplete items were skipped',
  'leads-cut': 'more leads were ranked than are shown',
  'call-failed': 'one of its calls failed',
  'call-refused': 'one of its calls was refused',
  'call-stopped': 'one of its calls was stopped',
  'over-limit': 'one of its calls would have gone past a limit',
  declined: 'you declined one of its calls',
  'confirmation-expired': 'the confirmation of one of its calls was not given in time',
  'part-not-read': 'part of what it set out to read was not read',
  'wait-not-held': 'one of its calls was not made',
  incomplete: 'part of it was not done',
};

const NO_RESULT = 'There is no result for this check.';

/** Why a failed check has no result, by its tool's code with the run prefix of a two-run summary dropped; a code the table does not name gets the general sentence. */
export function failureSentence(code: string): string {
  const prefix = ASSISTANT_STEP_RUN_PREFIXES.find((each) => code.startsWith(each));
  const bare = prefix === undefined ? code : code.slice(prefix.length);
  if (bare === 'deadline') return `The source did not answer in time. ${NO_RESULT}`;
  if (bare === 'cancelled') return `The check was stopped before it returned. ${NO_RESULT}`;
  if (bare === 'budget') return `The check ran out of its read budget. ${NO_RESULT}`;
  if (bare.startsWith('limit-')) return `The check reached one of its limits. ${NO_RESULT}`;
  return `The check could not finish. ${NO_RESULT}`;
}

/** The name of a check: a plan step by its key, a pattern by the label the pack gives it, and the neutral label for a check the plan cannot name. */
export function checkNameOf(item: AgentCheckedListItem): string {
  if (item.checkId === AGENT_CHECK_PAST_LIMIT) return CHECKED_LIST_COPY.pastLimit;
  if (item.checkId.startsWith('run-patterns:')) return item.label ?? CHECKED_LIST_COPY.unnamedPattern;
  const name = stepNameOf(item.checkId);
  return name === GENERIC_STEP_NAME ? CHECKED_LIST_COPY.earlierPlanCheck : name;
}

export const checkChipOf = (item: AgentCheckedListItem): string => (item.reason === undefined ? CHECK_STATE_CHIPS[item.state] : `${CHECK_STATE_CHIPS[item.state]} · ${NOT_RUN_WORDS[item.reason].chip}`);

const UNIT_WORDS: { readonly [U in AgentCheckFigure['unit']]: readonly [string, string] } = {
  entities: ['entity read', 'entities read'],
  relationships: ['relationship read', 'relationships read'],
  unread: ['left unread', 'left unread'],
  findings: ['found', 'found'],
  leads: ['lead ranked', 'leads ranked'],
  calls: ['call made', 'calls made'],
  starts: ['starting point searched', 'starting points searched'],
  patterns: ['pattern past the plan’s limit', 'patterns past the plan’s limit'],
};

/** The entities a widening or a pattern read count the starting points it was given, so its figure says so; the selection read reads only those. */
const STARTS_INCLUDED = ', starting points included';

const unitOf = (figure: AgentCheckFigure, value: number, checkId: string): string =>
  `${UNIT_WORDS[figure.unit][value === 1 ? 0 : 1]}${figure.unit === 'entities' && checkId !== 'read-selection' ? STARTS_INCLUDED : ''}`;

/** A figure as the API gave it, with its label after it; a count of findings inside an analysis or a pattern adds "within the input", the ranked leads figure never does; a work figure with its total ("3 of 4 starting points searched"); no number when its quality is unknown. The web computes no figure. */
function figureText(figure: AgentCheckFigure, checkId: string): string {
  const { count } = figure;
  if (count.quality === 'unknown') return figure.unit === 'unread' ? 'how much was left unread is not known' : `the number of ${unitOf(figure, 2, checkId)} is not known`;
  if (figure.of !== undefined && count.quality === 'exact') return `${formatNumber(count.value)} of ${formatNumber(figure.of)} ${unitOf(figure, figure.of, checkId)}`;
  const text = agentCountText(count, unitOf(figure, count.value, checkId));
  return figure.withinInput === true && figure.unit !== 'leads' && count.quality === 'exact' ? `${text} within the input` : text;
}

const sentenceCase = (text: string): string => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;

/** How a list is shown: read from the audit, incomplete, or under a plan that changed since the run. */
export interface SentenceOf {
  readonly fromAudit: boolean;
  readonly incomplete: boolean;
  readonly planChanged: boolean;
}

/** The dates the flow summary read, as frame FR-3c writes it: a fixed sentence for a check that ran under a plan version that sets it, never on a list read from the audit or of a plan that changed since the run. */
export function flowWindowLineOf(item: AgentCheckedListItem, list: Pick<SentenceOf, 'fromAudit' | 'planChanged'>): string | undefined {
  if (item.flowWindow === undefined || list.fromAudit || list.planChanged) return undefined;
  return item.state === 'completed' || item.state === 'partial' ? CHECKED_LIST_COPY.flowWindowAllDates : undefined;
}

/**
 * The sentence of a check's card: its figures, what a partial check did not do, why a failed check has no result and why a check did not run. An audit list shows each check's state and name only (the run view says how the run ended), but an
 * incomplete one says why a check did not run, so "not recorded" claims no more than the record. Under a plan that changed, a check keeps its state and reason and shows no figure: the figures belong to a plan the server no longer runs.
 */
export function checkSentenceOf(item: AgentCheckedListItem, list: SentenceOf): string | undefined {
  const sentence = sentenceOf(item, list);
  return sentence === undefined ? undefined : sentenceCase(sentence);
}

function sentenceOf(item: AgentCheckedListItem, list: SentenceOf): string | undefined {
  if (list.fromAudit && !(list.incomplete && item.state === 'not-run')) return undefined;
  const figures = list.planChanged ? [] : item.figures.map((figure) => figureText(figure, item.checkId));
  switch (item.state) {
    case 'not-run':
      return item.reason === undefined ? undefined : [...figures, NOT_RUN_WORDS[item.reason].sentence].join(' · ');
    case 'failed':
      return item.failure === undefined ? undefined : failureSentence(item.failure);
    case 'partial': {
      const notDone = (item.notDone ?? []).map((code) => NOT_DONE_WORDS[code]).join(', ');
      if (figures.length === 0) return notDone === '' ? undefined : `${sentenceCase(notDone)}.`;
      return notDone === '' ? figures.join(' · ') : `${figures.join(' · ')} · ${notDone}.`;
    }
    case 'completed':
      return figures.length === 0 ? undefined : figures.join(' · ');
    default: {
      const unreachable: never = item.state;
      return unreachable;
    }
  }
}

/** The header of a list: how many checks, then a chip for every state, a zero one included. */
export const checksCountText = (count: number): string => `${formatNumber(count)} ${count === 1 ? 'check' : 'checks'}`;
export const stateCountText = (state: AgentCheckState, count: number): string => `${formatNumber(count)} ${CHECK_STATE_COUNT_WORDS[state]}`;

/** The limit that ended a partial run, with the record's figure where the run view holds it. */
function limitWords(limit: AgentCheckLimit, figures: LimitFigures | undefined): string {
  switch (limit) {
    case 'time':
      return figures === undefined ? 'the time limit' : `the time limit (${durationText(figures.timeMs)})`;
    case 'reads':
      return figures === undefined ? 'the read limit' : `the read limit (${formatNumber(figures.reads)} reads)`;
    case 'steps':
      return figures === undefined ? 'the step limit' : `the step limit (${formatNumber(figures.steps)} steps)`;
    case 'rows':
      return figures === undefined ? 'the row limit' : `the row limit (${formatNumber(figures.rows)} rows)`;
    case 'record-size':
      return 'the size limit of a run’s record';
    default: {
      const unreachable: never = limit;
      return unreachable;
    }
  }
}

export const partialBanner = (limit: AgentCheckLimit, figures: LimitFigures | undefined): string => `Partial: the run stopped at ${limitWords(limit, figures)}. What it checked is listed below.`;

/** Six characters of the plan's version: its derived identifier after the name of the plan, never a number. */
export const planIdOf = (planVersion: string): string => planVersion.slice(planVersion.indexOf(':') + 1, planVersion.indexOf(':') + 7);

export const planChangedBanner = (list: Pick<AgentCheckedListResponse, 'planVersion'>): string => `The plan has changed since this run. This list shows the run’s own plan, ${planIdOf(list.planVersion)}.`;

/** Every sentence of saving a checked list, as the product writes them. None says or implies that anyone or anything is suspect or cleared. */
export const SAVE_COPY = {
  save: 'Save checked list',
  saving: 'Saving…',
  untilSaved: 'Until you save, the list ends with this run.',
  whatIsSaved: 'Saves check versions, run ids, outcomes, coverage and references to evidence. No source values are saved.',
  savedAsPartial: 'It is saved as partial.',
  replaces: 'Saving replaces your earlier saved list of this investigation. You keep one saved list for each investigation.',
  kept: 'Kept with this investigation.',
  follows: 'It follows this investigation’s permissions and retention.',
  notSaved: 'Not saved. The list is still here and nothing was kept.',
  stale: 'This list can no longer be saved because something it depends on changed. Run again to get a new one.',
  recordEnded: 'This list can no longer be saved because the record of this run has ended. Run again to get a new one.',
  notSaveable: 'This list is built from the run’s record, so it cannot be saved. Run again to get a list you can save.',
  closedTip: 'This investigation is closed',
  closed: 'This investigation is closed, so nothing new can be saved and no run can start. Reopen it to change that.',
  entry: 'Saved checked list',
  savedListChip: 'Saved list',
  loadingSaved: 'Reading the saved list…',
  couldNotShow: 'The saved list could not be shown. Nothing from it is shown.',
  notAvailable: 'This saved list is not available.',
  noChecks: 'There are no checks to show.',
  /** One line on every saved list for every reader, whether or not anything was withheld: it says nothing of what was. */
  fixedLine: 'Some checks or results may be hidden because of your access.',
} as const;

export const savedPlanChangedBanner = (list: Pick<AgentCheckedListResponse, 'planVersion'>): string => `The plan has changed since this list was saved. It shows the saved plan, ${planIdOf(list.planVersion)}.`;

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'] as const;
const twoDigits = (value: number): string => String(value).padStart(2, '0');

/** A saved time in UTC, always labelled: the time alone on the same UTC day as `now`, with day and month on an earlier day of this year, and with the year too for an earlier year. */
function savedTimeText(savedAt: string, now: Date): string {
  const at = new Date(savedAt);
  const time = `${twoDigits(at.getUTCHours())}:${twoDigits(at.getUTCMinutes())} UTC`;
  const day = `${at.getUTCDate()} ${MONTHS[at.getUTCMonth()] ?? ''}`;
  if (at.getUTCFullYear() !== now.getUTCFullYear()) return `${day} ${at.getUTCFullYear()}, ${time}`;
  if (at.getUTCMonth() !== now.getUTCMonth() || at.getUTCDate() !== now.getUTCDate()) return `${day}, ${time}`;
  return time;
}

export const savedChipText = (savedAt: string, now: Date): string => `Saved ${savedTimeText(savedAt, now)}`;

/** The line beside the saved list's chip: when it was saved, and by whom where the route names the saver. */
export const savedByText = (savedAt: string, now: Date, saverName: string | undefined): string => (saverName === undefined ? savedTimeText(savedAt, now) : `${savedTimeText(savedAt, now)} · ${saverName}`);
