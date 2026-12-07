import { describe, expect, it } from 'vitest';
import { agentRunAuditDetailSchema } from './audit.js';
import { AGENT_PLAN_PATTERNS_MAX, AGENT_RUN_SELECTION_MAX, AGENT_STEP_OUTCOME_CODES, AGENT_STEP_OUTCOMES_MAX, agentRunStepOutcomeSchema, agentRunStepSchema, agentRunCancelRequestSchema, agentRunCancelResponseSchema, agentRunStartParamsSchema, agentRunStartRequestSchema, agentRunStartResponseSchema, agentRunStatusParamsSchema, agentRunStatusResponseSchema } from './agent-runs.js';
import { entityViewKey } from './view-keys.js';

const ID = '0192f000-0000-7000-8000-000000000001';
const usage = { reads: { used: 1, limit: 40 }, timeMs: { used: 5, limit: 60000 }, steps: { used: 1, limit: 20 }, rows: { used: 3, limit: 2000 }, refusedSteps: 0, modelCalls: 0 };
const ok = { runId: ID, state: 'running', partial: false, elapsedMs: 5, usage, steps: [{ key: 'look', producesLeads: false, state: 'done', count: { value: 3, quality: 'exact' } }] };

describe('the status of an agent run', () => {
  it('accepts a status and rejects a state, a quality or a cause that is not named', () => {
    expect(agentRunStatusResponseSchema.safeParse(ok).success).toBe(true);
    expect(agentRunStatusResponseSchema.safeParse({ ...ok, state: 'denied' }).success).toBe(false);
    expect(agentRunStatusResponseSchema.safeParse({ ...ok, cause: 'denied' }).success).toBe(false);
    expect(agentRunStatusResponseSchema.safeParse({ ...ok, steps: [{ ...ok.steps[0], count: { value: 3, quality: 'about' } }] }).success).toBe(false);
    // a count of unknown quality has no number, and a figure never has the quality unknown
    expect(agentRunStatusResponseSchema.safeParse({ ...ok, steps: [{ ...ok.steps[0], count: { quality: 'unknown' } }] }).success).toBe(true);
    expect(agentRunStatusResponseSchema.safeParse({ ...ok, steps: [{ ...ok.steps[0], count: { value: 3, quality: 'unknown' } }] }).success).toBe(false);
    expect(agentRunStatusResponseSchema.safeParse({ ...ok, steps: [{ ...ok.steps[0], count: { quality: 'exact' } }] }).success).toBe(false);
  });

  it('takes the calls of a step that did not run, each a position, a reason of the closed list and an optional label, and refuses anything more', () => {
    const step = { key: 'run-patterns', producesLeads: false, state: 'done', notRun: [{ position: 0, reason: 'declined', label: 'Shared address' }, { position: 2, reason: 'confirmation-expired' }, { position: 3, reason: 'over-allowance' }] };
    expect(agentRunStatusResponseSchema.safeParse({ ...ok, steps: [step] }).success).toBe(true);
    for (const notRun of [[], [{ position: 0, reason: 'skipped' }], [{ position: AGENT_PLAN_PATTERNS_MAX, reason: 'declined' }], [{ reason: 'declined' }], [{ position: 0, reason: 'declined', label: '' }], [{ position: 0, reason: 'declined', label: 'x'.repeat(201) }], [{ position: 0, reason: 'declined', stepId: 's-1' }], Array.from({ length: AGENT_STEP_OUTCOMES_MAX + 1 }, () => ({ position: 0, reason: 'declined' }))]) {
      expect(agentRunStatusResponseSchema.safeParse({ ...ok, steps: [{ ...step, notRun }] }).success, JSON.stringify(notRun).slice(0, 80)).toBe(false);
    }
    // the stored step keeps its outcomes and has no such list
    expect(agentRunStepSchema.safeParse(step).success).toBe(false);
  });

  it('accepts only the causes a state can carry: none while in progress or with a result, one of its own after an end', () => {
    for (const [state, cause] of [['running', 'time'], ['waiting', 'restart'], ['finished', 'audit'], ['found-nothing', 'reads'], ['cancelled', 'reads'], ['failed', 'cancelled-by-user'], ['failed', undefined], ['limit-reached', 'audit'], ['limit-reached', undefined], ['cancelled', undefined]] as const) {
      expect(agentRunStatusResponseSchema.safeParse({ ...ok, state, ...(cause === undefined ? {} : { cause }) }).success, `${state} with ${cause}`).toBe(false);
    }
    for (const [state, cause] of [['running', undefined], ['waiting', undefined], ['finished', undefined], ['found-nothing', undefined], ['cancelled', 'access-lost'], ['failed', 'restart'], ['limit-reached', 'record-size']] as const) {
      expect(agentRunStatusResponseSchema.safeParse({ ...ok, state, ...(cause === undefined ? {} : { cause }) }).success, `${state} with ${cause}`).toBe(true);
    }
  });

  it('carries nothing beyond its members', () => {
    expect(agentRunStatusResponseSchema.safeParse({ ...ok, record: {} }).success).toBe(false);
    expect(agentRunStatusParamsSchema.safeParse({ id: ID, runId: ID, extra: 1 }).success).toBe(false);
    expect(agentRunStatusParamsSchema.safeParse({ id: ID, runId: 'not-an-id' }).success).toBe(false);
  });
});

