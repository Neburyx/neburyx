import {
  AGENT_CHECK_PAST_LIMIT,
  AGENT_CHECK_REASON_CLASS,
  ExtensionRefusal,
  agentCheckedListParamsSchema,
  agentCheckedListQuerySchema,
  agentCheckedListResponseSchema,
  type AgentCheckNotRunReason,
  type AgentCheckState,
  type AgentCheckedListItem,
  type AgentCheckedListResponse,
  type AgentRunEntry,
  type AgentStepOutcomeCode,
  type ExtensionRequest,
  type ExtensionRoute,
} from '@neburyx/contracts';
import { stepStateOf, type EndedState, type RunRow, type StepState, type SummaryEntry } from './model.js';
import type { AgentRunStore } from './run-store.js';
import { answerable, shownLabel } from './status.js';

/** The plan step whose calls are the pack's patterns: it is not a check itself, each pattern is one. */
const RUN_PATTERNS = 'run-patterns';
/** The plan step that widens around the selection: with no call and no note, its neighbour types were none. */
const WIDEN = 'widen';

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
  'wait-not-held': { reason: 'stopped', partial: true },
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
const callStateOf = (entry: AgentRunEntry): StepState => stepStateOf(entry.outcome, entry.outcome === 'cancelled' || entry.outcome === 'deadline');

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

const itemOf = (checkId: string, version: AgentCheckedListItem['version'], state: CheckState, label?: string): AgentCheckedListItem => ({
  checkId,
  version,
  ...(label === undefined ? {} : { label }),
  state: state.state,
  ...(state.reason === undefined ? {} : { reason: state.reason, reasonClass: AGENT_CHECK_REASON_CLASS[state.reason] }),
});

/**
 * The checked list of a run from its stored summary and entries alone: one item per check in the plan's order, a plan step being one check and each pattern of the pack one check by its position, the patterns past the plan's limit one
 * more. It reads nothing, stores nothing and calls no model. `labels` is the pack's pattern list, given only while its version is the one the run was bound to.
 */
export function checkedListOf(row: Pick<RunRow, 'id' | 'state' | 'planVersion' | 'patternListVersion' | 'summary' | 'entries'>, labels: readonly string[] | undefined): AgentCheckedListResponse {
  const byStep = new Map<string, AgentRunEntry[]>();
  for (const entry of row.entries) if (entry.stepKey !== undefined) byStep.set(entry.stepKey, [...(byStep.get(entry.stepKey) ?? []), entry]);
  const byId = new Map(row.entries.map((entry) => [entry.stepId, entry]));
  const plan = { plan: row.planVersion };
  const patternVersion = row.patternListVersion === '' ? plan : { ...plan, patternList: row.patternListVersion };
  const items: AgentCheckedListItem[] = [];
  for (const step of row.summary) {
    const outcomes = step.outcomes ?? [];
    if (step.key === RUN_PATTERNS) {
      items.push(...patternItems(outcomes, byId, patternVersion, labels));
      continue;
    }
    const codes = outcomes.map((outcome) => outcome.code);
    const calls = byStep.get(step.key) ?? [];
    const fallback = step.reason !== undefined ? REASON_OF_STEP[step.reason] : step.key === WIDEN ? 'not-mapped' : 'not-recorded';
    items.push(itemOf(step.key, plan, checkStateOf(calls, codes, fallback)));
  }
  return { runId: row.id, runState: row.state as EndedState, planVersion: row.planVersion, items };
}

/** Each pattern the plan considered, by its position, with the calls its `pattern-called` links name and the codes noted with its position; then the patterns past the plan's limit, as one check of the plan. */
function patternItems(outcomes: readonly Outcome[], byId: ReadonlyMap<string, AgentRunEntry>, version: AgentCheckedListItem['version'], labels: readonly string[] | undefined): AgentCheckedListItem[] {
  const positions = [...new Set(outcomes.flatMap((outcome) => (outcome.position === undefined ? [] : [outcome.position])))].sort((a, b) => a - b);
  const items = positions.map((position) => {
    const own = outcomes.filter((outcome) => outcome.position === position);
    const calls = own.flatMap((outcome) => (outcome.code === 'pattern-called' && outcome.stepId !== undefined ? [byId.get(outcome.stepId)] : [])).filter((entry): entry is AgentRunEntry => entry !== undefined);
    return itemOf(`${RUN_PATTERNS}:${position}`, version, checkStateOf(calls, own.map((outcome) => outcome.code), 'not-recorded'), shownLabel(labels?.[position]));
  });
  if (outcomes.some((outcome) => outcome.code === 'over-plan-limit')) items.push({ checkId: AGENT_CHECK_PAST_LIMIT, version, state: 'not-run', reason: 'over-limit', reasonClass: 'plan' });
  return items;
}

export interface AgentRunCheckedListOptions {
  /** The run's row as stored, and the store's clock; no gate call and no source read. */
  readonly store: Pick<AgentRunStore, 'get' | 'now'>;
  /** Removes the rows past their expiry; a read of a list is one of the places it runs. */
  readonly expire?: () => Promise<number>;
  /** Ends a person's runs whose lease lapsed, so a run whose copy stopped is not read as still going. */
  readonly reap?: (userId: string) => Promise<number>;
}

/**
 * `GET /v1/agent/investigations/{id}/runs/{runId}/checked-list`: the checked list of a run for the person who started it. A run that is not theirs, on another investigation, unknown or past its expiry is the one identical NOT_FOUND; a run
 * still in progress or waiting is a CONFLICT with no list.
 */
export function createAgentRunCheckedListRoute(options: AgentRunCheckedListOptions): ExtensionRoute {
  return {
    method: 'GET',
    url: '/v1/agent/investigations/:id/runs/:runId/checked-list',
    permission: 'principal',
    params: agentCheckedListParamsSchema,
    query: agentCheckedListQuerySchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    responseSchema: agentCheckedListResponseSchema,
    async handler(request: ExtensionRequest): Promise<AgentCheckedListResponse> {
      const { id, runId } = request.params as { id: string; runId: string };
      if (request.investigation === undefined) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      await options.expire?.().catch(() => 0);
      let row = await options.store.get(runId);
      const nowMs = await options.store.now();
      const theirs = (held: RunRow | undefined): held is RunRow => held !== undefined && held.userId === request.principalId && held.investigationId === id;
      if (theirs(row) && row.released && (row.state === 'running' || row.state === 'waiting') && row.leaseUntilMs <= nowMs && options.reap !== undefined) {
        await options.reap(row.userId).catch(() => 0);
        row = await options.store.get(runId);
      }
      if (!theirs(row) || !answerable(row, nowMs)) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      if (row.state === 'running' || row.state === 'waiting') throw new ExtensionRefusal({ code: 'CONFLICT', reason: 'run-not-ended' });
      if (row.recordCleared) throw new ExtensionRefusal({ code: 'NOT_FOUND' });
      const list = request.packPatterns?.(row.sourceId);
      const labels = list !== undefined && list.version === row.patternListVersion ? list.patterns.map((pattern) => pattern.label) : undefined;
      return checkedListOf(row, labels);
    },
  };
}
