import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
import { AGENT_RUN_CAUSES, AGENT_RUN_ENDED_STATES, agentRunCauseFits } from './audit.js';
import { readViewKeys } from './view-keys.js';

const wholeCount = z.number().int().nonnegative();

export const AGENT_RUN_STATES = ['running', 'waiting', ...AGENT_RUN_ENDED_STATES] as const;
export const AGENT_STEP_STATES = ['not run', 'waiting', 'running', 'done', 'partial', 'refused', 'failed', 'stopped'] as const;
/** Why a step did not run: the investigator declined its heavy call, the confirmation expired, or a confirmed heavy call no longer fitted the run's reads. */
export const AGENT_STEP_NOT_RUN_REASONS = ['confirmation-expired', 'declined', 'over-allowance'] as const;
export const AGENT_COUNT_QUALITIES = ['exact', 'estimated', 'lowerBound', 'unknown'] as const;

/** The most elements one start may name as its selection: the most references one read of elements takes. */
export const AGENT_RUN_SELECTION_MAX = 25;

/** `POST /v1/agent/investigations/{id}/runs`: the investigation by id. */
export const agentRunStartParamsSchema = z.strictObject({ id: z.uuid() });
export type AgentRunStartParams = z.infer<typeof agentRunStartParamsSchema>;

/**
 * The start of a run: the source of the investigation (checked against the investigation's own record), the keys of the selected elements as the view writes them, and whether the run reads with the mask on. Nothing else: no limit, plan, prompt or tool,
 * which the strict schema refuses. Every key is an entity or a relationship of that source, each once; a derived relationship is not one, since its key does not name the version of its rule that a read needs.
 */
export const agentRunStartRequestSchema = z
  .strictObject({
    sourceId: z.string().min(1),
    selection: z.array(z.string().min(1)).min(1).max(AGENT_RUN_SELECTION_MAX),
    mask: z.boolean().optional(),
  })
  .refine((body) => {
    const read = readViewKeys(body.selection, body.sourceId);
    return read.ok && read.refs.derived.length === 0;
  }, { message: 'every key is an entity or a stored or aggregated relationship of the source, each once' });
export type AgentRunStartRequest = z.infer<typeof agentRunStartRequestSchema>;

/** What a start answers: the ID of the run it started. */
export const agentRunStartResponseSchema = z.strictObject({ runId: z.uuid() });
export type AgentRunStartResponse = z.infer<typeof agentRunStartResponseSchema>;

/** `GET /v1/agent/investigations/{id}/runs/{runId}`: the investigation and the run, both by id. */
export const agentRunStatusParamsSchema = z.strictObject({ id: z.uuid(), runId: z.uuid() });
/** The one query of the status route and the reads beside it: `mask=false` asks for what a run that read without the mask holds. Any other parameter is refused. */
export const agentRunStatusQuerySchema = z.strictObject({ mask: z.enum(['true', 'false']).optional() });
export type AgentRunStatusParams = z.infer<typeof agentRunStatusParamsSchema>;

const limitedSchema = z.strictObject({ used: wholeCount.optional(), limit: wholeCount });

/** A count of what the run itself was authorized for, with the quality of the count: never a total of the source. */
export const agentRunCountSchema = z.discriminatedUnion('quality', [
  z.strictObject({ quality: z.enum(['exact', 'estimated', 'lowerBound']), value: wholeCount }),
  /** A count whose quality is unknown carries no number: a total that includes one never reads as a figure. */
  z.strictObject({ quality: z.literal('unknown') }),
]);

/** The codes of what a plan noted on a step that is not a step's own answer: what it did not run and why, and what it called. Value-free: a pattern is named by its position in the pack's list, never by a word of the pack. */
export const AGENT_STEP_OUTCOME_CODES = [
  'no-pattern-defined',
  'not-offered',
  'invalid-definition',
  'no-anchor-parameter',
  'no-anchor-in-read',
  'pattern-called',
  'over-plan-limit',
  'not-mapped',
  'result-not-used',
  'widening-stopped-at-budget',
  'dropped-no-citable-element',
  'leads-not-shown',
  'declined',
  'confirmation-expired',
  'cost-unknown',
  'over-allowance',
  'wait-not-held',
  'nothing-to-widen-along',
  'no-entity-to-widen-from',
  'widened-to-none',
  'widening-cut',
] as const;
export type AgentStepOutcomeCode = (typeof AGENT_STEP_OUTCOME_CODES)[number];

/** The most outcomes one step holds: one call and one other outcome for each pattern a plan considers, and one for the patterns past its limit, fit within it for any pack. */
export const AGENT_STEP_OUTCOMES_MAX = 64;