describe('the cancel of an agent run', () => {
  it('takes an empty body only and answers one of three outcomes with a state', () => {
    expect(agentRunCancelRequestSchema.safeParse({}).success).toBe(true);
    expect(agentRunCancelRequestSchema.safeParse({ reason: 'x' }).success).toBe(false);
    for (const outcome of ['cancelled', 'cancelling', 'already-ended']) expect(agentRunCancelResponseSchema.safeParse({ runId: ID, outcome, state: 'cancelled' }).success).toBe(true);
    expect(agentRunCancelResponseSchema.safeParse({ runId: ID, outcome: 'denied', state: 'cancelled' }).success).toBe(false);
    expect(agentRunCancelResponseSchema.safeParse({ runId: ID, outcome: 'cancelled', state: 'cancelled', extra: 1 }).success).toBe(false);
  });
});

describe('the expiry event of an agent run', () => {
  it('holds the run ID and a reason of the closed list, or nothing but the failure of a removal', () => {
    for (const reason of ['cancelled', 'time-limit', 'restart', 'limit', 'failed', 'retention']) expect(agentRunAuditDetailSchema.safeParse({ phase: 'expired', runId: ID, reason }).success).toBe(true);
    expect(agentRunAuditDetailSchema.safeParse({ phase: 'expired', runId: ID, reason: 'because' }).success).toBe(false);
    expect(agentRunAuditDetailSchema.safeParse({ phase: 'expired', runId: ID, reason: 'retention', title: 'x' }).success).toBe(false);
    expect(agentRunAuditDetailSchema.safeParse({ phase: 'removal-failed' }).success).toBe(true);
    expect(agentRunAuditDetailSchema.safeParse({ phase: 'removal-failed', runId: ID }).success).toBe(false);
  });
});

describe('the start of an agent run', () => {
  const key = (id: string, sourceId = 'demo') => entityViewKey({ sourceId, entityType: 'widget', stableId: id });
  const stored = JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'W-1', 'P-1', 'L-1']);
  const aggregate = JSON.stringify(['edge', 'demo', 'aggregate', 'MADE_FROM', key('W-1'), key('W-2')]);
  const derived = JSON.stringify(['edge', 'demo', 'derived', 'rule-1', key('W-1'), key('W-2')]);

  it('takes the source, 1 to 25 keys of entities, stored and aggregated relationships of it, and the mask, and nothing else', () => {
    expect(agentRunStartRequestSchema.safeParse({ sourceId: 'demo', selection: [key('W-1'), stored, aggregate], mask: true }).success).toBe(true);
    expect(agentRunStartRequestSchema.safeParse({ sourceId: 'demo', selection: Array.from({ length: AGENT_RUN_SELECTION_MAX }, (_unused, index) => key(`W-${index}`)) }).success).toBe(true);
    for (const body of [
      { sourceId: 'demo', selection: [] },
      { sourceId: 'demo', selection: Array.from({ length: AGENT_RUN_SELECTION_MAX + 1 }, (_unused, index) => key(`W-${index}`)) },
      { sourceId: 'demo', selection: [key('W-1'), key('W-1')] },
      { sourceId: 'demo', selection: [key('W-1', 'other')] },
      { sourceId: 'demo', selection: [derived] },
      { sourceId: 'demo', selection: ['W-1'] },
      { sourceId: 'demo', selection: [key('W-1')], limits: { reads: 1 } },
      { sourceId: 'demo', selection: [key('W-1')], plan: 'mine' },
      { sourceId: 'demo', selection: [key('W-1')], prompt: 'look' },
      { sourceId: 'demo', selection: [key('W-1')], tool: 'get_elements' },
      { sourceId: '', selection: [key('W-1')] },
    ]) expect(agentRunStartRequestSchema.safeParse(body).success, JSON.stringify(body)).toBe(false);
  });

  it('names the investigation by a UUID and answers the run ID alone', () => {
    expect(agentRunStartParamsSchema.safeParse({ id: ID }).success).toBe(true);
    expect(agentRunStartParamsSchema.safeParse({ id: 'inv-1' }).success).toBe(false);
    expect(agentRunStartResponseSchema.safeParse({ runId: ID }).success).toBe(true);
    expect(agentRunStartResponseSchema.safeParse({ runId: ID, state: 'running' }).success).toBe(false);
  });
});

