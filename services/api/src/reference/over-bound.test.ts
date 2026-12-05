import { rmSync } from 'node:fs';
import { edgeRefSegmentOf, MAX_STABLE_ID_BYTES, sourceLinkSegmentOf, type ElementRef, type StoredEdgeRef } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { createLogger } from '../logger.js';
import { VALUE_BYTES_MINIMUM } from '../mapping/budgets.js';
import { parseMapping } from '../mapping/load.js';
import { memoryAppStore } from '../testing/app-store.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { gateRequest, TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { plainNode as relatedNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

/**
 * A stable ID longer than the fixed cap of the product (`MAX_STABLE_ID_BYTES`, whatever the source's `max_value_bytes`) is never given to a record the SOURCE returns on its own: the gate leaves such a record unreferenced
 * (normalize tests). An ID the CALLER supplies in the request is only echoed, and the request's own size bounds that, so a supported long reference (up to the contracts' 100,000 code units) is still looked up, opened and read exact.
 */
const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const ENTITIES = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', link: 'https://records.marker.test/w/{widgetId}' },
  { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId' },
  { type: 'person', label: 'Person', stable_id: 'idNo', pii: [{ property: 'idNo', class: 'text' }] },
];
const RELATIONSHIPS = [{ type: 'MADE_FROM', from: 'widget', to: 'gadget', stable_id: 'linkId', evidence: ['recordId'], evidence_link: 'https://records.marker.test/r/{recordId}' }];
const mappingOf = (extra: Record<string, unknown> = {}) => parseMapping(fileOf(baseSource({ id: 'demo', entities: ENTITIES, relationships: RELATIONSHIPS, ...extra })), 'neburyx.yaml');
const mapping = mappingOf();
const [source] = mapping.sources;
if (source === undefined) throw new Error('the mapping has no source');

const OVER = 'w'.repeat(MAX_STABLE_ID_BYTES + 1);
const AT = 'w'.repeat(MAX_STABLE_ID_BYTES);
// fewer characters than the cap, more bytes: the cap counts bytes
const OVER_IN_BYTES = '€'.repeat(Math.floor(MAX_STABLE_ID_BYTES / 3) + 1);
const AT_IN_BYTES = '€'.repeat(Math.floor(MAX_STABLE_ID_BYTES / 3));
// a UUID-like ID: over the lowest value bound, far within the cap
const UUID_LIKE = '123e4567-e89b-12d3-a456-426614174000';

const READS = new Set(['entity-load', 'entity-load-many', 'edge-load', 'edge-load-many']);
const widget = (id: string, elementId = '4:s:1') => plainNode(['Widget'], { widgetId: id }, elementId);
const edgeRow = (id: string) => {
  const from = relatedNode(['Widget'], { widgetId: 'W-1' }, '4:s:1');
  const to = relatedNode(['Gadget'], { gadgetId: 'GT-1' }, '4:s:2');
  return { r: plainRelationship('MADE_FROM', from, to, { linkId: id, recordId: 'R-1' }, '5:s:1'), a: from, b: to };
};
const refsOf = (call: ExecuteCall): { stableId: string }[] => (Array.isArray(call.parameters['refs']) ? (call.parameters['refs'] as { stableId: string }[]) : []);

/** The source holds every record it is asked for: a node or a relationship with the very ID of the request. */
function answer(call: ExecuteCall): ExecuteOutcome {
  const id = String(call.parameters['stableId']);
  switch (call.templateId) {
    case 'entity-load':
      return { status: 'rows', rows: [{ n: call.cypher.includes('`Person`') ? plainNode(['Person'], { idNo: id }) : widget(id) }] };
    case 'entity-load-many':
      return { status: 'rows', rows: refsOf(call).map((ref, index) => ({ i: index, n: widget(ref.stableId, `4:s:${index + 1}`), dup: false })) };
    case 'edge-load':
      return { status: 'rows', rows: [edgeRow(id)] };
    case 'edge-load-many':
      return { status: 'rows', rows: refsOf(call).map((ref, index) => ({ i: index, ...edgeRow(ref.stableId), dup: false })) };
    default:
      return { status: 'rows', rows: [] };
  }
}

async function started(model = mapping) {
  const [modelSource] = model.sources;
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(modelSource ?? failNoSource())), (call) => Promise.resolve(answer(call))));
  const parts = testSourceGate(model, { executor, referenceKeys: TEST_REFERENCE_KEYS });
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping: model, gate: parts.gate, referenceKeys: TEST_REFERENCE_KEYS });
  const reads = () => executor.calls.filter((call) => READS.has(call.templateId));
  const sent = () => JSON.stringify(reads().map((call) => call.parameters));
  return { app, gate: parts.gate, reads, sent };
}