/** The most patterns of a pack a plan may consider in one run: `2 × 30 + 1` outcomes fit within `AGENT_STEP_OUTCOMES_MAX`. */
export const AGENT_PLAN_PATTERNS_MAX = 30;
/** The longest pattern label a run's status or a waiting step's description carries; a longer label is left out. */
export const AGENT_PATTERN_LABEL_MAX = 200;

/** One outcome on a step: its code, and where it has them the pattern's position in the pack's list, the step entry of this run it links to and a labelled count. No reference, value or title. */
export const agentRunStepOutcomeSchema = z.strictObject({
  code: z.enum(AGENT_STEP_OUTCOME_CODES),
  position: wholeCount.max(AGENT_PLAN_PATTERNS_MAX - 1).optional(),
  stepId: z.string().min(1).max(64).optional(),
  count: agentRunCountSchema.optional(),
});
export type AgentRunStepOutcome = z.infer<typeof agentRunStepOutcomeSchema>;

/** The kinds of a finding a step's answer may carry: a match of a pattern, and what each analysis found. */
export const AGENT_FINDING_KINDS = ['pattern-match', 'cycle', 'group', 'flow', 'shared-identifier'] as const;

/** The most findings one step's answer carries, and the most element references and codes one finding holds. */
export const AGENT_STEP_FINDINGS_MAX = 100;
export const AGENT_FINDING_REFERENCES_MAX = 100;
export const AGENT_FINDING_NOT_DONE_MAX = 8;

/**
 * A finding of one step, typed and value-free: its kind, the element references it names (keys the gate returned to that step, which the host checks), the pattern's position in the pack's list where it is a pattern's, whether it is
 * partial, the codes of what was not done, and a labelled count of the finding's own size, counted before its references are cut: exact only when every member is named. No value, title, property or text.
 */
export const agentStepFindingSchema = z.strictObject({
  kind: z.enum(AGENT_FINDING_KINDS),
  references: z.array(z.string().min(1)).min(1).max(AGENT_FINDING_REFERENCES_MAX),
  position: wholeCount.max(AGENT_PLAN_PATTERNS_MAX - 1).optional(),
  partial: z.boolean(),
  notDone: z.array(z.string().regex(/^[a-z][a-z0-9-]{0,47}$/)).max(AGENT_FINDING_NOT_DONE_MAX),
  size: agentRunCountSchema,
});
export type AgentStepFinding = z.infer<typeof agentStepFindingSchema>;

/** One step of the plan, in the plan's own order: its key and lead marker, its state, and a count and a reason only where it has one. No reference, value or title. */
export const agentRunStepSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  producesLeads: z.boolean(),
  state: z.enum(AGENT_STEP_STATES),
  count: agentRunCountSchema.optional(),
  reason: z.enum(AGENT_STEP_NOT_RUN_REASONS).optional(),
  /** What the plan noted on the step, in the order it noted it; kept in the run's stored summary and never on the status route. A row written before outcomes existed has none. */
  outcomes: z.array(agentRunStepOutcomeSchema).max(AGENT_STEP_OUTCOMES_MAX).optional(),
});

/** A call of a step that did not run, by the pattern's position: why, from the closed list, and the pattern's label, rendered from the pack's list only while its version is the run's. Value-free. */
const agentRunNotRunCallSchema = z.strictObject({ position: wholeCount.max(AGENT_PLAN_PATTERNS_MAX - 1), reason: z.enum(AGENT_STEP_NOT_RUN_REASONS), label: z.string().min(1).max(AGENT_PATTERN_LABEL_MAX).optional() });

/** One step as the status shows it: the step without its outcomes, and the calls of the step that did not run, each with its position and reason, while the step's own state stays that of all its calls. */
const agentRunStatusStepSchema = agentRunStepSchema.omit({ outcomes: true }).extend({ notRun: z.array(agentRunNotRunCallSchema).min(1).max(AGENT_STEP_OUTCOMES_MAX).optional() });

/**
 * The status of one run, for the person who started it: its state and cause, active time, usage against its limits, the counts of steps and refused steps, the model calls it made and the per-step list. Counts are exact counts of what the run did;
 * `notRead` says what the run did not read when it ended early. It holds no reference, no count of references, no value and no title.
 * Where the figures cannot be told as the person's access now stands, what was used is left out (`elapsedMs`, every `used`, `refusedSteps`, `modelCalls`, `notRead` and the steps' counts) and the configured limits stay.
 */