describe('the event of a start whose answer was not kept', () => {
  it('holds the run ID and the reason only', () => {
    expect(agentRunAuditDetailSchema.safeParse({ phase: 'answer-not-kept', runId: ID, reason: 'idempotency-save-failed' }).success).toBe(true);
    expect(agentRunAuditDetailSchema.safeParse({ phase: 'answer-not-kept', runId: ID, reason: 'idempotency-save-failed', key: 'agent-start-00000001' }).success).toBe(false);
    expect(agentRunAuditDetailSchema.safeParse({ phase: 'answer-not-kept', runId: ID, reason: 'other' }).success).toBe(false);
  });
});

describe('the outcomes of a step', () => {
  it('is the closed list of value-free codes', () => {
    expect(AGENT_STEP_OUTCOME_CODES).toEqual(['no-pattern-defined', 'not-offered', 'invalid-definition', 'no-anchor-parameter', 'no-anchor-in-read', 'pattern-called', 'over-plan-limit', 'not-mapped', 'result-not-used', 'widening-stopped-at-budget', 'dropped-no-citable-element', 'leads-not-shown', 'declined', 'confirmation-expired', 'cost-unknown', 'over-allowance', 'wait-not-held', 'nothing-to-widen-along', 'no-entity-to-widen-from', 'widened-to-none', 'widening-cut']);
    expect(2 * AGENT_PLAN_PATTERNS_MAX + 1).toBeLessThanOrEqual(AGENT_STEP_OUTCOMES_MAX);
  });

  it('takes a code with an optional position, step entry and labelled count, and refuses anything else', () => {
    for (const outcome of [{ code: 'not-offered', position: 0 }, { code: 'pattern-called', position: AGENT_PLAN_PATTERNS_MAX - 1, stepId: 'step-1' }, { code: 'over-plan-limit', count: { quality: 'exact', value: 3 } }, { code: 'cost-unknown', count: { quality: 'unknown' } }]) {
      expect(agentRunStepOutcomeSchema.safeParse(outcome).success).toBe(true);
    }
    for (const outcome of [{ code: 'other' }, { code: 'not-offered', position: -1 }, { code: 'not-offered', position: 0.5 }, { code: 'not-offered', position: AGENT_PLAN_PATTERNS_MAX }, { code: 'declined', stepId: '' }, { code: 'declined', count: { quality: 'unknown', value: 1 } }, { code: 'declined', label: 'a value' }]) {
      expect(agentRunStepOutcomeSchema.safeParse(outcome).success).toBe(false);
    }
  });

  it('are optional on a stored step, bounded, and never on the status route', () => {
    const step = { key: 'look', producesLeads: false, state: 'done' };
    expect(agentRunStepSchema.safeParse(step).success).toBe(true);
    expect(agentRunStepSchema.safeParse({ ...step, outcomes: [{ code: 'no-pattern-defined' }] }).success).toBe(true);
    expect(agentRunStepSchema.safeParse({ ...step, outcomes: Array.from({ length: AGENT_STEP_OUTCOMES_MAX + 1 }, () => ({ code: 'declined' })) }).success).toBe(false);
    expect(agentRunStatusResponseSchema.safeParse({ ...ok, steps: [{ ...step, outcomes: [{ code: 'no-pattern-defined' }] }] }).success).toBe(false);
  });
});
