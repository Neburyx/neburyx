import { describe, expect, it } from 'vitest';
import { AGENT_LEAD_REASONS, AGENT_RUN_MAX_LEADS, agentRunEntrySchema, agentRunLeadSchema, agentRunLeadsSchema } from './agent-run-record.js';

const entry = { stepId: 's1', tool: 'a_tool', kind: 'read', outcome: 'ok', coverage: ['exact'], cost: { reads: 1, pages: 1, rows: 3, timeMs: 2 }, references: ['ref-1'] };

describe('the record of an agent run', () => {
  it('accepts an entry and rejects a member that could hold a value, a title or free text', () => {
    expect(agentRunEntrySchema.safeParse(entry).success).toBe(true);
    expect(agentRunEntrySchema.safeParse({ ...entry, title: 'Jane' }).success).toBe(false);
    expect(agentRunEntrySchema.safeParse({ ...entry, outcome: 'it worked' }).success).toBe(false);
    expect(agentRunEntrySchema.safeParse({ ...entry, cost: { ...entry.cost, note: 'x' } }).success).toBe(false);
  });

  it.each(AGENT_LEAD_REASONS)('accepts the lead reason %s', (reason) => {
    expect(agentRunLeadSchema.safeParse({ reason, references: ['ref-1'] }).success).toBe(true);
  });

  it('rejects a lead with a free reason, extra members or no reference, and a list past its bound', () => {
    expect(agentRunLeadSchema.safeParse({ reason: 'the same person', references: ['ref-1'] }).success).toBe(false);
    expect(agentRunLeadSchema.safeParse({ reason: 'partly-read', references: ['ref-1'], title: 'x' }).success).toBe(false);
    expect(agentRunLeadSchema.safeParse({ reason: 'partly-read', references: [] }).success).toBe(false);
    expect(agentRunLeadsSchema.safeParse(Array.from({ length: AGENT_RUN_MAX_LEADS + 1 }, () => ({ reason: 'partly-read', references: ['ref-1'] }))).success).toBe(false);
  });
});
