import {
  AGENT_CHECK_LIMITS,
  AGENT_CHECK_NOT_DONE_CODES,
  agentRunEntrySchema,
  AGENT_CHECK_FLOW_SUMMARY,
  AGENT_CHECK_PAST_LIMIT,
  AGENT_CHECK_REASON_CLASS,
  AGENT_CHECK_STATES,
  readViewKeys,
  ExtensionRefusal,
  agentCheckedListParamsSchema,
  agentCheckedListQuerySchema,
  agentCheckedListResponseSchema,
  type AgentCheckFigure,
  type AgentCheckLimit,
  type AgentCheckNotDoneCode,
  type AgentCheckNotRunReason,
  type AgentCheckState,
  type AgentCheckedListItem,
  type AgentCheckedListResponse,
  type AgentRunEntry,
  type AgentStepOutcomeCode,
  type ExtensionRequest,
  type ExtensionRoute,
  type SavedCheckedListDocument,
  type SavedCheckedListResponse,
  withheldByPolicy,
  type AuditSink,
  rethrowRulesFailure,
} from '@neburyx/contracts';
import { storeThreadDelivery } from '../assistant/thread-delivery.js';
import { hasResultOf, stepStateOf, type EndedState, type RunRow, type StepCount, type StepState, type SummaryEntry, RUN_PATTERNS } from './model.js';
import type { StartRequest } from './lifecycle.js';
import { foundCountsOf, isAuditComplete, type RunEvents, type RunEventsReader } from './audit-reader.js';
import { AGENT_PLAN_DESCRIPTOR, packPatternToolName, PLAN_CONSTANTS } from '../agent/plan.js';
import type { RunListBindings } from './record.js';
import { codeOf, listKeysNow, type ListKeys } from './list-access.js';
import type { AgentRunStore } from './run-store.js';
import { answerable, narrowedSinceStart, seesRunPatterns, shownLabel } from './status.js';
import { asShownToOthers, isLimitShownToOthers, isShownToOthers, type SavedListAudience } from './shown-to-others.js';
import { recordLostAccess, requireRunGrant } from './lost-access.js';

/** The position a pattern's tool name gives back. */
const PATTERN_TOOL = /^pack_pattern_(\d{1,3})$/;
const positionOfTool = (tool: string): number | undefined => {
  const matched = PATTERN_TOOL.exec(tool);
  return matched === null ? undefined : Number(matched[1]);
};
/** The plan step of each tool, as the step events name the tools: one to one, and a pattern's tool to the patterns' step. */
const KEY_OF_TOOL: Readonly<Record<string, string>> = { get_elements: 'read-selection', expand: 'widen', find_cycles: 'find-cycles', rank_and_group: 'rank-and-group', flow_summary: 'flow-summary', shared_identifiers: 'shared-identifiers' };
const keyOfTool = (tool: string): string | undefined => KEY_OF_TOOL[tool] ?? (positionOfTool(tool) === undefined ? undefined : RUN_PATTERNS);
/** The plan step that widens around the selection: with no call and no note, its neighbour types were none. */
const WIDEN = 'widen';
/** The plan steps that read the source: each has a `read` figure, and an analysis never has one. */
const READ_STEPS: ReadonlySet<string> = new Set(['read-selection', WIDEN]);

type Code = AgentStepOutcomeCode;
type Outcome = NonNullable<SummaryEntry['outcomes']>[number];

/**
 * What each code a plan notes on a step means for a check: the reason it did not run when no call of it returned a result (absent, the code decides nothing alone), and whether a check that did return a result is only partial for it.
 * The one table from the plan's codes to this list; a new code fails to compile until it has a row.
 */
export const CHECK_OF_CODE: Readonly<Record<Code, { readonly reason?: AgentCheckNotRunReason; readonly partial: boolean }>> = {
  'no-pattern-defined': { partial: false },
  'not-offered': { reason: 'not-offered', partial: false },
  'invalid-definition': { reason: 'invalid-definition', partial: false },
  'no-anchor-parameter': { reason: 'no-anchor-parameter', partial: false },
  'no-anchor-in-read': { reason: 'no-anchor-found', partial: false },
  'pattern-called': { partial: false },
  'over-plan-limit': { partial: false },
  'not-mapped': { reason: 'not-mapped', partial: false },
  'result-not-used': { partial: false },
  'widening-stopped-at-budget': { reason: 'over-limit', partial: true },
  'dropped-no-citable-element': { partial: false },
  'leads-not-shown': { partial: true },
  declined: { reason: 'declined', partial: true },
  'confirmation-expired': { reason: 'confirmation-expired', partial: true },
  'cost-unknown': { reason: 'not-offered', partial: false },
  'over-allowance': { reason: 'over-limit', partial: true },
  'wait-not-held': { reason: 'not-reached', partial: true },
  'nothing-to-widen-along': { reason: 'not-mapped', partial: false },
  'no-entity-to-widen-from': { reason: 'no-anchor-found', partial: false },
  'widened-to-none': { partial: false },
  'widening-cut': { partial: true },
};

/** The codes a pattern's call answer gives beside its `pattern-called` link (a tool not offered, a definition the gate's compile refused): the plan's code decides over the call's own outcome. */
const DECIDING_CODES: ReadonlySet<Code> = new Set(['not-offered', 'invalid-definition']);

