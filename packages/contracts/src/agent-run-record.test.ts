import { describe, expect, it } from 'vitest';
import { AGENT_LEAD_NOT_DONE_CODES, AGENT_LEAD_REASONS, AGENT_RUN_MAX_LEADS, agentRunEntrySchema, agentRunLeadSchema, agentRunLeadsSchema } from './agent-run-record.js';
import { AGENT_PLAN_PATTERNS_MAX } from './agent-runs.js';
import { agentRunResultResponseSchema } from './agent-run-result.js';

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

describe('what a lead keeps of its finding (failure cases first)', () => {
  const lead = (finding: unknown) => agentRunLeadSchema.safeParse({ reason: 'repeated-structure', references: ['ref-1'], finding });
  const valid = { position: 2, partial: true, notDone: ['limit-steps', 'rapid-movement-deadline'], size: { quality: 'lowerBound', value: 30 } };

  it('refuses a pack word, a position past the plan\'s patterns, a code outside the closed list and an unlabelled or numbered unknown count', () => {
    expect(lead({ ...valid, label: 'Shared device' }).success).toBe(false);
    expect(lead({ ...valid, position: AGENT_PLAN_PATTERNS_MAX }).success).toBe(false);
    expect(lead({ ...valid, position: -1 }).success).toBe(false);
    expect(lead({ ...valid, notDone: ['a-free-code'] }).success).toBe(false);
    expect(lead({ ...valid, size: { value: 30 } }).success).toBe(false);
    expect(lead({ ...valid, size: { quality: 'unknown', value: 30 } }).success).toBe(false);
    expect(lead({ ...valid, notDone: Array.from({ length: 9 }, () => 'limit-steps') }).success).toBe(false);
  });

  it('is optional and value-free: a lead with none, one of an analysis with no position, and one of a pattern are read', () => {
    expect(agentRunLeadSchema.safeParse({ reason: 'shared-connection', references: ['ref-1'] }).success).toBe(true);
    expect(lead({ partial: false, notDone: [], size: { quality: 'exact', value: 3 } }).success).toBe(true);
    expect(lead(valid).success).toBe(true);
    expect(lead({ ...valid, size: { quality: 'unknown' } }).success).toBe(true);
  });

  it('holds every code of the closed list in the code form of a step\'s finding', () => {
    for (const code of AGENT_LEAD_NOT_DONE_CODES) expect(code).toMatch(/^[a-z][a-z0-9-]{0,47}$/);
  });
});

describe('the step key of an entry and the result of a run (failure cases first)', () => {
  const entry = { stepId: 'step-1', tool: 'a_tool', outcome: 'ok', coverage: ['exact'], cost: { reads: 1, pages: 1, rows: 1, timeMs: 1 }, references: ['ref-a'] };
  const lead = { rank: 1, reason: 'shared-connection', text: 'These elements share a connection: at least 1 element.', partial: false, notDone: [], count: { quality: 'lowerBound', value: 1 }, subject: 'ref-a', references: ['ref-a'] };
  const result = { runId: '0192f000-0000-7000-8000-0000000000c1', state: 'finished', planVersion: 'plan.1', partial: false, usage: { reads: { used: 1, limit: 40 } }, bounds: { hops: 2, windowsDays: [90] }, leads: [lead], steps: [], patterns: [] };

  it('refuses a step key that is not a plan key, and keeps an entry without one', () => {
    expect(agentRunEntrySchema.safeParse({ ...entry, stepKey: 'Not A Key' }).success).toBe(false);
    expect(agentRunEntrySchema.safeParse({ ...entry, stepKey: 'rank-and-group' }).success).toBe(true);
    expect(agentRunEntrySchema.safeParse(entry).success).toBe(true);
  });

  it('refuses a result with a value or title, a lead with no reference, an unknown reason, a running state, a count of leads not shown, or a step outcome naming its entry', () => {
    expect(agentRunResultResponseSchema.safeParse(result).success).toBe(true);
    expect(agentRunResultResponseSchema.safeParse({ ...result, leads: [{ ...lead, title: 'A title' }] }).success).toBe(false);
    expect(agentRunResultResponseSchema.safeParse({ ...result, leads: [{ ...lead, references: [] }] }).success).toBe(false);
    expect(agentRunResultResponseSchema.safeParse({ ...result, leads: [{ ...lead, reason: 'suspect' }] }).success).toBe(false);
    expect(agentRunResultResponseSchema.safeParse({ ...result, state: 'running' }).success).toBe(false);
    expect(agentRunResultResponseSchema.safeParse({ ...result, leadsNotShown: { quality: 'exact', value: 50 } }).success).toBe(false);
    expect(agentRunResultResponseSchema.safeParse({ ...result, steps: [{ key: 'look', producesLeads: false, state: 'done', outcomes: [{ code: 'pattern-called', position: 0, stepId: 'step-1' }], coverage: [] }] }).success).toBe(false);
    expect(agentRunResultResponseSchema.safeParse({ ...result, leads: Array.from({ length: 51 }, (_, at) => ({ ...lead, rank: at + 1 })) }).success).toBe(false);
  });
});
