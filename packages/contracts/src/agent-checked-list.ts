import { z } from 'zod';
import { AGENT_RUN_ENDED_STATES } from './audit.js';
import { AGENT_PATTERN_LABEL_MAX, AGENT_PLAN_PATTERNS_MAX } from './agent-runs.js';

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

/** The ID of the patterns past the plan's limit, together: one check. */
export const AGENT_CHECK_PAST_LIMIT = 'run-patterns:past-limit';

/** A check's ID: a plan step's key, a pattern of the pack by its position (`run-patterns:<position>`), or the patterns past the plan's limit. No word of a pack. */
const checkIdSchema = z.string().regex(/^(?:[a-z][a-z0-9_-]{0,47}|run-patterns:(?:[0-9]{1,2}|past-limit))$/).refine((id) => !/^run-patterns:[0-9]+$/.test(id) || Number(id.slice('run-patterns:'.length)) < AGENT_PLAN_PATTERNS_MAX, { message: 'a pattern position is within the plan\'s most patterns' });

/** `GET /v1/agent/investigations/{id}/runs/{runId}/checked-list`: the investigation and the run, both by id, and no query parameter. */
export const agentCheckedListParamsSchema = z.strictObject({ id: z.uuid(), runId: z.uuid() });
export const agentCheckedListQuerySchema = z.strictObject({});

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
  })
  .refine((item) => (item.state === 'not-run') === (item.reason !== undefined) && (item.reason === undefined) === (item.reasonClass === undefined), { message: 'a check that did not run has a reason and its class, and only such a check' })
  .refine((item) => item.label === undefined || item.checkId.startsWith('run-patterns:'), { message: 'only a pattern carries the pack\'s label' });
export type AgentCheckedListItem = z.infer<typeof agentCheckedListItemSchema>;

/** The most checks one list holds: the plan's own steps and one for each pattern it may consider, with the patterns past its limit. */
export const AGENT_CHECKED_LIST_MAX = 100;

/** The checked list of a run that ended, for the person who started it: the run's state and plan version, and one item per check in the plan's order. Built from the run's record when it is displayed; stored nowhere. */
export const agentCheckedListResponseSchema = z.strictObject({
  runId: z.uuid(),
  runState: z.enum(AGENT_RUN_ENDED_STATES),
  planVersion: z.string().min(1).max(64),
  items: z.array(agentCheckedListItemSchema).max(AGENT_CHECKED_LIST_MAX),
});
export type AgentCheckedListResponse = z.infer<typeof agentCheckedListResponseSchema>;