/** The reason of a call refused before or by its tool: a ceiling is a limit, a call the dispatch did not offer is not offered, and denied or invalid arguments is a refused call. */
const REFUSAL_OF: Readonly<Record<string, AgentCheckNotRunReason>> = { 'not-offered': 'not-offered', 'over-ceiling': 'over-limit', denied: 'refused', 'invalid-arguments': 'refused', refused: 'refused' };

/** The reason a step's own not-run reason gives, for a step that was dropped with no note. */
const REASON_OF_STEP: Readonly<Record<NonNullable<SummaryEntry['reason']>, AgentCheckNotRunReason>> = { declined: 'declined', 'confirmation-expired': 'confirmation-expired', 'over-allowance': 'over-limit' };

/** The state of a stored call: the run's own mapping, with a call that a cancel or a deadline stopped read as stopped. */
const callStateOf = (entry: AgentRunEntry): StepState => stepStateOf(entry.outcome, entry.outcome === 'cancelled' || entry.outcome === 'deadline', entry.reached);

/** The distinct keys a check's calls hold, in the order they were read. */
const keysOf = (calls: readonly AgentRunEntry[]): string[] => [...new Set(calls.flatMap((entry) => entry.references))];

interface CheckState {
  readonly state: AgentCheckState;
  readonly reason?: AgentCheckNotRunReason;
}

/**
 * The state of one check from its calls in step order and the codes the plan noted on it. A check any call of which returned a result is completed only when every call completed and no code says part was not done, else partial. A check
 * with no result is not run for a code of the plan that decides, else failed if a call failed, else stopped if one was stopped, else not run with the reason of its first refused call, else with the reason of its first code. With
 * nothing at all, `fallback` decides.
 */
export function checkStateOf(calls: readonly AgentRunEntry[], codes: readonly Code[], fallback: AgentCheckNotRunReason): CheckState {
  const states = calls.map(callStateOf).filter((state) => state !== 'waiting' && state !== 'not run');
  if (states.some((state) => state === 'done' || state === 'partial')) {
    const whole = states.every((state) => state === 'done') && codes.every((code) => !CHECK_OF_CODE[code].partial);
    return { state: whole ? 'completed' : 'partial' };
  }
  const deciding = codes.find((code) => DECIDING_CODES.has(code));
  if (deciding !== undefined) return { state: 'not-run', reason: CHECK_OF_CODE[deciding].reason ?? fallback };
  if (states.includes('failed')) return { state: 'failed' };
  if (states.includes('stopped')) return { state: 'not-run', reason: 'stopped' };
  const refused = calls.find((entry) => callStateOf(entry) === 'refused');
  if (refused !== undefined) return { state: 'not-run', reason: REFUSAL_OF[refused.outcome] ?? 'refused' };
  const noted = codes.map((code) => CHECK_OF_CODE[code].reason).find((reason) => reason !== undefined);
  return { state: 'not-run', reason: noted ?? fallback };
}

/** What the record says of a call that was cut: the ceiling its own read stopped at. */
const NOT_DONE_OF_REACHED: Readonly<Record<NonNullable<AgentRunEntry['reached']>, AgentCheckNotDoneCode>> = { pages: 'page-limit', rows: 'page-limit', reads: 'read-budget', 'concurrent-reads': 'read-budget', 'run-references': 'read-budget' };

/** What a tool's completion code says was not done; a code that says nothing of the sort (a setting, a projection) is absent. */
function notDoneOfToolCode(code: string): AgentCheckNotDoneCode | undefined {
  if (code.endsWith('deadline')) return 'deadline';
  if (code.endsWith('cancelled') || code.includes('limit-') || code === 'groups-cut' || code === 'members-cut') return 'stopped';
  if (code === 'not-readable') return 'skipped-masked';
  if (code === 'budget') return 'read-budget';
  if (code === 'widening-cut') return 'part-not-read';
  if (code === 'incomplete' || code === 'edges-without-end' || code === 'no-relationship-read' || code.endsWith('member-data-unavailable')) return 'skipped-incomplete';
  return undefined;
}

/** What a code the plan noted says was not done. */
const NOT_DONE_OF_PLAN: Partial<Readonly<Record<Code, AgentCheckNotDoneCode>>> = {
  'leads-not-shown': 'leads-cut',
  'widening-stopped-at-budget': 'read-budget',
  'widening-cut': 'part-not-read',
  'over-allowance': 'over-limit',
  'wait-not-held': 'wait-not-held',
  declined: 'declined',
  'confirmation-expired': 'confirmation-expired',
};

const NOT_DONE_OF_CALL: Partial<Readonly<Record<StepState, AgentCheckNotDoneCode>>> = { failed: 'call-failed', refused: 'call-refused', stopped: 'call-stopped' };

/** Each thing a partial check did not do, once, in the list's order; `incomplete` when the record names none. */
function notDoneOf(calls: readonly AgentRunEntry[], codes: readonly Code[]): AgentCheckNotDoneCode[] {
  const found = new Set<AgentCheckNotDoneCode>();
  for (const entry of calls) {
    const state = callStateOf(entry);
    const ofCall = NOT_DONE_OF_CALL[state];
    if (ofCall !== undefined) found.add(ofCall);
    if (entry.reached !== undefined) found.add(NOT_DONE_OF_REACHED[entry.reached]);
    if (state === 'partial') for (const code of entry.codes ?? []) {
      const ofTool = notDoneOfToolCode(code);
      if (ofTool !== undefined) found.add(ofTool);
    }
  }
  for (const code of codes) {
    const ofPlan = NOT_DONE_OF_PLAN[code];
    if (ofPlan !== undefined) found.add(ofPlan);
  }
  const ordered = AGENT_CHECK_NOT_DONE_CODES.filter((code) => found.has(code));
  return ordered.length === 0 ? ['incomplete'] : ordered;
}

