import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
import { ASSISTANT_STEP_CODES, AGENT_RUN_ENDED_STATES } from './audit.js';
import { AGENT_PATTERN_LABEL_MAX, AGENT_PLAN_PATTERNS_MAX, agentRunCountSchema } from './agent-runs.js';

/** The four states of a check of a run: it completed, it answered for part of what it checked, it gave no result because a call failed, or it did not run. */
export const AGENT_CHECK_STATES = ['completed', 'partial', 'failed', 'not-run'] as const;
export type AgentCheckState = (typeof AGENT_CHECK_STATES)[number];

/**
 * Why a check did not run: one closed list of value-free codes, the same words the plan records and the web shows. Each is a fact about the plan or the mapping (`plan`) or about what the run did under its bindings (`execution`); none says a
 * check looked and found nothing.
 */
export const AGENT_CHECK_NOT_RUN_REASONS = ['not-mapped', 'not-offered', 'no-anchor-parameter', 'invalid-definition', 'not-recorded', 'no-anchor-found', 'refused', 'over-limit', 'stopped', 'declined', 'confirmation-expired', 'not-reached'] as const;
export type AgentCheckNotRunReason = (typeof AGENT_CHECK_NOT_RUN_REASONS)[number];

export const AGENT_CHECK_REASON_CLASSES = ['plan', 'execution'] as const;

/** The class of each reason; `over-limit` is `execution` here and `plan` only for the patterns past the plan's own limit. */
export const AGENT_CHECK_REASON_CLASS: Readonly<Record<AgentCheckNotRunReason, (typeof AGENT_CHECK_REASON_CLASSES)[number]>> = {
  'not-mapped': 'plan',
  'not-offered': 'plan',
  'no-anchor-parameter': 'plan',
  'invalid-definition': 'plan',
  'not-recorded': 'plan',
  'no-anchor-found': 'execution',
  refused: 'execution',
  'over-limit': 'execution',
  stopped: 'execution',
  declined: 'execution',
  'confirmation-expired': 'execution',
  'not-reached': 'execution',
};

/**
 * The kinds of a figure, each with its own rule on display: `fixed` by the plan itself (its constants, the number of checks it made), `read` (the elements a read check read), `source` (what was left unread: never exact), `finding` (what an
 * analysis or a pattern found) and `work` (what the plan did that depends on the data: the calls it made, the starting points it searched).
 */
export const AGENT_CHECK_FIGURE_KINDS = ['fixed', 'read', 'source', 'finding', 'work'] as const;

/** What a figure counts: elements by kind, what was left unread, findings, leads, calls, starting points and the patterns past the plan's limit. No word of a pack. */
export const AGENT_CHECK_FIGURE_UNITS = ['entities', 'relationships', 'unread', 'findings', 'leads', 'calls', 'starts', 'patterns'] as const;

/** The units each kind may count. */
const UNITS_OF_KIND: Readonly<Record<(typeof AGENT_CHECK_FIGURE_KINDS)[number], readonly (typeof AGENT_CHECK_FIGURE_UNITS)[number][]>> = {
  fixed: ['patterns'],
  read: ['entities', 'relationships'],
  source: ['unread'],
  finding: ['findings', 'leads'],
  work: ['calls', 'starts'],
};

/**
 * One figure of a check: its kind, what it counts and the count with its label. A count inside an analysis or a pattern is `withinInput`: exact of what the run read, never a total of the source. A `work` figure may say the plan's own
 * total (`of`, "3 of 4"). What was left unread is never exact.
 */
export const agentCheckFigureSchema = z
  .strictObject({ kind: z.enum(AGENT_CHECK_FIGURE_KINDS), unit: z.enum(AGENT_CHECK_FIGURE_UNITS), count: agentRunCountSchema, of: z.number().int().nonnegative().optional(), withinInput: z.literal(true).optional() })
  .refine((figure) => UNITS_OF_KIND[figure.kind].includes(figure.unit), { message: 'a figure counts a unit of its kind' })
  .refine((figure) => figure.kind !== 'source' || figure.count.quality === 'lowerBound' || figure.count.quality === 'unknown', { message: 'what was left unread is a lower bound or unknown, never exact' })
  .refine((figure) => figure.of === undefined || (figure.kind === 'work' && figure.count.quality !== 'unknown' && figure.count.value <= figure.of), { message: 'only a work figure says its total, and it is not below what was done' })
  .refine((figure) => figure.withinInput === undefined || figure.kind === 'finding', { message: 'only a finding is counted within the input' });
export type AgentCheckFigure = z.infer<typeof agentCheckFigureSchema>;

