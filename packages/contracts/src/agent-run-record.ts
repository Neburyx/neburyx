import { z } from 'zod';
import { ASSISTANT_STEP_OUTCOMES, ASSISTANT_STEP_TOOL_KINDS } from './audit.js';
import { AGENT_COUNT_QUALITIES } from './agent-runs.js';

const wholeCount = z.number().int().nonnegative();
const reference = z.string().min(1).max(512);

/** The reasons a lead may carry: a closed list of neutral codes that name no value, no source vocabulary and no pack. */
export const AGENT_LEAD_REASONS = ['shared-connection', 'connecting-path', 'repeated-structure', 'partly-read'] as const;

/** The most leads a run's record holds, and the most references one lead holds. */
export const AGENT_RUN_MAX_LEADS = 50;
export const AGENT_RUN_MAX_LEAD_REFERENCES = 20;

/** One step of a run as its record keeps it: the step's own event fields and the references the gate authorized for it. It holds no value, title, property or free text. */
export const agentRunEntrySchema = z.strictObject({
  stepId: z.string().min(1).max(64),
  tool: z.string().min(1).max(64),
  kind: z.enum(ASSISTANT_STEP_TOOL_KINDS).optional(),
  outcome: z.enum(ASSISTANT_STEP_OUTCOMES),
  coverage: z.array(z.enum(AGENT_COUNT_QUALITIES)).max(8),
  cost: z.strictObject({ reads: wholeCount, pages: wholeCount, rows: wholeCount, timeMs: wholeCount }),
  references: z.array(reference).max(2_000),
});
export type AgentRunEntry = z.infer<typeof agentRunEntrySchema>;

/** A lead: a value-free reason code and references that belong to the record of the run. */
export const agentRunLeadSchema = z.strictObject({
  reason: z.enum(AGENT_LEAD_REASONS),
  references: z.array(reference).min(1).max(AGENT_RUN_MAX_LEAD_REFERENCES),
});
export type AgentRunLead = z.infer<typeof agentRunLeadSchema>;

export const agentRunLeadsSchema = z.array(agentRunLeadSchema).max(AGENT_RUN_MAX_LEADS);
