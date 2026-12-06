import { describe, expect, it } from 'vitest';
import { agentRunAuditDetailSchema } from './audit.js';
import { agentRunCancelRequestSchema, agentRunCancelResponseSchema, agentRunStatusParamsSchema, agentRunStatusResponseSchema } from './agent-runs.js';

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