/**
 * What a partial check did not do: a page limit, the read budget, a deadline, an analysis stopped, items skipped as masked or as incomplete, leads past the ones shown, and a call of the check that failed, was refused, was stopped, would have
 * gone past a limit, was declined or whose confirmation expired; `part-not-read` when part of what a read set out to read was not read, the record naming no cause; `wait-not-held` when a call's wait ended with no call; `incomplete` when the record says only that part was not done. Codes only; none names a value.
 */
export const AGENT_CHECK_NOT_DONE_CODES = ['page-limit', 'read-budget', 'deadline', 'stopped', 'skipped-masked', 'skipped-incomplete', 'leads-cut', 'call-failed', 'call-refused', 'call-stopped', 'over-limit', 'declined', 'confirmation-expired', 'part-not-read', 'wait-not-held', 'incomplete'] as const;
export type AgentCheckNotDoneCode = (typeof AGENT_CHECK_NOT_DONE_CODES)[number];

/** The run limits that end a run with a partial result. */
export const AGENT_CHECK_LIMITS = ['reads', 'time', 'steps', 'rows', 'record-size'] as const;
export type AgentCheckLimit = (typeof AGENT_CHECK_LIMITS)[number];

/** The ID of the flow summary's check: the plan step whose window of dates the list states. */
export const AGENT_CHECK_FLOW_SUMMARY = 'flow-summary';

/** The ID of the patterns past the plan's limit, together: one check. */
export const AGENT_CHECK_PAST_LIMIT = 'run-patterns:past-limit';

/** A check's ID: a plan step's key, a pattern of the pack by its position (`run-patterns:<position>`), or the patterns past the plan's limit. No word of a pack. */
const checkIdSchema = z.string().regex(/^(?:[a-z][a-z0-9_-]{0,47}|run-patterns:(?:[0-9]{1,2}|past-limit))$/).refine((id) => !/^run-patterns:[0-9]+$/.test(id) || Number(id.slice('run-patterns:'.length)) < AGENT_PLAN_PATTERNS_MAX, { message: 'a pattern position is within the plan\'s most patterns' });

/** `GET /v1/agent/investigations/{id}/runs/{runId}/checked-list`: the investigation and the run, both by id; the one query parameter is `mask`. */
export const agentCheckedListParamsSchema = z.strictObject({ id: z.uuid(), runId: z.uuid() });
export const agentCheckedListQuerySchema = z.strictObject({ mask: z.enum(['true', 'false']).optional() });

/**
 * One check of the run: its ID, its version (the plan's version with the ID, and for a pattern the pack's pattern-list version a position holds under), the pattern's label as the pack names it (only while the pack's list is the run's), its
 * state and, for a check that did not run, the reason and its class. No value, title or free text.
 */
export const agentCheckedListItemSchema = z
  .strictObject({
    checkId: checkIdSchema,
    version: z.strictObject({ plan: z.string().min(1).max(64), patternList: z.string().min(1).max(128).optional() }),
    label: z.string().min(1).max(AGENT_PATTERN_LABEL_MAX).optional(),
    state: z.enum(AGENT_CHECK_STATES),
    reason: z.enum(AGENT_CHECK_NOT_RUN_REASONS).optional(),
    reasonClass: z.enum(AGENT_CHECK_REASON_CLASSES).optional(),
    /** What a partial check did not do; only a partial check has it. */
    notDone: z.array(z.enum(AGENT_CHECK_NOT_DONE_CODES)).min(1).max(AGENT_CHECK_NOT_DONE_CODES.length).optional(),
    /** The code of a failed check's tool, from its event's closed list; `unknown` when the tool named none. Only a failed check has it: it has no result. */
    failure: z.string().refine((code) => ASSISTANT_STEP_CODES.includes(code), { message: 'a failure is one of the listed completion codes' }).optional(),
    figures: z.array(agentCheckFigureSchema).max(8),
    /** The dates the flow summary read, from the bounds of the run's plan version: all dates up to the day of the run. Only a flow summary that completed or answered in part carries it, under a plan version that sets it. */
    flowWindow: z.literal('all-dates').optional(),
  })
  .refine((item) => (item.reason === undefined || item.state === 'not-run') && (item.reason === undefined) === (item.reasonClass === undefined), { message: 'only a check that did not run has a reason, and a reason has its class' })
  .refine((item) => item.label === undefined || item.checkId.startsWith('run-patterns:'), { message: 'only a pattern carries the pack\'s label' })
  .refine((item) => (item.state === 'partial') === (item.notDone !== undefined), { message: 'a partial check says what it did not do, and only a partial check' })
  .refine((item) => (item.state === 'failed') === (item.failure !== undefined) && (item.state !== 'failed' || item.figures.length === 0), { message: 'a failed check carries its tool\'s code and no figure: it has no result' })
  .refine((item) => item.state !== 'not-run' || item.figures.every((figure) => figure.kind === 'fixed'), { message: 'a check that did not run carries no figure of what it did' })
  .refine((item) => item.flowWindow === undefined || (item.checkId === AGENT_CHECK_FLOW_SUMMARY && (item.state === 'completed' || item.state === 'partial')), { message: 'only a flow summary that read carries the dates it read' });