const entityRef = (stableId: string, entityType = 'widget'): ElementRef => ({ sourceId: 'demo', entityType, stableId });
const edgeRef = (stableId: string): StoredEdgeRef => ({ sourceId: 'demo', type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId });

describe('a reference the caller supplies whose stable ID is over the identifier cap', () => {
  it.each([
    ['over the cap', OVER],
    ['over the cap in bytes, not in characters', OVER_IN_BYTES],
  ])('is answered by the lookup, by reference and by value, %s, with the ID exact (an echo of the request)', async (_name, id) => {
    const { app, reads } = await started();
    for (const payload of [{ sourceId: 'demo', ref: { entityType: 'widget', stableId: id } }, { sourceId: 'demo', value: { entityType: 'widget', value: id } }]) {
      const response = await app.inject({ method: 'POST', url: '/v1/entities/lookup', payload });
      expect(response.statusCode).toBe(200);
      expect(response.json().ref.stableId).toBe(id);
    }
    expect(reads().length).toBe(2);
    await app.close();
  });

  it('opens an investigation, and answers the relationship detail and a read of saved references, with the IDs exact', async () => {
    const { app } = await started();
    const opened = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: entityRef(OVER) } });
    expect(opened.statusCode).toBe(201);
    const edge = await app.inject({ method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(edgeRef(OVER)))}`, headers: { accept: 'application/json' } });
    expect(edge.statusCode).toBe(200);
    const payload = { sourceId: 'demo', entities: [entityRef(OVER), entityRef(OVER_IN_BYTES)], edges: [edgeRef(OVER)], aggregates: [], derived: [] };
    const saved = await app.inject({ method: 'POST', url: '/v1/graph/read-refs', payload });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().nodes.map((node: { ref: ElementRef }) => node.ref)).toEqual([entityRef(OVER), entityRef(OVER_IN_BYTES)]);
    expect(saved.json().edges.map((item: { ref: StoredEdgeRef }) => item.ref)).toEqual([edgeRef(OVER)]);
    expect(saved.json().missing).toEqual({ entities: [], edges: [] });
    await app.close();
  });

  it('is answered by the gate for a list of entities or of relationships that holds one', async () => {
    const { app, gate } = await started();
    const entities = await gate.run(gateRequest({ sourceId: 'demo', templateId: 'entity-load-many', params: { entityType: 'widget', refs: [entityRef(AT), entityRef(OVER)] }, limit: 2 }));
    expect(entities.items.length).toBe(2);
    await app.close();
  });
});

describe('a reference whose stable ID is at the identifier cap', () => {
  it('is answered by the lookup, an opened investigation and the relationship detail', async () => {
    const { app } = await started();
    const lookup = await app.inject({ method: 'POST', url: '/v1/entities/lookup', payload: { sourceId: 'demo', ref: { entityType: 'widget', stableId: AT } } });
    expect(lookup.statusCode).toBe(200);
    expect(lookup.json().ref.stableId).toBe(AT);
    const opened = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: entityRef(AT) } });
    expect(opened.statusCode).toBe(201);
    const edge = await app.inject({ method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(edgeRef(AT)))}` });
    expect(edge.statusCode).toBe(200);
    await app.close();
  });

  it('is answered, with its reference kept, at the lowest value bound, where it is over the bound', async () => {
    const { app } = await started(mappingOf({ budgets: { max_value_bytes: VALUE_BYTES_MINIMUM } }));
    expect(Buffer.byteLength(UUID_LIKE, 'utf8')).toBeGreaterThan(VALUE_BYTES_MINIMUM);
    const lookup = await app.inject({ method: 'POST', url: '/v1/entities/lookup', payload: { sourceId: 'demo', ref: { entityType: 'widget', stableId: UUID_LIKE } } });
    expect(lookup.statusCode).toBe(200);
    expect(lookup.json().ref.stableId).toBe(UUID_LIKE);
    const opened = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: entityRef(UUID_LIKE) } });
    expect(opened.statusCode).toBe(201);
    const saved = await app.inject({ method: 'POST', url: '/v1/graph/read-refs', payload: { sourceId: 'demo', entities: [entityRef(UUID_LIKE)], edges: [edgeRef(UUID_LIKE)], aggregates: [], derived: [] } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json().missing).toEqual({ entities: [], edges: [] });
    await app.close();
  });

  it('is never refused for a keyed type, whose reference is a token however long its value', async () => {
    const { app } = await started();
    const response = await app.inject({ method: 'POST', url: '/v1/entities/lookup', payload: { sourceId: 'demo', value: { entityType: 'person', value: OVER } } });
    expect(response.statusCode).toBe(200);
    expect(response.json().ref.stableId).not.toContain(OVER);
    await app.close();
  });
});

function failNoSource(): never {
  throw new Error('the mapping has no source');
}
