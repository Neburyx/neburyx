import { describe, expect, it } from 'vitest';
import { AGENT_RUN_ENDED_STATES, agentRunAuditDetailSchema, parseAuditDetail } from './audit.js';

const RUN_ID = '0192f000-0000-7000-8000-0000000000b1';
const started = { phase: 'started', runId: RUN_ID, planVersion: 'plan.1', limits: { reads: 40, timeMs: 60_000, steps: 12, rows: 2_000, references: 2_000 }, versions: { policy: 'p1', mapping: 'm1', mask: false } };
const closed = { phase: 'closed', runId: RUN_ID, state: 'cancelled', cause: 'cancelled-by-user', steps: 2, refusedSteps: 1, cost: { reads: 3, rows: 10, timeMs: 400, modelCalls: 0 } };

describe('the audit detail of an agent run', () => {
  it('takes a start, a close and a refused start', () => {
    expect(agentRunAuditDetailSchema.parse(started)).toEqual(started);
    expect(agentRunAuditDetailSchema.parse(closed)).toEqual(closed);
    expect(agentRunAuditDetailSchema.parse({ ...closed, unconfirmedSteps: 1 })).toEqual({ ...closed, unconfirmedSteps: 1 });
    expect(agentRunAuditDetailSchema.parse({ phase: 'refused', reason: 'already-running' })).toEqual({ phase: 'refused', reason: 'already-running' });
    expect(agentRunAuditDetailSchema.parse({ phase: 'unconfirmed', runId: RUN_ID })).toEqual({ phase: 'unconfirmed', runId: RUN_ID });
    expect(() => agentRunAuditDetailSchema.parse({ phase: 'unconfirmed', runId: RUN_ID, state: 'failed' })).toThrow();
    expect(parseAuditDetail({ run: started })).toEqual({ run: started });
  });

  it('refuses a field beyond the shape, a free text and a count that is not a count', () => {
    expect(() => agentRunAuditDetailSchema.parse({ ...started, title: 'x' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...started, planVersion: 'a plan with spaces' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...closed, steps: -1 })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...closed, unconfirmedSteps: -1 })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...closed, cost: { ...closed.cost, reads: 1.5 } })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...closed, runId: 'not-a-uuid' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ phase: 'refused', reason: 'some other reason' })).toThrow();
  });

  it('takes the schema reads of a closed run as an exact whole count or as unknown, and an event from before they were counted with none', () => {
    const counted = (schemaReads: unknown) => ({ ...closed, cost: { ...closed.cost, schemaReads } });
    expect(agentRunAuditDetailSchema.parse(counted({ quality: 'exact', value: 1 }))).toEqual(counted({ quality: 'exact', value: 1 }));
    expect(agentRunAuditDetailSchema.parse(counted({ quality: 'exact', value: 0 }))).toEqual(counted({ quality: 'exact', value: 0 }));
    expect(agentRunAuditDetailSchema.parse(counted({ quality: 'unknown' }))).toEqual(counted({ quality: 'unknown' }));
    expect(agentRunAuditDetailSchema.parse(closed)).toEqual(closed);
    for (const wrong of [{ quality: 'exact', value: -1 }, { quality: 'exact', value: 1.5 }, { quality: 'exact' }, { quality: 'unknown', value: 0 }, { quality: 'estimated', value: 1 }, { quality: 'lowerBound', value: 1 }, 1]) {
      expect(() => agentRunAuditDetailSchema.parse(counted(wrong))).toThrow();
    }
  });

  it('takes a decision and a refused decision with identifiers and closed lists only, and refuses anything more', () => {
    const decision = { phase: 'decision', runId: RUN_ID, waitId: '0192f000-0000-7000-8000-0000000000d1', stepKey: 'run-patterns', decision: 'confirm' };
    const refused = { phase: 'decision-refused', runId: RUN_ID, cause: 'binding' };
    expect(agentRunAuditDetailSchema.parse(decision)).toEqual(decision);
    expect(agentRunAuditDetailSchema.parse({ ...decision, decision: 'decline' })).toEqual({ ...decision, decision: 'decline' });
    expect(parseAuditDetail({ run: refused })).toEqual({ run: refused });
    for (const cause of ['access', 'binding', 'unavailable']) expect(agentRunAuditDetailSchema.parse({ ...refused, cause })).toEqual({ ...refused, cause });
    expect(() => agentRunAuditDetailSchema.parse({ ...decision, decision: 'skip' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...decision, waitId: 'not-a-uuid' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...decision, stepKey: 'Run Patterns' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...decision, label: 'Shared address' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...refused, cause: 'decided' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...refused, waitId: decision.waitId })).toThrow();
  });

  it('refuses a close whose cause does not fit its state', () => {
    expect(() => agentRunAuditDetailSchema.parse({ ...closed, state: 'failed' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...closed, state: 'limit-reached', cause: 'access-lost' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...closed, state: 'cancelled', cause: 'reads' })).toThrow();
    expect(agentRunAuditDetailSchema.parse({ ...closed, state: 'limit-reached', cause: 'time' })).toMatchObject({ cause: 'time' });
    expect(() => agentRunAuditDetailSchema.parse({ ...closed, state: 'finished' })).toThrow();
    expect(() => agentRunAuditDetailSchema.parse({ ...closed, cause: undefined })).toThrow();
    const { cause: _cause, ...none } = closed;
    expect(agentRunAuditDetailSchema.parse({ ...none, state: 'found-nothing' })).toMatchObject({ state: 'found-nothing' });
  });

  it('lists the ended states once', () => {
    expect(AGENT_RUN_ENDED_STATES).toEqual(['finished', 'found-nothing', 'cancelled', 'failed', 'limit-reached']);
  });
});