export const agentRunStatusResponseSchema = z.strictObject({
  ...answerTagFields,
  runId: z.uuid(),
  state: z.enum(AGENT_RUN_STATES),
  cause: z.enum(AGENT_RUN_CAUSES).optional(),
  partial: z.boolean(),
  elapsedMs: wholeCount.optional(),
  usage: z.strictObject({ reads: limitedSchema, timeMs: limitedSchema, steps: limitedSchema, rows: limitedSchema, refusedSteps: wholeCount.optional(), modelCalls: wholeCount.optional() }),
  notRead: z.enum(['lowerBound', 'unknown']).optional(),
  steps: z.array(agentRunStatusStepSchema).max(100),
}).refine((status) => (status.state === 'running' || status.state === 'waiting' ? status.cause === undefined : agentRunCauseFits(status.state, status.cause)), { message: 'a run in progress has no cause; an ended run has one of its state\'s causes' });
export type AgentRunStatusResponse = z.infer<typeof agentRunStatusResponseSchema>;

/** `POST /v1/agent/investigations/{id}/runs/{runId}/cancel`: the same two ids and an empty body. */
export const agentRunCancelRequestSchema = z.strictObject({});

export const AGENT_RUN_CANCEL_OUTCOMES = ['cancelled', 'cancelling', 'already-ended'] as const;

/** What Cancel came to: `cancelled` when the run ended at once, `cancelling` when the flag was set for the copy that owns the run, `already-ended` when the run had ended (its own state stands). It holds no result and no count. */
export const agentRunCancelResponseSchema = z.strictObject({ runId: z.uuid(), outcome: z.enum(AGENT_RUN_CANCEL_OUTCOMES), state: z.enum(AGENT_RUN_STATES) });
export type AgentRunCancelResponse = z.infer<typeof agentRunCancelResponseSchema>;

/**
 * `GET /v1/agent/investigations/{id}/runs/{runId}/continuation`: the waiting step of a run, as its owner is asked to decide it. The wait's ID, the step's key, the pattern's position and its label (rendered from the pack's list only while
 * its version is the run's), the most the call may read (absent when the call declares no maximum), the reads left at the wait, the run's time left (paused while it waits), the time left to decide and whether a decision is already
 * written. Counts and bounds only: no reference, value or title. For a person a type is hidden from, the cost, the reads left and the run's time left are left out.
 */
export const agentRunContinuationResponseSchema = z
  .strictObject({
    ...answerTagFields,
    runId: z.uuid(),
    waitId: z.uuid(),
    stepKey: agentRunStepSchema.shape.key,
    position: wholeCount.max(AGENT_PLAN_PATTERNS_MAX - 1).optional(),
    label: z.string().min(1).max(AGENT_PATTERN_LABEL_MAX).optional(),
    cost: z.strictObject({ quality: z.literal('maximum'), reads: z.number().int().positive() }).optional(),
    readsLeft: wholeCount.optional(),
    runTimeLeftMs: wholeCount.optional(),
    decideTimeLeftMs: wholeCount,
    decided: z.boolean(),
  })
  .refine((answer) => answer.label === undefined || answer.position !== undefined, { message: 'a label names a pattern by its position' });
export type AgentRunContinuationResponse = z.infer<typeof agentRunContinuationResponseSchema>;

/** `POST /v1/agent/investigations/{id}/runs/{runId}/continuation`: the wait the decision is about, as the description named it, and the decision. Nothing else: no limit, tool or value. */
export const agentRunDecisionRequestSchema = z.strictObject({ waitId: z.uuid(), decision: z.enum(['confirm', 'decline']), mask: z.boolean().optional() });
export type AgentRunDecisionRequest = z.infer<typeof agentRunDecisionRequestSchema>;

/** A decision that won: the owner applies it within a heartbeat, and the status route shows the run go on. */
export const agentRunDecisionResponseSchema = z.strictObject({ accepted: z.literal(true) });
export type AgentRunDecisionResponse = z.infer<typeof agentRunDecisionResponseSchema>;

/** `GET /v1/agent/plan`: no query parameter. */
export const agentPlanQuerySchema = z.strictObject({});

/**
 * The agent's fixed plan before any start: its version, its steps in order each with its key and the one neutral marker of the step that produces the leads, and the limits a run takes from the run settings. The same descriptor is what a
 * start hands its run. No reference, value, title or investigation data.
 */
export const agentPlanResponseSchema = z
  .strictObject({
    version: z.string().regex(/^[A-Za-z0-9._:/-]{1,64}$/),
    steps: z.array(z.strictObject({ key: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/), producesLeads: z.boolean() })).min(1).max(100),
    limits: z.strictObject({ reads: wholeCount, timeMs: wholeCount, steps: wholeCount, rows: wholeCount, references: wholeCount }),
  })
  .refine((plan) => plan.steps.filter((step) => step.producesLeads).length === 1, { message: 'exactly one step produces the leads' });
export type AgentPlanResponse = z.infer<typeof agentPlanResponseSchema>;
