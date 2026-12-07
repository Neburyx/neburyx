import { parseAuditDetail, type AuditEvent, type AuditSink } from '@neburyx/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ELEMENT, hostRig, node, reading, SOURCE, INVESTIGATION } from '../../../assistant-agent/src/testing/host-rig.js';
import { createAgentRuns, type RunDispatchContext, type StartRequest } from './lifecycle.js';
import { DEFAULT_RUN_LIMITS, type PlanDescriptor } from './model.js';
import { createMemoryAgentRunStore } from './run-store.js';
import { rowEvidence } from './run-test-support.js';

const PERSON = '0192f000-0000-7000-8000-000000000001';
const DESCRIPTOR: PlanDescriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'dig', producesLeads: false }] };

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('a run outlives the HTTP request that started it', () => {
  it('takes a step after the request’s signal was aborted and its response sent: the read goes through the gate with the actor, investigation, source and mask bound at start, and its durable event is written', async () => {
    const http = new AbortController();
    const requestOf = { principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 'http-trace', signal: http.signal, audit: { record: () => undefined } } as unknown as StartRequest;
    const template = hostRig();
    const stepEvents: AuditEvent[] = [];
    const durableSink = { record: async (event: AuditEvent) => void stepEvents.push(event) } as unknown as AuditSink;
    const lifecycleEvents: AuditEvent[] = [];
    const seen: RunDispatchContext[] = [];
    let abortedAtStep: boolean | undefined;
    let release: () => void = () => undefined;
    const responseSent = new Promise<void>((resolve) => (release = resolve));
    const store0 = createMemoryAgentRunStore();
    const agent = createAgentRuns({
      store: store0,
      runEvents: rowEvidence(store0),
      durable: () => ({ record: async (event: AuditEvent) => void lifecycleEvents.push(event) }) as unknown as AuditSink,
      queue: () => undefined,
      resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: SOURCE, mask: true, policyVersion: 'p1', mappingVersion: 'm1' } }),
      createDispatch: (context) => {
        seen.push(context);
        const request = { ...template.request, principalId: context.request.principalId, principalRole: context.request.principalRole, traceId: context.request.traceId, signal: context.request.signal };
        const rig = hostRig({ reading: () => reading([node('a-1')]) }, { request, scope: { ...context.scope }, durable: () => durableSink, deadline: context.deadline, runCeilings: context.runCeilings, usage: context.usage });
        return { run: (call, control) => rig.dispatch.run(call, control), counts: () => rig.dispatch.counts(), takeFailedStep: () => rig.dispatch.takeFailedStep() };
      },
      limits: DEFAULT_RUN_LIMITS,
      ownerId: 'owner-a',
    });
    const started = await agent.start({
      request: requestOf,
      investigationId: INVESTIGATION,
      descriptor: DESCRIPTOR,
      plan: async (run) => {
        await responseSent;
        abortedAtStep = run.signal.aborted;
        const answer = await run.step('look', { callId: 'c1', name: 'get_elements', args: { entities: [ELEMENT], relationships: [] } });
        return answer.ok ? 'finished' : 'found-nothing';
      },
    });
    if (!started.ok) throw new Error(`start ${started.code}`);
    // the response is sent and the request ends: its signal aborts, then the run takes its step
    http.abort('request ended');
    expect(http.signal.aborted).toBe(true);
    release();
    await started.settled;
    await vi.advanceTimersByTimeAsync(0);

    expect(seen).toHaveLength(1);
    expect(abortedAtStep).toBe(false);
    expect(seen[0]?.request.signal).not.toBe(http.signal);
    expect(seen[0]?.request.principalId).toBe(PERSON);
    expect(seen[0]?.scope).toEqual({ sourceId: SOURCE, investigationId: INVESTIGATION, mask: true, patternListVersion: '' });
    expect(template.calls.readElements).toHaveLength(1);
    expect(template.calls.readElements[0]?.scope).toMatchObject({ investigationId: INVESTIGATION, sourceId: SOURCE, mask: true });
    expect(template.calls.checks).toEqual(['source', 'investigation']);
    expect(stepEvents).toHaveLength(1);
    expect(stepEvents[0]).toMatchObject({ actorId: PERSON, sourceId: SOURCE, investigationId: INVESTIGATION, action: 'assistant.turn.step' });
    expect(parseAuditDetail(stepEvents[0]?.detail).step).toMatchObject({ outcome: 'ok' });
    expect(lifecycleEvents.map((event) => event.action)).toEqual(['agent.run.started', 'agent.run.closed']);
  });

  it('ends the run only by its own Cancel or limits, never by the end of the request', async () => {
    const http = new AbortController();
    const store0 = createMemoryAgentRunStore();
    const agent = createAgentRuns({
      store: store0,
      runEvents: rowEvidence(store0),
      durable: () => ({ record: async () => undefined }) as unknown as AuditSink,
      queue: () => undefined,
      resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: SOURCE, mask: true, policyVersion: 'p1', mappingVersion: 'm1' } }),
      createDispatch: () => ({ run: () => Promise.reject(new Error('unused')), counts: () => ({ steps: 0, rows: 0, reads: 0, reached: undefined }), takeFailedStep: () => undefined }),
      limits: DEFAULT_RUN_LIMITS,
    });
    let abortedMidRun: boolean | undefined;
    const started = await agent.start({
      request: { principalId: PERSON, principalRole: 'investigator', previewOn: true, traceId: 't', signal: http.signal, audit: { record: () => undefined } } as unknown as StartRequest,
      investigationId: INVESTIGATION,
      descriptor: DESCRIPTOR,
      plan: async (run) => {
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        abortedMidRun = run.signal.aborted;
        return 'finished';
      },
    });
    if (!started.ok) throw new Error('start');
    http.abort('request ended');
    await vi.advanceTimersByTimeAsync(1_500);
    await started.settled;
    expect(abortedMidRun).toBe(false);
  });
});