/** The tool's own code of a failed check: the first code its failed calls named, else `unknown`. Nothing of what the calls returned. */
const failureOf = (calls: readonly AgentRunEntry[]): string => calls.filter((entry) => callStateOf(entry) === 'failed').flatMap((entry) => entry.codes ?? [])[0] ?? 'unknown';

const countOf = (count: StepCount): AgentCheckFigure['count'] => (count.quality === 'unknown' ? { quality: 'unknown' } : { quality: count.quality, value: count.value });

/** The `read` figures of a read check: the distinct keys its calls hold, counted per element kind (an entity, or a relationship of any form); a kind with none has no figure. Starting points are among them. */
function readFigures(calls: readonly AgentRunEntry[], sourceId: string, display: Display): AgentCheckFigure[] {
  return readFiguresOf(keysOf(calls).filter((each) => display.bindings !== 'current' || display.readable.has(each)), sourceId);
}

/** The `read` figures of distinct keys: one per element kind that has any, entities before relationships. */
function readFiguresOf(keys: readonly string[], sourceId: string): AgentCheckFigure[] {
  let entities = 0;
  let relationships = 0;
  for (const key of keys) {
    const read = readViewKeys([key], sourceId);
    if (!read.ok) continue;
    if (read.refs.entities.length > 0) entities += 1;
    else relationships += 1;
  }
  const figures: AgentCheckFigure[] = [];
  if (entities > 0) figures.push({ kind: 'read', unit: 'entities', count: { quality: 'exact', value: entities } });
  if (relationships > 0) figures.push({ kind: 'read', unit: 'relationships', count: { quality: 'exact', value: relationships } });
  return figures;
}

/** What a partial read check left unread: never a number the record does not hold. */
const UNREAD: AgentCheckFigure = { kind: 'source', unit: 'unread', count: { quality: 'unknown' } };

interface Built {
  readonly state: CheckState;
  readonly figures: readonly AgentCheckFigure[];
  readonly notDone?: readonly AgentCheckNotDoneCode[];
  readonly failure?: string;
}

/**
 * What the viewer may see of the figures now. `stored`: every figure as the record holds it (the builder alone, with no display). `stale`: a policy, mask, mapping or source changed since the run, so only the figures the plan fixed are shown.
 * `current`: the keys the gate returned for the viewer now; a `read` figure counts only those, and a check any of whose keys was withheld shows no `source`, `finding` or `work` figure (each would need a new read), as no check does where a type is
 * hidden from the viewer. Nothing says a figure was withheld.
 */
type Display = { readonly bindings: 'stored' } | { readonly bindings: 'stale' } | ({ readonly bindings: 'current' } & ListKeys);

const STORED: Display = { bindings: 'stored' };

/** The figures of a check as the display allows; states, reasons and codes are never touched. */
function shownFigures(calls: readonly AgentRunEntry[], figures: readonly AgentCheckFigure[], display: Display): AgentCheckFigure[] {
  if (display.bindings === 'stored') return [...figures];
  if (display.bindings === 'stale') return figures.filter((figure) => figure.kind === 'fixed');
  const whole = !display.restricted && keysOf(calls).every((each) => display.readable.has(each));
  return whole ? [...figures] : figures.filter((figure) => figure.kind === 'fixed' || figure.kind === 'read');
}

/** A check's state with what it did not do and the tool's code of a failure; the figures are given only for a check that returned a result, a failed check has none. */
function built(calls: readonly AgentRunEntry[], codes: readonly Code[], fallback: AgentCheckNotRunReason, display: Display, figuresOf: (state: AgentCheckState) => readonly AgentCheckFigure[]): Built {
  const state = checkStateOf(calls, codes, fallback);
  if (state.state === 'failed') return { state, figures: [], failure: failureOf(calls) };
  if (state.state === 'not-run') return { state, figures: [] };
  return { state, figures: shownFigures(calls, figuresOf(state.state), display), ...(state.state === 'partial' ? { notDone: notDoneOf(calls, codes) } : {}) };
}

/** The dates the flow summary read under a plan version: the plan's own bound for the version the server runs, and none for any other version. */
const flowWindowOf = (planVersion: string): AgentCheckedListItem['flowWindow'] => (planVersion === AGENT_PLAN_DESCRIPTOR.version ? PLAN_CONSTANTS.flowWindow : undefined);

const itemOf = (checkId: string, version: AgentCheckedListItem['version'], check: Built, label?: string): AgentCheckedListItem => ({
  checkId,
  version,
  ...(label === undefined ? {} : { label }),
  state: check.state.state,
  ...(check.state.reason === undefined ? {} : { reason: check.state.reason, reasonClass: AGENT_CHECK_REASON_CLASS[check.state.reason] }),
  ...(check.notDone === undefined ? {} : { notDone: [...check.notDone] }),
  ...(check.failure === undefined ? {} : { failure: check.failure }),
  figures: [...check.figures],
});

/**
 * The checked list of a run from its stored summary and entries alone: one item per check in the plan's order, a plan step being one check and each pattern of the pack one check by its position, the patterns past the plan's limit one
 * more. It reads nothing, stores nothing and calls no model. `labels` is the pack's pattern list, given only while its version is the one the run was bound to.
 */
