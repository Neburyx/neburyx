import type { AuditEvent, AuditSink } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createAgentRuns, type StartRequest } from './agent-run/lifecycle.js';
import { DEFAULT_RUN_LIMITS } from './agent-run/model.js';
import { createMemoryAgentRunStore } from './agent-run/run-store.js';
import { rowEvidence } from './agent-run/run-test-support.js';
import { resolveRecordScope } from './compose-agent.js';

const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';

/** What the application throws for a check that refuses: an error that carries its code. */
const refusal = (code: string) => Object.assign(new Error(code), { code });

const requestOf = (over: Partial<StartRequest> = {}): StartRequest =>
  ({
    investigation: { id: INVESTIGATION, sourceId: 'demo' },
    body: {},
    policyVersion: async () => 'p1',
    mappingVersion: () => 'm1',
    investigationReadable: async () => undefined,
    sourceReadable: async () => true,
    policyMasks: async () => false,
    ...over,
  }) as unknown as StartRequest;

const resolve = (over: Partial<StartRequest>) => resolveRecordScope(requestOf(over), INVESTIGATION, false);
const rejecting = (error: unknown) => () => Promise.reject(error);

describe('the scope of a run that cannot be had', () => {
  it('tells a fault from a decision about the person', async () => {
    const decided: Partial<StartRequest>[] = [
      { investigationReadable: rejecting(refusal('NOT_FOUND')) },
      { investigationReadable: rejecting(refusal('CONFLICT')) },
      { investigationReadable: rejecting(refusal('ACCESS_DENIED')) },
      { sourceReadable: async () => false },
      { policyVersion: rejecting(refusal('ACCESS_DENIED')) },
    ];
    for (const over of decided) expect(await resolve(over)).toEqual({ status: 'not-available' });
    const faulted: Partial<StartRequest>[] = [
      { investigationReadable: rejecting(new Error('connection lost')) },
      { investigationReadable: rejecting(refusal('INTERNAL_ERROR')) },
      { sourceReadable: rejecting(new Error('the policy threw')) },
      { policyVersion: rejecting(new Error('the policy threw')) },
    ];
    for (const over of faulted) expect(await resolve(over)).toEqual({ status: 'not-available', fault: true });
  });

  it.each([
    ['denied', 'a grant gone between the look at the source and the look at its version', { policyVersion: rejecting(refusal('ACCESS_DENIED')) }],
    ['failed', 'a policy that throws', { policyVersion: rejecting(refusal('INTERNAL_ERROR')) }],
  ])('records a refused start %s for %s', async (result, _, over) => {
    const queued: AuditEvent[] = [];
    const store = createMemoryAgentRunStore();
    const runs = createAgentRuns({ store, runEvents: rowEvidence(store), durable: () => ({ record: () => Promise.resolve() }) as unknown as AuditSink, queue: (event) => void queued.push(event), resolveScope: (request, investigationId) => resolveRecordScope(request, investigationId, false), createDispatch: () => { throw new Error('a refused start takes no step'); }, limits: DEFAULT_RUN_LIMITS, ownerId: 'owner-1' });
    const started = await runs.start({ request: { ...requestOf(over), principalId: 'u1', principalRole: 'investigator', previewOn: true, traceId: 't1' }, investigationId: INVESTIGATION, descriptor: { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }] }, plan: async () => 'finished' });
    expect(started.ok).toBe(false);
    expect(queued).toMatchObject([{ action: 'agent.run.refused', result }]);
  });
});
