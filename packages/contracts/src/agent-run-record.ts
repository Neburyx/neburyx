import { z } from 'zod';
import { ASSISTANT_STEP_CODES, ASSISTANT_STEP_OUTCOMES, ASSISTANT_STEP_TOOL_KINDS } from './audit.js';
import { AGENT_COUNT_QUALITIES, AGENT_FINDING_NOT_DONE_MAX, AGENT_PLAN_PATTERNS_MAX } from './agent-runs.js';

const wholeCount = z.number().int().nonnegative();
const reference = z.string().min(1).max(512);

/** The reasons a lead may carry: a closed list of neutral codes that name no value, no source vocabulary and no pack. */
export const AGENT_LEAD_REASONS = ['shared-connection', 'connecting-path', 'cycle', 'self-loop', 'repeated-structure', 'partly-read'] as const;

/** The most leads a run's record holds, and the most references one lead holds. */
export const AGENT_RUN_MAX_LEADS = 50;
export const AGENT_RUN_MAX_LEAD_REFERENCES = 20;

/** The ceilings and budgets one step's own read may stop at, as the dispatch names them. */
const AGENT_RUN_ENTRY_STOPS = ['pages', 'reads', 'rows', 'concurrent-reads', 'run-references'] as const;

/** One step of a run as its record keeps it: the step's own event fields, the plan step it belongs to and the references the gate authorized for it. It holds no value, title, property or free text. */
export const agentRunEntrySchema = z.strictObject({
  stepId: z.string().min(1).max(64),
  /** The key of the plan step the call belongs to, so a count or a coverage of a step can be told from its own entries; an entry written before it was kept has none. */
  stepKey: z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/).optional(),
  tool: z.string().min(1).max(64),
  kind: z.enum(ASSISTANT_STEP_TOOL_KINDS).optional(),
  outcome: z.enum(ASSISTANT_STEP_OUTCOMES),
  coverage: z.array(z.enum(AGENT_COUNT_QUALITIES)).max(8),
  cost: z.strictObject({ reads: wholeCount, pages: wholeCount, rows: wholeCount, timeMs: wholeCount }),
  references: z.array(reference).max(2_000),
  /** The ceiling or budget the step's own read stopped at (a page limit, the read budget, the rows); absent when it read all it asked for or the entry was written before it was kept. */
  reached: z.enum(AGENT_RUN_ENTRY_STOPS).optional(),
  /** The completion codes the step's event names (an analysis's stop or the codes of what it left out), each once. */
  codes: z.array(z.string().refine((code) => ASSISTANT_STEP_CODES.includes(code), { message: 'a code is one of the listed completion codes' })).min(1).max(8).optional(),
});
export type AgentRunEntry = z.infer<typeof agentRunEntrySchema>;

/**
 * What an analysis did not do, as the library names it: a limit it stopped at, a cancel or a deadline, the same for each part of a flow summary, and a list the ranking cut; and what its input lacked, as the host names it: the reads ended by the run's read budget
 * (`budget`), relationships read but left out because an end of theirs was not read (`edges-without-end`), an input of entities with no relationship read (`no-relationship-read`), and an input from a widening that stopped or read only part of what it asked for (`widening-cut`). A closed list of codes; none names a value.
 */
const STOPS = ['limit-path-length', 'limit-cycles', 'limit-steps', 'cancelled', 'deadline'] as const;
export const AGENT_LEAD_NOT_DONE_CODES = [...STOPS, ...STOPS.map((code) => `fan-${code}` as const), ...STOPS.map((code) => `rapid-movement-${code}` as const), 'groups-cut', 'members-cut', 'budget', 'edges-without-end', 'no-relationship-read', 'widening-cut'] as const;

/** A labelled count of a finding's own size: a number with its quality, or `unknown` with none. */
const leadSizeSchema = z.discriminatedUnion('quality', [z.strictObject({ quality: z.enum(['exact', 'estimated', 'lowerBound']), value: wholeCount }), z.strictObject({ quality: z.literal('unknown') })]);

/**
 * What a lead keeps of the finding it was built from: the position in the pack's list of the pattern that produced it (none for an analysis), whether the finding is partial, the codes of what was not done and the finding's own size, labelled.
 * No value, no source vocabulary and no pack: a position is none of these.
 */
export const agentRunLeadFindingSchema = z.strictObject({
  position: wholeCount.max(AGENT_PLAN_PATTERNS_MAX - 1).optional(),
  partial: z.boolean(),
  notDone: z.array(z.enum(AGENT_LEAD_NOT_DONE_CODES)).max(AGENT_FINDING_NOT_DONE_MAX),
  size: leadSizeSchema,
});
export type AgentRunLeadFinding = z.infer<typeof agentRunLeadFindingSchema>;

/** A lead: a value-free reason code and references that belong to the record of the run, and what it keeps of its finding; a lead written before the finding was kept has none. */
export const agentRunLeadSchema = z.strictObject({
  reason: z.enum(AGENT_LEAD_REASONS),
  references: z.array(reference).min(1).max(AGENT_RUN_MAX_LEAD_REFERENCES),
  finding: agentRunLeadFindingSchema.optional(),
});
export type AgentRunLead = z.infer<typeof agentRunLeadSchema>;

export const agentRunLeadsSchema = z.array(agentRunLeadSchema).max(AGENT_RUN_MAX_LEADS);