export interface ListOptions {
  readonly display?: Display;
  readonly planChanged?: boolean;
  readonly patternsChanged?: boolean;
  /** The list is read from the run's audit events, not its record; `incomplete` when the audit does not hold the whole run. */
  readonly audit?: { readonly incomplete: boolean };
  /** Given each check's ID with the distinct keys of its calls, in the list's order: the references a saved list keeps with the check. */
  readonly collect?: (checkId: string, keys: readonly string[]) => void;
}

/** A run that ended before its plan did: a check it has no call and no note of was not reached, rather than not recorded. */
const ENDED_EARLY: ReadonlySet<RunRow['state']> = new Set(['cancelled', 'failed', 'limit-reached']);
const LIMITS: ReadonlySet<string> = new Set(AGENT_CHECK_LIMITS);

export function checkedListOf(row: Pick<RunRow, 'id' | 'state' | 'cause' | 'sourceId' | 'planVersion' | 'patternListVersion' | 'patternsConsidered' | 'summary' | 'entries' | 'leads'>, labels: readonly string[] | undefined, options: ListOptions = {}): AgentCheckedListResponse {
  const display = options.audit === undefined ? (options.display ?? STORED) : { bindings: 'stale' as const };
  const early = ENDED_EARLY.has(row.state);
  const byStep = new Map<string, AgentRunEntry[]>();
  for (const entry of row.entries) if (entry.stepKey !== undefined) byStep.set(entry.stepKey, [...(byStep.get(entry.stepKey) ?? []), entry]);
  const byId = new Map(row.entries.map((entry) => [entry.stepId, entry]));
  const plan = { plan: row.planVersion };
  const patternVersion = row.patternListVersion === '' ? plan : { ...plan, patternList: row.patternListVersion };
  const leadStep = row.summary.find((step) => step.producesLeads);
  const leadCodes = (leadStep?.outcomes ?? []).map((outcome) => outcome.code);
  // the leads shown are a count of the record only once the lead step returned a result; past the plan's leads shown, any count of them is a lower bound
  const leadState = leadStep === undefined ? undefined : checkStateOf(byStep.get(leadStep.key) ?? [], leadCodes, 'not-recorded').state;
  const leadsHeld = leadState === 'completed' || leadState === 'partial';
  const leadQuality = leadCodes.includes('leads-not-shown') ? ('lowerBound' as const) : ('exact' as const);
  const leads: Leads = { held: leadsHeld, quality: leadQuality, all: row.leads };
  const items: AgentCheckedListItem[] = [];
  for (const step of row.summary) {
    const outcomes = step.outcomes ?? [];
    if (step.key === RUN_PATTERNS) {
      items.push(...patternItems(outcomes, byStep.get(RUN_PATTERNS) ?? [], byId, patternVersion, labels, row.sourceId, leads, display, { considered: row.patternsConsidered ?? 0, early }, options.collect));
      continue;
    }
    const codes = outcomes.map((outcome) => outcome.code);
    const calls = byStep.get(step.key) ?? [];
    const fallback = step.reason !== undefined ? REASON_OF_STEP[step.reason] : early && step.state === 'not run' ? 'not-reached' : step.key === WIDEN ? 'not-mapped' : 'not-recorded';
    const item = itemOf(step.key, plan, built(calls, codes, fallback, display, (state) => stepFigures(step, calls, state, row.sourceId, leads, display)));
    const window = step.key === AGENT_CHECK_FLOW_SUMMARY && options.audit === undefined ? flowWindowOf(row.planVersion) : undefined;
    items.push(window === undefined || item.state === 'not-run' || item.state === 'failed' ? item : { ...item, flowWindow: window });
    options.collect?.(step.key, keysOf(calls));
  }
  const counts = countsOf(items);
  const limit = options.audit === undefined && row.state === 'limit-reached' && row.cause !== undefined && LIMITS.has(row.cause) ? (row.cause as AgentCheckLimit) : undefined;
  return {
    runId: row.id,
    runState: row.state as EndedState,
    planVersion: row.planVersion,
    ...(options.planChanged === true ? { planChanged: true as const } : {}),
    ...(options.patternsChanged === true ? { patternsChanged: true as const } : {}),
    ...(limit === undefined ? {} : { resultKind: 'partial' as const, limit }),
    ...(options.audit === undefined ? {} : { source: 'audit' as const, ...(options.audit.incomplete ? { incomplete: true as const } : {}) }),
    counts,
    items,
  };
}

/** What a reader may see of a saved list's figures: `stale` when the policy, the mapping or the source changed since the save, else `current` with the keys the gate returned to the reader now and whether a type is hidden from them. */
export type SavedListDisplay = Exclude<Display, { readonly bindings: 'stored' }> & {
  /** Given for a reader something is hidden from: what of the plan is theirs to be told of now. */
  readonly narrowed?:
    | {
        /** The checks a run of theirs would not make, for want of a role their view maps. */
        readonly unmapped: ReadonlySet<string>;
        /** Whether the saved run's selection held entities and none of them is of a type they may see, so that a widening of theirs would have nothing to start from. */
        readonly unanchored: boolean;
        /**
         * Given where their pattern list is not the run's while the mapping is: what a run of theirs would list of it, the label of each pattern considered (absent for one not shown), how many are past the limit and the
         * list's version.
         */
        readonly patterns?: { readonly version: string; readonly labels: readonly (string | undefined)[]; readonly past: number } | undefined;
      }
    | undefined;
};

