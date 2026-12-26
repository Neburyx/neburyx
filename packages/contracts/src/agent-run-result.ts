import { z } from 'zod';
import { answerTagFields } from './answer-tags.js';
import { AGENT_LEAD_NOT_DONE_CODES, AGENT_LEAD_REASONS, AGENT_RUN_MAX_LEAD_REFERENCES, AGENT_RUN_MAX_LEADS } from './agent-run-record.js';
import { AGENT_COUNT_QUALITIES, AGENT_FINDING_NOT_DONE_MAX, AGENT_PATTERN_LABEL_MAX, AGENT_PLAN_PATTERNS_MAX, AGENT_STEP_OUTCOME_CODES, AGENT_STEP_OUTCOMES_MAX, AGENT_STEP_STATES, agentRunCountSchema } from './agent-runs.js';
import { ASSISTANT_STEP_OUTCOMES } from './audit.js';

const wholeCount = z.number().int().nonnegative();
const reference = z.string().min(1).max(512);
const position = wholeCount.max(AGENT_PLAN_PATTERNS_MAX - 1);
/** A pattern's label as the pack names it: rendered at the route from the list the run was bound to, never stored. */
const label = z.string().min(1).max(AGENT_PATTERN_LABEL_MAX);

/** The states of a run that has a result. */
export const AGENT_RESULT_STATES = ['finished', 'found-nothing', 'limit-reached'] as const;

/**
 * One lead as the viewer may see it now: its rank, its one reason and the sentence of it, built from fixed templates, the pattern's label and position where a pattern produced it, the partial flag and the not-done codes, the finding's count
 * (never exact: a lower bound of the references that survive, or unknown), the references that survived re-authorization and its subject, the first of them in their stable-key order. No value and no title.
 */
export const agentRunResultLeadSchema = z.strictObject({
  rank: z.number().int().min(1).max(AGENT_RUN_MAX_LEADS),
  reason: z.enum(AGENT_LEAD_REASONS),
  text: z.string().min(1).max(400),
  position: position.optional(),
  label: label.optional(),
  partial: z.boolean(),
  notDone: z.array(z.enum(AGENT_LEAD_NOT_DONE_CODES)).max(AGENT_FINDING_NOT_DONE_MAX),
  count: agentRunCountSchema,
  subject: reference,
  references: z.array(reference).min(1).max(AGENT_RUN_MAX_LEAD_REFERENCES),
});

/** An outcome of a step as the result shows it: its code, the pattern's position where it has one, and its count labelled so that no number counts a reference the viewer may not see. */
const resultOutcomeSchema = z.strictObject({ code: z.enum(AGENT_STEP_OUTCOME_CODES), position: position.optional(), count: agentRunCountSchema.optional() });

/** One step of the plan: its state, its count by the same rule, its outcomes, and the quality labels of its entries' coverage. */
export const agentRunResultStepSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  producesLeads: z.boolean(),
  state: z.enum(AGENT_STEP_STATES),
  count: agentRunCountSchema.optional(),
  outcomes: z.array(resultOutcomeSchema).max(AGENT_STEP_OUTCOMES_MAX),
  coverage: z.array(z.enum(AGENT_COUNT_QUALITIES)).max(8).optional(),
});

/** What became of one pattern of the pack, by its position: a call with its entry's outcome, coverage and cost, or the code it was not run for. */
export const agentRunResultPatternSchema = z.strictObject({
  position,
  label: label.optional(),
  code: z.enum(AGENT_STEP_OUTCOME_CODES),
  call: z.strictObject({ outcome: z.enum(ASSISTANT_STEP_OUTCOMES), coverage: z.array(z.enum(AGENT_COUNT_QUALITIES)).max(8).optional(), cost: z.strictObject({ reads: wholeCount, pages: wholeCount, rows: wholeCount, timeMs: wholeCount }).optional() }).optional(),
});

/**
 * The result of a run for the person who started it, every reference re-authorized now for the viewer: the leads, the plan's version and the configured bounds of its widening and of its flow analysis's window (`flowWindow` `all-dates`: every date read up to the end of the run's day), the steps and the patterns, the charged read units, `partial`
 * as the status gives it (a retained result of a run that reached a limit after a completed step, or a run one of whose steps failed, was refused, stopped or ended partial, that step named in `steps`), and `notRead` for the retained result
 * of a run that reached a limit. When more leads were found than shown, `leadsNotShown` says so with no number. No value, no title.
 * For a person a type is hidden from, what was used is left out: the reads used, `notRead`, every step and outcome count, the coverage and a call's cost.
 */
export const agentRunResultResponseSchema = z.strictObject({
  ...answerTagFields,
  runId: z.uuid(),
  state: z.enum(AGENT_RESULT_STATES),
  planVersion: z.string().min(1).max(64),
  partial: z.boolean(),
  notRead: z.enum(['lowerBound', 'unknown']).optional(),
  usage: z.strictObject({ reads: z.strictObject({ used: wholeCount.optional(), limit: wholeCount }) }),
  bounds: z.strictObject({ hops: wholeCount, windowsDays: z.array(wholeCount).max(8), flowWindow: z.literal('all-dates').optional() }),
  leads: z.array(agentRunResultLeadSchema).max(AGENT_RUN_MAX_LEADS),
  leadsNotShown: z.strictObject({ quality: z.literal('unknown') }).optional(),
  steps: z.array(agentRunResultStepSchema).max(100),
  patterns: z.array(agentRunResultPatternSchema).max(AGENT_STEP_OUTCOMES_MAX),
});
export type AgentRunResultResponse = z.infer<typeof agentRunResultResponseSchema>;
