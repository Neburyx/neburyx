import { RELATIONSHIP_COUNT_LABEL, type ExtensionRequest, type SummaryRequest } from '@neburyx/contracts';
import { createAuditedModelCall, promptRecordOf, type ModelProvider } from '@neburyx/ee-ai-runtime';
import { describe, expect, it } from 'vitest';
import { buildSummaryInstructions } from './instructions.js';
import { createMemorySummaryRunStore } from './run-store.js';
import { createCaseSummarizer } from './summarizer.js';
import { createSummaryRoute } from './summary-route.js';
import { inlineChecks } from '../testing/assistant-rig.js';

const settings = { model: 'm', timeoutMs: 60_000, totalTimeoutMs: 180_000, maxCalls: 1, maxElements: 300, maxOutputTokens: 4000, maxInputTokens: 100_000, retentionDays: 30 };
const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'widget', stableId });
const node = (stableId: string, title: string) => ({ ref: ref(stableId), display: { title, type: 'widget' }, properties: [{ key: 'colour', value: 'MARKVALUE', dataClass: 'text', masked: false }], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
const edge = (stableId: string, over: Record<string, unknown>) => ({ ref: { sourceId: 'demo', edgeType: 'LINKS', fromType: 'widget', toType: 'widget', stableId }, type: 'LINKS', from: ref('W-1'), to: ref('W-2'), semantics: 'stored', properties: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true }, ...over });

describe('what a case summary sends of the elements', () => {
  it('is their types, titles, IDs and properties, the ends, times, holding, member counts and deriving rule of relationships, how many could not be read, the instructions and the typology', async () => {
    const requests: string[] = [];
    const provider: ModelProvider = { complete: async (request) => (requests.push(JSON.stringify(request)), { status: 'ok', text: '{"sentences":[]}', usage: { kind: 'unknown' }, model: 'm', prompt: promptRecordOf(request) }) };
    const model = createAuditedModelCall({ provider, configuration: { model: 'm' }, sink: { record: async () => undefined } });
    const store = createMemorySummaryRunStore();
    const caseSummarizer = createCaseSummarizer({ checks: inlineChecks(), settings, instructions: buildSummaryInstructions('MARKINSTRUCTIONS', 'MARKTYPOLOGY'), model: () => model, audit: () => ({ record: async () => undefined }), tokenKeys: () => ({ current: { kid: 'abcd1234', bytes: Buffer.alloc(32, 7) } }), runs: () => store, availability: () => ({ available: true }) });
    const body: SummaryRequest = { investigationId: '0192f000-0000-7000-8000-000000000042', sourceId: 'demo', entities: [ref('W-1'), ref('W-2')], edges: [], aggregates: [], derived: [] };
    const edges = [
      edge('L-1', { observedAt: '2026-03-01', validFrom: '2026-01-01', validTo: '2026-02-01' }),
      edge('L-2', { semantics: 'aggregate', memberCount: { quality: 'exact', value: 7, scope: 'test' } }),
      edge('L-3', { semantics: 'derived', derivation: { ruleId: 'MARKRULE', ruleVersion: 3, supportingEdgeRefs: [] } }),
    ];
    const request = {
      policyVersion: () => Promise.resolve('none'),
      principalId: '01939999-0000-7000-8000-0000000000aa',
      principalRole: 'investigator',
      previewOn: true,
      traceId: 'tr-1',
      audit: { record: async () => undefined },
      caseSummarizer,
      signal: new AbortController().signal,
      readElements: async () => ({ nodes: [node('W-1', 'MARKTITLE'), node('W-2', 'Other')], edges, unresolved: 2, omitted: false, notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0, readUnder: { policyVersion: 'none' } }),
      body,
    } as unknown as ExtensionRequest;
    await createSummaryRoute().handler(request);
    const sent = (JSON.parse(requests[0] ?? '{}') as { instructions: string; values: string });
    for (const part of ['MARKINSTRUCTIONS', 'MARKTYPOLOGY']) expect(sent.instructions, part).toContain(part);
    for (const part of ['"widget"', 'title: "MARKTITLE"', 'id: "W-1"', 'colour: "MARKVALUE"', '"LINKS" | n1 -> n2 | stored', 'observed at "2026-03-01"', 'valid "2026-01-01" to "2026-02-01"', 'aggregate', `${RELATIONSHIP_COUNT_LABEL}: 7 (exact)`, 'derived by rule "MARKRULE" version 3', '2 references could not be read.']) expect(sent.values, part).toContain(part);
  });
});