const countsOf = (items: readonly AgentCheckedListItem[]): AgentCheckedListResponse['counts'] =>
  Object.fromEntries(AGENT_CHECK_STATES.flatMap((state) => {
    const count = items.filter((item) => item.state === state).length;
    return count === 0 ? [] : [[state, count]];
  }));

/** The list without the checks that number the pack's patterns, with the counts of what is left: for a reader who may not be shown them. Nothing says any was left out. */
export function withoutPatternChecks<List extends Pick<AgentCheckedListResponse, 'items' | 'counts' | 'patternsChanged'>>(list: List): Omit<List, 'patternsChanged'> {
  const { patternsChanged: _, ...rest } = list;
  const items = list.items.filter((item) => item.checkId !== AGENT_CHECK_PAST_LIMIT && !item.checkId.startsWith(`${RUN_PATTERNS}:`));
  return { ...rest, counts: countsOf(items), items };
}

/** A saved check as the display allows, and whether a figure was withheld from it because of what the reader may read. */
function shownSavedCheck(document: SavedCheckedListDocument, { check, refs }: SavedCheckedListDocument['items'][number], display: SavedListDisplay): { readonly check: AgentCheckedListItem; readonly withheld: boolean } {
  const fixed = check.figures.filter((figure) => figure.kind === 'fixed');
  // a stale binding withholds the same figures from every reader: nothing of it depends on what the reader may read
  if (display.bindings === 'stale') return { check: { ...check, figures: fixed }, withheld: false };
  const keys = refs.flatMap((at) => document.references[at] ?? []);
  if (!display.restricted && keys.every((key) => display.readable.has(key))) return { check, withheld: false };
  const read = check.figures.some((figure) => figure.kind === 'read') ? readFiguresOf(keys.filter((key) => display.readable.has(key)), document.sourceId) : [];
  const figures = [...read, ...fixed];
  const kept = new Set(figures.map((figure) => `${figure.kind}:${figure.unit}`));
  return { check: { ...check, figures }, withheld: check.figures.some((figure) => !kept.has(`${figure.kind}:${figure.unit}`)) };
}

type SavedChecks = SavedCheckedListDocument['items'];

/** The one check of the patterns past the plan's limit, with their number where it is known. */
const pastLimit = (version: AgentCheckedListItem['version'], count: StepCount | undefined): AgentCheckedListItem =>
  ({ checkId: AGENT_CHECK_PAST_LIMIT, version, state: 'not-run', reason: 'over-limit', reasonClass: 'plan', figures: count === undefined ? [] : [{ kind: 'fixed', unit: 'patterns', count: countOf(count) }] });

/**
 * The saved checks with the pattern checks a run of the reader's would list in place of the saver's: one for each pattern of theirs, in their order and numbered from nought, under their list's version, then the number of their own past the
 * limit. A pattern the saved run did not come to is listed as not run, with no reason, and so is one whose saved check cannot be told by its name: a pattern with no name shown, or a name more saved checks carry than the reader has patterns of.
 */
function withOwnPatterns(checks: SavedChecks, { version: patternList, labels, past }: NonNullable<NonNullable<SavedListDisplay['narrowed']>['patterns']>): SavedChecks {
  const isPattern = ({ check }: SavedChecks[number]): boolean => check.checkId.startsWith(`${RUN_PATTERNS}:`);
  // the saver's number past the limit goes with their checks: its ID starts the same way, and it has no name to be kept by
  const others = checks.filter((item) => !isPattern(item));
  const plan = others[0]?.check.version.plan;
  if (plan === undefined) return others;
  const version = { plan, patternList };
  const left = checks.filter(isPattern);
  // of two patterns under one name, one hidden, which saved check is the reader's cannot be told
  const told = new Set(labels.filter((label) => label !== undefined && left.filter((item) => item.check.label === label).length <= labels.filter((each) => each === label).length));
  const patterns = labels.map((label, position) => {
    const checkId = `${RUN_PATTERNS}:${position}`;
    const at = told.has(label) ? left.findIndex((item) => item.check.label === label) : -1;
    const [found] = at < 0 ? [] : left.splice(at, 1);
    return found === undefined ? { check: itemOf(checkId, version, { state: { state: 'not-run' }, figures: [] }, label), refs: [] } : { ...found, check: { ...found.check, checkId, version } };
  });
  const beyond = past > 0 ? [{ check: pastLimit(version, { quality: 'exact', value: past }), refs: [] }] : [];
  const first = checks.findIndex(isPattern);
  const after = first >= 0 ? first : others.findIndex(({ check }) => check.checkId === WIDEN) + 1;
  return [...others.slice(0, after), ...patterns, ...beyond, ...others.slice(after)];
}

/** The saved checks of a reader something is hidden from: a check their view maps no role for says only that, so does a widening their run would have nothing to start from, and the pattern checks are theirs where their list is not the run's. */
function ofNarrowed(saved: SavedChecks, { unmapped, unanchored, patterns }: NonNullable<SavedListDisplay['narrowed']>): SavedChecks {
  const checks = saved.map(({ check, refs }) => {
    const reason = unmapped.has(check.checkId) ? 'not-mapped' : unanchored && check.checkId === WIDEN ? 'no-anchor-found' : undefined;
    return reason === undefined ? { check, refs } : { check: itemOf(check.checkId, check.version, { state: { state: 'not-run', reason }, figures: [] }), refs: [] };
  });
  return patterns === undefined ? checks : withOwnPatterns(checks, patterns);
}