export type AgentCheckedListItem = z.infer<typeof agentCheckedListItemSchema>;

/** Whether a check that did not run says why: every list says it, but a saved list shown to a reader other than its saver, where the reason is the saver's alone. */
export const hasNotRunReason = (item: AgentCheckedListItem): boolean => item.state !== 'not-run' || item.reason !== undefined;

/** The most checks one list holds: the plan's own steps and one for each pattern it may consider, with the patterns past its limit. */
export const AGENT_CHECKED_LIST_MAX = 100;

const checkedListObject = z.strictObject({
  runId: z.uuid(),
  runState: z.enum(AGENT_RUN_ENDED_STATES),
  planVersion: z.string().min(1).max(64),
  /** The plan the server runs is no longer the run's: the states are still true of the run, labelled with its own plan version. */
  planChanged: z.literal(true).optional(),
  /** The pack's pattern list changed since the run, its plan did not: the pattern checks keep their states and carry no label. */
  patternsChanged: z.literal(true).optional(),
  /** A run that reached a limit after a completed step: its result is partial, and this is the limit that ended it. */
  resultKind: z.literal('partial').optional(),
  limit: z.enum(AGENT_CHECK_LIMITS).optional(),
  /** The list of a run whose record was not kept (cancelled, failed, or a limit before any completed step), built from its audit events alone: it has no figure but the plan's fixed ones. */
  source: z.literal('audit').optional(),
  /** The audit does not hold the whole run (a missing closing event, step counts that differ, a step whose event could not be written): what is missing is not guessed. */
  incomplete: z.literal(true).optional(),
  /** How many checks are in each state: derived from the items, exact, and absent for a state with none. Checks, never steps. */
  counts: z.strictObject(Object.fromEntries(AGENT_CHECK_STATES.map((state) => [state, z.number().int().positive().optional()])) as Record<AgentCheckState, z.ZodOptional<z.ZodNumber>>),
  items: z.array(agentCheckedListItemSchema).max(AGENT_CHECKED_LIST_MAX),
});

type CheckedListObject = z.infer<typeof checkedListObject>;
type ListRead = Omit<CheckedListObject, 'runState'> & { readonly runState?: CheckedListObject['runState'] | undefined };

const keepsListRules = <T extends z.ZodType<ListRead>>(schema: T): T =>
  schema
    .refine((list) => list.resultKind !== undefined || list.limit === undefined, { message: 'only a partial result names a limit' })
    .refine((list) => list.resultKind === undefined || list.source === undefined, { message: 'a partial result is read from its record, never from the audit' })
    .refine((list) => list.incomplete === undefined || list.source === 'audit', { message: 'only a list read from the audit can be incomplete' })
    .refine((list) => list.source === undefined || list.items.every((item) => item.figures.every((figure) => figure.kind === 'fixed')), { message: 'a list read from the audit has no figure but the fixed ones' })
    .refine((list) => AGENT_CHECK_STATES.every((state) => (list.counts[state] ?? 0) === list.items.filter((item) => item.state === state).length), { message: 'the counts by state are the items\' own' });

/** A checked list as any reader is shown it: the rules every list keeps. */
const shownCheckedListSchema = keepsListRules(checkedListObject);

/** The checked list of a run that ended, for the person who started it: the run's state and plan version, and one item per check in the plan's order. Built from the run's record when it is displayed; stored nowhere. */
export const agentCheckedListResponseSchema = shownCheckedListSchema
  .safeExtend(answerTagFields)
  .refine((list) => (list.resultKind === undefined) === (list.limit === undefined), { message: 'a partial result names the limit that ended it' })
  .refine((list) => list.items.every(hasNotRunReason), { message: 'a check that did not run has a reason' });
export type AgentCheckedListResponse = z.infer<typeof agentCheckedListResponseSchema>;

/**
 * A saved checked list as a reader is shown it. To any other reader than its saver a check that did not run carries no reason and a partial result names its limit only when the limit is time or steps: the rest tells of the saver's
 * access or data. The answer does not say which reader it is for, so it holds only what both share: the run list's rules that every not-run check has a reason and every partial result a limit are not checked here. A reader
 * something is hidden from is not told how the run ended, so a saved list may come without a run state.
 */
export const shownSavedCheckedListSchema = keepsListRules(checkedListObject.extend({ runState: z.enum(AGENT_RUN_ENDED_STATES).optional() }));
