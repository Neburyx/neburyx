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
/** The person is shown the same at the start of the run and when its result is read. */
const hiddenTypes = () => ({ entityTypes: ['vault'], relationshipTypes: [] });

async function rig(named: number, options: { readonly read?: (call: ReadRefsCall, at: number) => Promise<void>; readonly timeoutMs?: number; readonly mostReferences?: number } = {}) {
  const store = createMemoryAgentRunStore();
  const delivered: AuditEvent[] = [];
  const sink = { record: async () => undefined } as unknown as AuditSink;
  const durable = () => ({ record: async (event: AuditEvent) => void delivered.push(event) });
  const references = Array.from({ length: named }, (_, at) => entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: `W-${at}` }));
  // one step keeps at most this many, so a longer record is several steps of one run
  const steps = Array.from({ length: Math.ceil(named / 2_000) }, (_, at) => ({ key: `look${at}`, references: references.slice(at * 2_000, (at + 1) * 2_000) }));
  let dispatched = 0;
  const agent = createAgentRuns({
    store,
    durable: () => sink,
    queue: () => undefined,
    resolveScope: () => Promise.resolve(SCOPE),
    createDispatch: () => ({
      run: async () => {
        const at = dispatched++;
        return { text: 'ok', stepId: `s${at}`, outcome: 'ok' as const, entry: { tool: 't', kind: 'read' as const, coverage: [], cost: { reads: 1, pages: 0, rows: 2, timeMs: 0 }, references: steps[at]?.references ?? [] } };
      },
      counts: () => ({ steps: dispatched, rows: 2 * dispatched, reads: dispatched, reached: undefined }),
      takeFailedStep: () => undefined,
    }),
    limits: { ...DEFAULT_RUN_LIMITS, references: options.mostReferences ?? DEFAULT_RUN_LIMITS.references },
    runEvents: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }),
  });
  const started = await agent.start({
    request: { principalId: ME, principalRole: 'investigator', previewOn: true, traceId: 't', audit: sink, hiddenTypes } as never,
    investigationId: INVESTIGATION,
    descriptor: { version: 'plan.1', steps: steps.map(({ key }) => ({ key, producesLeads: false })) },
    plan: async (run) => {
      for (const { key } of steps) await run.step(key, { callId: key, name: 'tool', args: {} } as never);
      return 'finished';
    },
  });
  if (!started.ok) throw new Error('start');
  await started.settled;

  const views: { readonly rate?: string }[] = [];
  const reads: ReadRefsCall[] = [];
  const investigations = { stored: () => Promise.resolve({ investigation: { sourceId: 'demo', sourceState: 'available' } }) } as unknown as Pick<InvestigationService, 'stored'>;
  const access = {
    sourceVersion: () => Promise.resolve(UNDER),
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
    hiddenTypes,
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

  it.each([
    ['the most a run keeps by default', DEFAULT_RUN_LIMITS.references, undefined],
    ['the most a run set to keep more may keep', 2_500, 2_500],
  ])('reads %s as one admitted request', async (_label, named, mostReferences) => {
    const r = await rig(named, mostReferences === undefined ? {} : { mostReferences });
    await r.call();
    expect(r.reads.flatMap((read) => read.request.entities ?? [])).toHaveLength(named);
    expect(r.reads).toHaveLength(Math.ceil(named / 100));
    expect(r.admissions()).toBe(1);
    expect(r.delivered).toHaveLength(1);
  });
});
