import { rmSync } from 'node:fs';
import { agentRunStatusResponseSchema, type AuditSink, type ProfileExtension } from '@neburyx/contracts';
import { DEFAULT_RUN_LIMITS, createAgentRunStatusRoute, createAgentRuns, createMemoryAgentRunStore } from '@neburyx/ee-ask';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { initialDraftDocuments } from './draft.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const mapping = parseMapping(fileOf(baseSource({ id: 'demo', uri: 'neo4j+s://demo.example.test:7687', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [] })), 'neburyx.yaml');
const ME = LOCAL_IDENTITY.principal.id;
const at = new Date(Date.UTC(2026, 11, 5, 12)).toISOString();
const investigation = (id: string, ownerId = ME): InvestigationRow => ({ id, sourceId: 'demo', sourceIdentityHash: identityHashOf((mapping.sources[0] as (typeof mapping.sources)[number])), ownerId, title: 'Widget W-1', caseRef: null, startingEntityType: 'widget', startingStableId: 'W-1', status: 'open', createdAt: at, lastEditedAt: at, closedAt: null, archivedAt: null, version: 1 });
const MINE = '0192f000-0000-7000-8000-000000000001';
const NOT_MINE = '0192f000-0000-7000-8000-000000000002';
const GONE = '0192f000-0000-7000-8000-000000000003';

describe('the status route of a run, mounted in the application', () => {
  it('answers the owner and refuses every other way to ask with one identical not-found, and reads no source', async () => {
    const store = memoryAppStore();
    store.investigations.push(investigation(MINE), investigation(NOT_MINE, '0192f000-0000-7000-8000-0000000000aa'));
    for (const each of store.investigations) {
      const documents = initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' });
      store.drafts.push({ id: `0192f000-0000-7000-8000-0000000000d${store.drafts.length}`, version: 1, notes: null, basedOnViewId: null, layout: documents.layout, queryContext: documents.queryContext, mappingHash: 'h', investigationId: each.id });
    }
    const runs = createMemoryAgentRunStore();
    const sink = { record: async () => undefined } as unknown as AuditSink;
    const agent = createAgentRuns({
      store: runs,
      durable: () => sink,
      queue: () => undefined,
      resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'demo', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
      createDispatch: () => ({ run: async () => ({ text: 'ok', stepId: 's1', outcome: 'ok' as const }), counts: () => ({ steps: 1, rows: 2, reads: 1, reached: undefined }) }),
      limits: DEFAULT_RUN_LIMITS,
    });
    const started = await agent.start({
      request: { principalId: ME, principalRole: 'investigator', previewOn: true, traceId: 't', audit: sink } as never,
      investigationId: MINE,
      descriptor: { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }] },
      plan: async (run) => {
        await run.step('look', { callId: 'c', name: 'tool', args: {} } as never);
        return 'finished';
      },
    });
    if (!started.ok) throw new Error('start');
    await started.settled;
    const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [createAgentRunStatusRoute({ store: runs, currentBinding: () => ({ policyVersion: 'p1', mappingVersion: 'm1', mask: false }) })] }] };
    const executor = new TestExecutor();
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, gate: testSourceGate(mapping, { executor, referenceKeys: TEST_REFERENCE_KEYS }).gate, referenceKeys: TEST_REFERENCE_KEYS, extension, previewOn: true });
    const ask = (investigationId: string, runId: string) => app.inject({ url: `/v1/agent/investigations/${investigationId}/runs/${runId}` });
    const own = await ask(MINE, started.runId);
    expect(own.statusCode).toBe(200);
    expect(agentRunStatusResponseSchema.parse(own.json())).toMatchObject({ runId: started.runId, state: 'finished', partial: false });
    const refused = await Promise.all([ask(MINE, '0192f000-0000-7000-8000-00000000ffff'), ask(NOT_MINE, started.runId), ask(GONE, started.runId)]);
    for (const answer of refused) expect(answer.statusCode).toBe(404);
    expect((await ask(MINE, 'not-an-id')).statusCode).toBe(400);
    expect(new Set(refused.map((answer) => JSON.stringify((answer.json() as { error: { code: string; message: string } }).error).replace(/,?"traceId":"[^"]*"/, ''))).size).toBe(1);
    expect(executor.calls).toEqual([]);
    await app.close();
  });
});
