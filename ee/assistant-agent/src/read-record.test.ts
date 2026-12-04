import type { ElementRefs, GraphEdge, GraphNode } from '@neburyx/contracts';
import type { ToolResult } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { createReadRecord, refsOfCitations } from './read-record.js';
import { createEvidenceStore, getElementsOperation, getElementsTool } from './starter-get-elements.js';
import { SOURCE, hostRig, keysTool, reading } from './testing/host-rig.js';

const control = () => ({ stop: false, calls: 0, extra: 0, answerOnly: false, answered: false });
const empty = (): ElementRefs => ({ entities: [], edges: [], aggregates: [], derived: [] });
const NAMES = [
  { name: 'first shape', entity: 'node_a', rel: 'USES' },
  { name: 'second shape', entity: 'unit_p', rel: 'HOLDS' },
] as const;

const ok = (citations: unknown[]): ToolResult => ({ status: 'ok', output: {}, citations } as unknown as ToolResult);

describe.each(NAMES)('the read record, $name', (n) => {
  const entity = (id: string) => ({ sourceId: SOURCE, entityType: n.entity, stableId: id });
  const stored = (id: string) => ({ form: 'stored', sourceId: SOURCE, type: n.rel, from: n.entity, to: n.entity, stableId: id });

  it('names no reference for a result that is refused, failed or has no element citation, and none for a link through an intermediary', () => {
    expect(refsOfCitations({ status: 'refused', code: 'x' })).toEqual(empty());
    expect(refsOfCitations({ status: 'failed', code: 'x' })).toEqual(empty());
    expect(refsOfCitations(ok([{ kind: 'coverage', key: 'c1' }]))).toEqual(empty());
    const via = { form: 'via', sourceId: SOURCE, intermediary: entity('m'), firstLeg: stored('l1'), secondLeg: stored('l2') };
    expect(refsOfCitations(ok([{ kind: 'element', ref: via }]))).toEqual(empty());
  });

  it('turns the four forms of an element citation into the gate references of a read by references', () => {
    const aggregate = { form: 'aggregate', sourceId: SOURCE, type: n.rel, from: entity('a'), to: entity('b') };
    const derived = { form: 'derived', sourceId: SOURCE, ruleId: 'rule', ruleVersion: 2, from: entity('a'), to: entity('b'), supporting: [stored('s1')] };
    const refs = refsOfCitations(ok([{ kind: 'element', ref: entity('a') }, { kind: 'element', ref: stored('e1') }, { kind: 'element', ref: aggregate }, { kind: 'element', ref: derived }]));
    expect(refs).toEqual({
      entities: [entity('a')],
      edges: [{ sourceId: SOURCE, type: n.rel, from: n.entity, to: n.entity, stableId: 'e1' }],
      aggregates: [{ sourceId: SOURCE, aggregate: { type: n.rel, from: entity('a'), to: entity('b') } }],
      derived: [{ sourceId: SOURCE, derived: { ruleId: 'rule', from: entity('a'), to: entity('b') } }],
    });
  });

  it('keeps each reference once, and holds references only', () => {
    const record = createReadRecord();
    record.add({ ...empty(), entities: [entity('a'), entity('b')] });
    record.add({ ...empty(), entities: [entity('b'), entity('c')] });
    expect(record.refs().entities.map((ref) => ref.stableId)).toEqual(['a', 'b', 'c']);
    expect(JSON.stringify(record.refs())).not.toMatch(/properties|value/u);
  });

  it('is filled by the dispatch with the references of a registered read, and by nothing else', async () => {
    const record = createReadRecord();
    const store = createEvidenceStore(() => ({ record: async () => undefined }));
    const starter = getElementsTool({ sourceId: SOURCE, record: store.record });
    const node = (id: string): GraphNode => ({ ref: entity(id), display: { title: id, type: n.entity }, properties: [], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } });
    const edge = (id: string): GraphEdge => ({ ref: { sourceId: SOURCE, type: n.rel, from: n.entity, to: n.entity, stableId: id }, from: entity('a'), to: entity('b'), type: n.rel, direction: 'from-to', semantics: 'stored', properties: [], evidenceRefs: [], qualityFlags: [] });
    const made = hostRig({ reading: (refs) => reading(refs.entities.map((ref) => node(ref.stableId)), { edges: refs.edges.map((ref) => edge(ref.stableId)) }) }, { operations: [getElementsOperation()], record }, 'ok', starter);
    made.dispatch.addTool(keysTool());
    const call = (name: string, args: Record<string, unknown>) => made.dispatch.dispatch({ callId: 'c', name, args }, control());
    await call('get_elements', { entities: 'nothing' });
    expect(record.refs()).toEqual(empty());
    await call('get_elements', { entities: [entity('a'), entity('b')], relationships: [stored('e1')] });
    await call('count_keys', { keys: ['k'] });
    expect(record.refs().entities.map((ref) => ref.stableId)).toEqual(['a', 'b']);
    expect(record.refs().edges.map((ref) => ref.stableId)).toEqual(['e1']);
  });

  it('changes nothing for a dispatch given no record', async () => {
    const store = createEvidenceStore(() => ({ record: async () => undefined }));
    const starter = getElementsTool({ sourceId: SOURCE, record: store.record });
    const made = hostRig({}, { operations: [getElementsOperation()] }, 'ok', starter);
    expect(JSON.parse(await made.dispatch.dispatch({ callId: 'c', name: 'get_elements', args: { entities: [entity('a')], relationships: [] } }, control())).status).not.toBe('failed');
  });
});