/** How a check says that a limit, a budget, a deadline or a stop left it unfinished: the reasons, `refused` among them since a call past a ceiling of the run is refused, and, by their spelling, the codes of a failed one. */
const LIMIT_REASONS: ReadonlySet<AgentCheckNotRunReason> = new Set(['over-limit', 'stopped', 'not-reached', 'refused']);
const isLimitFailure = (code: string): boolean => code.endsWith('deadline') || code.endsWith('cancelled') || code.includes('limit-') || code === 'budget';
/** What a partial check may still say it did not do: that a call of its own failed, or the person's own choice. Every other code can come of the run's shared budget, or says something of the data read, part of which may be hidden from them. */
const NOT_DONE_OF_ITS_OWN: ReadonlySet<AgentCheckNotDoneCode> = new Set(['call-failed', 'declined', 'confirmation-expired', 'incomplete']);

/**
 * A check without the limit that stopped it, for a reader something is hidden from: a run's budget is shared, so which check a limit reached may rest on what is hidden from them. The check keeps its state and says no
 * cause, whatever used the budget up.
 */
function withoutLimitCause(check: AgentCheckedListItem): AgentCheckedListItem {
  if (check.state === 'not-run' && check.reason !== undefined && LIMIT_REASONS.has(check.reason)) {
    const { reason: _reason, reasonClass: _reasonClass, ...shown } = check;
    return shown;
  }
  if (check.state === 'partial' && !(check.notDone ?? []).every((code) => NOT_DONE_OF_ITS_OWN.has(code))) return { ...check, notDone: ['incomplete'] };
  if (check.state === 'failed' && check.failure !== undefined && isLimitFailure(check.failure)) return { ...check, failure: 'unknown' };
  return check;
}

/**
 * The checked list of a saved document as the reader may see it now, from the document alone: its checks with their stored IDs, versions, labels, states and reasons, never the current plan's. A check all of whose references are readable keeps
 * every figure; one with any withheld, and every one where a type is hidden from the reader, keeps its fixed figures and its `read` figures counted again from the readable references, and no other; a stale display keeps only the fixed figures.
 * Nothing says a figure was withheld.
 * For `other`, a reader who is not the saver, a check is listed only when no figure of it is withheld for the reader's access and its state and codes tell nothing of the saver's (`shown-to-others.ts`), a check that did not run without its
 * reason, and a partial result's limit only when it is time or steps. The counts are the listed checks' own.
 * For a reader something is hidden from (the display's `narrowed`), how the run ended may rest on what is hidden from them, so no run state, partial result or limit is shown; the checks are those a run of theirs would list, and no
 * check names the limit that stopped it.
 */
export function savedListOf(document: SavedCheckedListDocument, display: SavedListDisplay, planChanged: boolean, audience: SavedListAudience): SavedCheckedListResponse['list'] {
  const { narrowed } = display;
  const saved = narrowed === undefined ? document.items : ofNarrowed(document.items, narrowed);
  const shown = saved.map((item) => shownSavedCheck(document, item, display));
  const listed = audience === 'saver' ? shown.map(({ check }) => check) : shown.filter(({ check, withheld }) => !withheld && isShownToOthers(check)).map(({ check }) => asShownToOthers(check));
  const items = narrowed === undefined ? listed : listed.map(withoutLimitCause);
  const limit = document.limit === undefined || (audience === 'other' && !isLimitShownToOthers(document.limit)) ? undefined : document.limit;
  const ending = narrowed === undefined ? { runState: document.runState, ...(document.resultKind === undefined ? {} : { resultKind: document.resultKind }), ...(limit === undefined ? {} : { limit }) } : {};
  return {
    runId: document.runId,
    ...ending,
    planVersion: document.bindings.planVersion,
    ...(planChanged ? { planChanged: true as const } : {}),
    counts: countsOf(items),
    items,
  };
}

/**
 * The checked list of a run whose record was not kept, from its audit events and its shell alone: each step event is a call of the check its tool names, with no reference, no coverage and no count; the plan's phases, their notes and the
 * number of patterns considered come from the shell, never their counts. Only the plan's fixed figures appear. The list is `incomplete` when the run has no closing event, when the audit does not hold the whole run by the rule the run's own
 * verification uses, when a step event of a known tool cannot be read as a call, or when the run ended because a step's event could not be written; nothing missing is guessed.
 */
function auditListOf(row: Parameters<typeof checkedListOf>[0], events: RunEvents, planVersion: string, labels: readonly string[] | undefined, options: Pick<ListOptions, 'planChanged' | 'patternsChanged'> = {}): AgentCheckedListResponse {
  let unread = 0;
  const entries = events.steps.flatMap((event): AgentRunEntry[] => {
    const stepKey = keyOfTool(event.tool);
    if (stepKey === undefined) return [];
    const parsed = agentRunEntrySchema.safeParse({ stepId: event.stepId, stepKey, tool: event.tool, ...(event.kind === undefined ? {} : { kind: event.kind }), outcome: event.outcome, coverage: [], cost: { reads: 0, pages: 0, rows: 0, timeMs: 0 }, references: [], ...(event.codes === undefined ? {} : { codes: [...event.codes] }) });
    if (!parsed.success) unread += 1;
    return parsed.success ? [parsed.data] : [];
  });
  const incomplete = events.closed === undefined || !isAuditComplete(events.closed, foundCountsOf(events)) || unread > 0 || row.cause === 'audit';
  return checkedListOf({ ...row, planVersion, entries, leads: [] }, labels, { ...options, audit: { incomplete } });
}

