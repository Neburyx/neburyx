import { rmSync } from 'node:fs';
import { edgeRefSegmentOf, sourceLinkSegmentOf, type ElementRef, type StoredEdgeRef } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { createLogger } from '../logger.js';
import { VALUE_BYTES_DEFAULT } from '../mapping/budgets.js';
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
 * A stable ID longer than the source's `max_value_bytes` can never be a reference of a type that is not keyed, since the gate gives such a record none. Every route that takes a reference from the client
 * refuses one, at the default bound, before anything is read: as `INVALID_REQUEST`, as a reference or a record too long for the product already is; a read of saved references lists it as missing and reads
 * the rest. Never an internal error.
 */
const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const ENTITIES = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', link: 'https://records.marker.test/w/{widgetId}' },
  { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId' },
  { type: 'person', label: 'Person', stable_id: 'idNo', pii: [{ property: 'idNo', class: 'text' }] },
];
const RELATIONSHIPS = [{ type: 'MADE_FROM', from: 'widget', to: 'gadget', stable_id: 'linkId', evidence: ['recordId'], evidence_link: 'https://records.marker.test/r/{recordId}' }];
const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: ENTITIES, relationships: RELATIONSHIPS })), 'neburyx.yaml');
const [source] = mapping.sources;
if (source === undefined) throw new Error('the mapping has no source');

const OVER = 'w'.repeat(VALUE_BYTES_DEFAULT + 1);
const AT = 'w'.repeat(VALUE_BYTES_DEFAULT);
// fewer characters than the bound, more bytes: the bound counts bytes
const OVER_IN_BYTES = 'é'.repeat(VALUE_BYTES_DEFAULT / 2 + 1);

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

async function started() {
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source ?? failNoSource())), (call) => Promise.resolve(answer(call))));
  const parts = testSourceGate(mapping, { executor, referenceKeys: TEST_REFERENCE_KEYS });
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, referenceKeys: TEST_REFERENCE_KEYS });
  const reads = () => executor.calls.filter((call) => READS.has(call.templateId));
  const sent = () => JSON.stringify(reads().map((call) => call.parameters));
  return { app, gate: parts.gate, reads, sent };
}

const entityRef = (stableId: string, entityType = 'widget'): ElementRef => ({ sourceId: 'demo', entityType, stableId });
const edgeRef = (stableId: string): StoredEdgeRef => ({ sourceId: 'demo', type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId });

describe('a reference whose stable ID is over the value bound', () => {
  it.each([
    ['over the bound', OVER],
    ['over the bound in bytes, not in characters', OVER_IN_BYTES],
  ])('is refused by the lookup, by reference and by value, %s, and nothing is read', async (_name, id) => {
    const { app, reads } = await started();
    for (const payload of [{ sourceId: 'demo', ref: { entityType: 'widget', stableId: id } }, { sourceId: 'demo', value: { entityType: 'widget', value: id } }]) {
      const response = await app.inject({ method: 'POST', url: '/v1/entities/lookup', payload });
      expect(response.statusCode).toBe(400);
      expect(response.json().error).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'stable-id-over-bound' } });
    }
    expect(reads()).toEqual([]);
    await app.close();
  });

  it('is refused when an investigation is opened on it, and nothing is read', async () => {
    const { app, reads } = await started();
    const response = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: entityRef(OVER) } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
    expect(reads()).toEqual([]);
    await app.close();
  });

  it('is refused by the relationship detail, and nothing is read', async () => {
    const { app, reads } = await started();
    const response = await app.inject({ method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(edgeRef(OVER)))}`, headers: { accept: 'application/json' } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
    expect(reads()).toEqual([]);
    await app.close();
  });

  it.each([
    ['an entity', sourceLinkSegmentOf({ form: 'entity', ref: entityRef(OVER) })],
    ['a relationship', edgeRefSegmentOf(edgeRef(OVER))],
  ])('opens no source link for %s, answered as the route answers a record too long, and nothing is read', async (name, segment) => {
    const { app, reads } = await started();
    const response = await app.inject({ method: 'GET', url: `/v1/source-links/${encodeURIComponent(segment)}${name === 'a relationship' ? '?record=R-1' : ''}`, headers: { accept: 'application/json' } });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
    expect(reads()).toEqual([]);
    await app.close();
  });

  it('is listed as missing by a read of saved references, which reads the others and never sends it', async () => {
    const { app, sent } = await started();
    const aggregate = { sourceId: 'demo', aggregate: { type: 'MADE_FROM', from: entityRef(OVER), to: entityRef('GT-1', 'gadget') } };
    const payload = { sourceId: 'demo', entities: [entityRef(OVER), entityRef(AT), entityRef(OVER_IN_BYTES)], edges: [edgeRef(OVER), edgeRef(AT)], aggregates: [aggregate], derived: [] };
    const response = await app.inject({ method: 'POST', url: '/v1/graph/read-refs', payload });
    expect(response.statusCode).toBe(200);
    const body = response.json();
    expect(body.nodes.map((node: { ref: ElementRef }) => node.ref)).toEqual([entityRef(AT)]);
    expect(body.edges.map((edge: { ref: StoredEdgeRef }) => edge.ref)).toEqual([edgeRef(AT)]);
    expect(body.missing).toEqual({ entities: [entityRef(OVER), entityRef(OVER_IN_BYTES)], edges: [edgeRef(OVER), aggregate] });
    expect(sent()).not.toContain(OVER);
    expect(sent()).not.toContain(OVER_IN_BYTES);
    await app.close();
  });
});

describe('the gate, for a read that names references in a list', () => {
  it.each([
    ['entities', { templateId: 'entity-load-many', params: { entityType: 'widget', refs: [entityRef(AT), entityRef(OVER)] }, limit: 2 }],
    ['relationships', { templateId: 'edge-load-many', params: { type: 'MADE_FROM', from: 'widget', to: 'gadget', refs: [{ stableId: AT }, { stableId: OVER }] }, limit: 2 }],
  ])('refuses a list of %s that holds one over the bound, before anything is read', async (_name, request) => {
    const { app, gate, reads } = await started();
    await expect(gate.run(gateRequest({ sourceId: 'demo', ...request }))).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'stable-id-over-bound' } });
    expect(reads()).toEqual([]);
    await app.close();
  });
});

describe('a reference whose stable ID is at the value bound', () => {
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
