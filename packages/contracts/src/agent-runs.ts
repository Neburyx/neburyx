import { z } from 'zod';
import { AGENT_RUN_CAUSES, AGENT_RUN_ENDED_STATES, agentRunCauseFits } from './audit.js';
import { readViewKeys } from './view-keys.js';

const wholeCount = z.number().int().nonnegative();

export const AGENT_RUN_STATES = ['running', 'waiting', ...AGENT_RUN_ENDED_STATES] as const;
export const AGENT_STEP_STATES = ['not run', 'waiting', 'running', 'done', 'partial', 'refused', 'failed', 'stopped'] as const;
export const AGENT_STEP_NOT_RUN_REASONS = ['confirmation-expired', 'declined'] as const;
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
/** The status route takes no query parameter: one that is sent is refused. */
export const agentRunStatusQuerySchema = z.strictObject({});
export type AgentRunStatusParams = z.infer<typeof agentRunStatusParamsSchema>;

const limitedSchema = z.strictObject({ used: wholeCount, limit: wholeCount });

/** A count of what the run itself was authorized for, with the quality of the count: never a total of the source. */
const stepCountSchema = z.discriminatedUnion('quality', [
  z.strictObject({ quality: z.enum(['exact', 'estimated', 'lowerBound']), value: wholeCount }),
  /** A count whose quality is unknown carries no number: a total that includes one never reads as a figure. */
  z.strictObject({ quality: z.literal('unknown') }),
]);

/** One step of the plan, in the plan's own order: its key and lead marker, its state, and a count and a reason only where it has one. No reference, value or title. */
export const agentRunStepSchema = z.strictObject({
  key: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/),
  producesLeads: z.boolean(),
  state: z.enum(AGENT_STEP_STATES),
  count: stepCountSchema.optional(),
  reason: z.enum(AGENT_STEP_NOT_RUN_REASONS).optional(),
});

/**
 * The status of one run, for the person who started it: its state and cause, active time, usage against its limits, the counts of steps and refused steps, the model calls it made and the per-step list. Counts are exact counts of what the run did;
 * `notRead` says what the run did not read when it ended early. It holds no reference, no count of references, no value and no title.
 */
export const agentRunStatusResponseSchema = z.strictObject({
  runId: z.uuid(),
  state: z.enum(AGENT_RUN_STATES),
  cause: z.enum(AGENT_RUN_CAUSES).optional(),
  partial: z.boolean(),
  elapsedMs: wholeCount,
  usage: z.strictObject({ reads: limitedSchema, timeMs: limitedSchema, steps: limitedSchema, rows: limitedSchema, refusedSteps: wholeCount, modelCalls: wholeCount }),
  notRead: z.enum(['lowerBound', 'unknown']).optional(),
  steps: z.array(agentRunStepSchema).max(100),
}).refine((status) => (status.state === 'running' || status.state === 'waiting' ? status.cause === undefined : agentRunCauseFits(status.state, status.cause)), { message: 'a run in progress has no cause; an ended run has one of its state\'s causes' });
export type AgentRunStatusResponse = z.infer<typeof agentRunStatusResponseSchema>;

/** `POST /v1/agent/investigations/{id}/runs/{runId}/cancel`: the same two ids and an empty body. */
export const agentRunCancelRequestSchema = z.strictObject({});

export const AGENT_RUN_CANCEL_OUTCOMES = ['cancelled', 'cancelling', 'already-ended'] as const;

/** What Cancel came to: `cancelled` when the run ended at once, `cancelling` when the flag was set for the copy that owns the run, `already-ended` when the run had ended (its own state stands). It holds no result and no count. */
export const agentRunCancelResponseSchema = z.strictObject({ runId: z.uuid(), outcome: z.enum(AGENT_RUN_CANCEL_OUTCOMES), state: z.enum(AGENT_RUN_STATES) });
export type AgentRunCancelResponse = z.infer<typeof agentRunCancelResponseSchema>;