interface Leads {
  /** Whether the lead step returned a result, so that the record's leads are the leads shown. */
  readonly held: boolean;
  readonly quality: 'exact' | 'lowerBound';
  readonly all: RunRow['leads'];
}

/**
 * The figures of a plan step that returned a result: a read step's elements read and calls made, the lead step's leads shown and, for a partial read step, what it left unread. An analysis has no `read` figure, and what it found is not
 * kept by the record, so it has none of that either: no number stands for one the record does not hold.
 */
function stepFigures(step: SummaryEntry, calls: readonly AgentRunEntry[], state: AgentCheckState, sourceId: string, leads: Leads, display: Display): AgentCheckFigure[] {
  const figures: AgentCheckFigure[] = [];
  if (READ_STEPS.has(step.key)) figures.push(...readFigures(calls, sourceId, display));
  if (step.key === WIDEN && calls.length > 0) figures.push({ kind: 'work', unit: 'calls', count: { quality: 'exact', value: calls.length } });
  if (step.producesLeads && leads.held) figures.push({ kind: 'finding', unit: 'leads', count: { quality: leads.quality, value: leads.all.length }, withinInput: true });
  if (READ_STEPS.has(step.key) && state === 'partial') figures.push(UNREAD);
  return figures;
}

/**
 * Each pattern the plan considered, by its position, with the calls its `pattern-called` links name and the codes noted with its position; then the patterns past the plan's limit, as one check of the plan with their number. A pattern
 * that returned a result has its elements read, the starting points it searched, one call each (of those it had, when the plan noted those it could not afford), and its findings among the leads shown.
 */
function patternItems(outcomes: readonly Outcome[], stepCalls: readonly AgentRunEntry[], byId: ReadonlyMap<string, AgentRunEntry>, version: AgentCheckedListItem['version'], labels: readonly string[] | undefined, sourceId: string, leads: Leads, display: Display, plan: { readonly considered: number; readonly early: boolean }, collect?: ListOptions['collect']): AgentCheckedListItem[] {
  const byTool = (position: number): AgentRunEntry[] => stepCalls.filter((entry) => entry.tool === packPatternToolName(position));
  const called = stepCalls.flatMap((entry) => {
    const position = positionOfTool(entry.tool);
    return position === undefined ? [] : [position];
  });
  const considered = Array.from({ length: plan.considered }, (_, at) => at);
  const positions = [...new Set([...outcomes.flatMap((outcome) => (outcome.position === undefined ? [] : [outcome.position])), ...called, ...considered])].sort((a, b) => a - b);
  const items = positions.map((position) => {
    const own = outcomes.filter((outcome) => outcome.position === position);
    const linked = own.flatMap((outcome) => (outcome.code === 'pattern-called' && outcome.stepId !== undefined ? [byId.get(outcome.stepId)] : [])).filter((entry): entry is AgentRunEntry => entry !== undefined);
    const calls = [...new Map([...linked, ...byTool(position)].map((entry) => [entry.stepId, entry])).values()];
    const figuresOf = (state: AgentCheckState): AgentCheckFigure[] => {
      const notTried = own.find((outcome) => outcome.code === 'over-allowance' && outcome.count !== undefined && outcome.count.quality === 'exact')?.count;
      const of = notTried === undefined || notTried.quality === 'unknown' ? undefined : calls.length + notTried.value;
      const fromIt = leads.all.filter((lead) => lead.finding?.position === position).length;
      return [
        ...readFigures(calls, sourceId, display),
        { kind: 'work', unit: 'starts', count: { quality: 'exact', value: calls.length }, ...(of === undefined ? {} : { of }) },
        ...(leads.held ? [{ kind: 'finding', unit: 'findings', count: { quality: leads.quality, value: fromIt }, withinInput: true } as const] : []),
        ...(state === 'partial' ? [UNREAD] : []),
      ];
    };
    collect?.(`${RUN_PATTERNS}:${position}`, keysOf(calls));
    return itemOf(`${RUN_PATTERNS}:${position}`, version, built(calls, own.map((outcome) => outcome.code), plan.early ? 'not-reached' : 'not-recorded', display, figuresOf), shownLabel(labels?.[position]));
  });
  const past = outcomes.find((outcome) => outcome.code === 'over-plan-limit');
  if (past !== undefined) {
    items.push(pastLimit(version, past.count));
    collect?.(AGENT_CHECK_PAST_LIMIT, []);
  }
  return items;
}

const UNREADABLE = (): ExtensionRefusal => new ExtensionRefusal({ code: 'SOURCE_UNAVAILABLE', reason: 'unreachable' });

/**
 * The record's keys the viewer may read now: each distinct key of the run's entries read again through the gate, for the run's investigation, source and mask; the gate writes its own read rows and the run is not charged. An answer of the gate
 * that carries a code is the answer; any other failure is the one stable answer. Nothing is cached: each display reads again.
 */
async function reauthorized(request: ExtensionRequest, row: RunRow): Promise<Display> {
  try {
    const checked = await listKeysNow(request, row, keysOf(row.entries));
    return checked === 'source-changed' ? { bindings: 'stale' } : { bindings: 'current', ...checked };
  } catch (caught) {
    rethrowRulesFailure(caught);
    throw codeOf(caught) === undefined ? UNREADABLE() : caught;
  }
}

const AUDIT_UNREADABLE = (): ExtensionRefusal => new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });

