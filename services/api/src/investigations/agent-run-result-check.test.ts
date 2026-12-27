import { entityViewKey, type AuditEvent, type AuditSink, type ExtensionRequest } from '@neburyx/contracts';
import { DEFAULT_RUN_LIMITS, createAgentRunResultRoute, createAgentRuns, createMemoryAgentRunStore, createRunRecordReader } from '@neburyx/ee-ask';
import { describe, expect, it } from 'vitest';
import { RequestCancelled } from '../errors.js';
import type { ReadRefsCall, ReadRefsService } from '../graph/read-refs-service.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import type { InvestigationService } from './investigation-service.js';
import type { SourceAccess } from './source-access.js';
import { createStoredCheck } from './stored-check.js';

const INVESTIGATION = '0192f000-0000-7000-8000-0000000000a1';
const ME = LOCAL_IDENTITY.principal.id;
const UNDER = 'investigator.g2.s0.m0';
const SCOPE = { status: 'ok' as const, scope: { sourceId: 'demo', mask: false, policyVersion: UNDER, mappingVersion: 'm1' } };

async function rig(named: number, options: { readonly read?: (call: ReadRefsCall, at: number) => Promise<void>; readonly timeoutMs?: number } = {}) {
  const store = createMemoryAgentRunStore();
  const delivered: AuditEvent[] = [];
  const sink = { record: async () => undefined } as unknown as AuditSink;
  const durable = () => ({ record: async (event: AuditEvent) => void delivered.push(event) });
  const references = Array.from({ length: named }, (_, at) => entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: `W-${at}` }));
  const agent = createAgentRuns({
    store,
    durable: () => sink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve(SCOPE),
    createDispatch: () => ({ run: async () => ({ text: 'ok', stepId: 's1', outcome: 'ok' as const, entry: { tool: 't', kind: 'read' as const, coverage: [], cost: { reads: 1, pages: 0, rows: 2, timeMs: 0 }, references } }), counts: () => ({ steps: 1, rows: 2, reads: 1, reached: undefined }), takeFailedStep: () => undefined }),
    limits: DEFAULT_RUN_LIMITS,
    runEvents: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }),
  });
  const started = await agent.start({
    request: { principalId: ME, principalRole: 'investigator', previewOn: true, traceId: 't', audit: sink } as never,
    investigationId: INVESTIGATION,
    descriptor: { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }] },
    plan: async (run) => {
      await run.step('look', { callId: 'c', name: 'tool', args: {} } as never);
      return 'finished';
    },
  });
  if (!started.ok) throw new Error('start');
  await started.settled;

  const views: { readonly rate?: string }[] = [];
  const reads: ReadRefsCall[] = [];
  const investigations = { stored: () => Promise.resolve({ investigation: { sourceId: 'demo', sourceState: 'available' } }) } as unknown as Pick<InvestigationService, 'stored'>;
  const access = {
    requireView: (asked: { readonly rate?: string }) => {
      views.push(asked);
      return Promise.resolve({ policyVersion: UNDER, view: { restriction: { entityTypes: ['vault'], relationshipTypes: [] } }, masksValues: () => false });
    },
  } as unknown as SourceAccess;
  const readRefs: ReadRefsService = {
    read: async (call) => {
      reads.push(call);
      await options.read?.(call, reads.length);
      return { nodes: [], edges: [], missing: { entities: [], edges: [] } };
    },
  };
  const checkStored = createStoredCheck({ investigations, access, readRefs, ...(options.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }) })({ traceId: 't', principal: LOCAL_IDENTITY.principal });
  const route = createAgentRunResultRoute({ durable, readRecord: createRunRecordReader({ store, resolveScope: () => Promise.resolve(SCOPE), planVersion: 'plan.1' }), bounds: { hops: 2, windowsDays: [90] } });
  const request = {
    principalId: ME,
    principalRole: 'investigator',
    traceId: 't',
    params: { id: INVESTIGATION, runId: started.runId },
    investigation: { id: INVESTIGATION, sourceId: 'demo' },
    audit: sink,
    checkStored,
    sourceGranted: async () => true,
    hiddenTypes: () => ({ entityTypes: ['vault'], relationshipTypes: [] }),
  } as unknown as ExtensionRequest;
  return { call: () => route.handler(request), reads, delivered, admissions: () => views.filter((view) => view.rate === 'count').length };
}

describe('the result of a run through the check of stored copies, where a type is hidden', () => {
  it('reads a record of several chunks as one admitted request', async () => {
    const r = await rig(250);
    await r.call();
    expect(r.reads.map((read) => read.request.entities?.length)).toEqual([100, 100, 50]);
    expect(r.admissions()).toBe(1);
    expect(r.delivered).toHaveLength(1);
  });

  it('delivers nothing where the one deadline runs out on a later chunk', async () => {
    const r = await rig(250, { timeoutMs: 200, read: (call, at) => (at === 1 ? Promise.resolve() : new Promise<void>((_resolve, reject) => call.signal?.addEventListener('abort', () => reject(new RequestCancelled())))) });
    await expect(r.call()).rejects.toMatchObject({ code: 'QUERY_TIMEOUT' });
    expect(r.reads).toHaveLength(2);
    expect(r.admissions()).toBe(1);
    expect(r.delivered).toEqual([]);
  });

  it('refuses a record over the limits as a whole, with no read and no delivery', async () => {
    const r = await rig(301);
    await expect(r.call()).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'record-no-longer-valid' } });
    expect(r.reads).toEqual([]);
    expect(r.delivered).toEqual([]);
  });
});