/** A run's events: its steps up to their ceiling and the refused ones it counted (those are not under the ceiling), its start and closing events, and one more, so that an excess reads as incomplete rather than cut off. */
async function readEvents(reader: RunEventsReader | undefined, row: RunRow): Promise<RunEvents> {
  if (reader === undefined) throw AUDIT_UNREADABLE();
  try {
    return await reader(row.id, Math.max(row.limits.steps, row.usage.steps) + row.usage.refusedSteps + 3);
  } catch {
    throw AUDIT_UNREADABLE();
  }
}

const CHECKED_LIST_READ_ACTION = 'checked-list.read';

export interface AgentRunCheckedListOptions {
  /** The run's row as stored, and the store's clock. */
  readonly store: Pick<AgentRunStore, 'get' | 'now'>;
  /** How the run's bindings stand now (`record.ts`): what changed, never a refusal for a change. */
  readonly bindingsOf: (request: StartRequest, row: RunRow) => Promise<RunListBindings>;
  /** The run's own audit events, for a run whose record was not kept; read only once the run is found to be the viewer's. */
  readonly runEvents?: RunEventsReader;
  /** Removes the rows past their expiry; a read of a list is one of the places it runs. */
  readonly expire?: () => Promise<number>;
  /** Ends a person's runs whose lease lapsed, so a run whose copy stopped is not read as still going. */
  readonly reap?: (userId: string) => Promise<number>;
  readonly durable: () => AuditSink | undefined;
}

/**
 * `GET /v1/agent/investigations/{id}/runs/{runId}/checked-list`: the checked list of a run for the person who started it, while they hold the grant of its source. A run that is not theirs, on another investigation, unknown or past its expiry is
 * the one identical NOT_FOUND; a run still in progress or waiting is a CONFLICT with no list. Its figures are those the viewer may see now: the bindings are compared and the references read again through the gate on every display.
 */
export function createAgentRunCheckedListRoute(options: AgentRunCheckedListOptions): ExtensionRoute {
  return {
    method: 'GET',
    url: '/v1/agent/investigations/:id/runs/:runId/checked-list',
    refusalAction: 'checked-list.read',
    permission: 'principal',
    capability: 'ai',
    oneDecision: true,
    params: agentCheckedListParamsSchema,
    query: agentCheckedListQuerySchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: agentCheckedListResponseSchema,
    answerTags: 'investigation',
    async handler(request: ExtensionRequest): Promise<AgentCheckedListResponse> {
      const { id, runId } = request.params as { id: string; runId: string };
      if (request.investigation === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      await requireRunGrant(request, request.investigation, CHECKED_LIST_READ_ACTION, runId);
      await options.expire?.().catch(() => 0);
      let row = await options.store.get(runId);
      const nowMs = await options.store.now();
      const theirs = (held: RunRow | undefined): held is RunRow => held !== undefined && held.userId === request.principalId && held.investigationId === id;
      if (theirs(row) && row.released && (row.state === 'running' || row.state === 'waiting') && row.leaseUntilMs <= nowMs && options.reap !== undefined) {
        await options.reap(row.userId).catch(() => 0);
        row = await options.store.get(runId);
      }
      if (!theirs(row) || !answerable(row, nowMs)) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const lost = { action: CHECKED_LIST_READ_ACTION, investigationId: id, resourceType: 'agent-run', resourceRef: runId };
      if ((await withheldByPolicy(request, row.mask)) || (await narrowedSinceStart(request, row))) {
        await recordLostAccess(request, row.sourceId, lost, { madeMasked: row.mask });
        throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      }
      if (row.state === 'running' || row.state === 'waiting') throw new ExtensionRefusal({ code: 'CONFLICT', reason: 'run-not-ended' });
      const bindings = await options.bindingsOf(request, row);
      if (!bindings.ok) await recordLostAccess(request, row.sourceId, lost);
      if (!bindings.ok) throw bindings.code === 'NOT_FOUND' ? new ExtensionRefusal({ code: 'NOT_FOUND' }) : UNREADABLE();
      const list = request.packPatterns?.(row.sourceId);
      const labels = list !== undefined && list.version === row.patternListVersion ? list.patterns.map((pattern) => pattern.label) : undefined;
      const sourceId = row.sourceId;
      const released = async (built: AgentCheckedListResponse): Promise<AgentCheckedListResponse> => {
        const shown = seesRunPatterns(request, sourceId, row) ? built : withoutPatternChecks(built);
        await storeThreadDelivery(options.durable, request, CHECKED_LIST_READ_ACTION, { id, sourceId }, { resourceType: 'agent-run', resourceRef: runId, detail: { delivered: { items: shown.items.length } } });
        return shown;
      };
      if (row.recordCleared || !hasResultOf(row)) {
        const events = await readEvents(options.runEvents, row);
        // a cleared record keeps no plan version: the run's own is the one its start event names, and with neither the list has no plan to be labelled with
        const own = events.started?.planVersion ?? (row.planVersion === '' ? undefined : row.planVersion);
        if (own === undefined) throw AUDIT_UNREADABLE();
        return released(auditListOf(row, events, own, labels, { planChanged: own !== bindings.planVersion, patternsChanged: bindings.patternsChanged }));
      }
      const display: Display = bindings.bindings === 'stale' ? { bindings: 'stale' } : await reauthorized(request, row);
      return released(checkedListOf(row, labels, { display, planChanged: bindings.planChanged, patternsChanged: bindings.patternsChanged }));
    },
  };
}
