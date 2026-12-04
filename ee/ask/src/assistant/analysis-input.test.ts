import { MAX_READ_REFS, type ElementRefs, type ExtensionRequest, type GraphEdge, type GraphNode, type GraphProperty, type SummaryReading } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { readAnalysisInput } from './analysis-input.js';
import type { ProjectionRoles } from './projection/roles.js';

interface Shape {
  readonly name: string;
  readonly party: string;
  readonly ident: string;
  readonly rel: string;
  readonly number: string;
}

const SHAPES: readonly Shape[] = [
  { name: 'first shape', party: 'node_a', ident: 'node_i', rel: 'USES', number: 'num' },
  { name: 'second shape', party: 'unit_p', ident: 'unit_i', rel: 'HOLDS', number: 'val' },
];

const SOURCE = 'src';
const LIMITS = { maxElements: 5000, maxEdges: 5000 };
const COUNT = (value: number) => ({ quality: 'exact' as const, value, scope: 'page' });
const entityKey = (type: string, id: string): string => JSON.stringify(['node', SOURCE, type, id]);

const prop = (key: string, value: unknown, masked = false): GraphProperty => ({ key, value, dataClass: 'text', masked });
const node = (type: string, id: string, properties: GraphProperty[] = []): GraphNode => ({
  ref: { sourceId: SOURCE, entityType: type, stableId: id },
  display: { title: id, type },
  properties,
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
const edge = (type: string, from: GraphNode, to: GraphNode, id: string): GraphEdge => ({
  ref: { sourceId: SOURCE, type, from: from.ref.entityType, to: to.ref.entityType, stableId: id },
  from: from.ref,
  to: to.ref,
  type,
  direction: 'from-to',
  semantics: 'stored',
  properties: [],
  evidenceRefs: [],
  qualityFlags: [],
});

const rolesOf = (s: Shape): ProjectionRoles => ({ actors: [s.party], identifiers: [{ entityType: s.ident, valueProperty: s.number }], relationships: [] });
const reading = (nodes: GraphNode[], edges: GraphEdge[] = [], extra: Partial<SummaryReading> = {}): SummaryReading => ({ nodes, edges, unresolved: 0, omitted: false, notRetrieved: COUNT(0), uncounted: 0, ...extra });

interface Rig {
  readonly request: ExtensionRequest;
  readonly asked: ElementRefs[];
}
function rigOf(answer: (refs: ElementRefs, call: number) => SummaryReading, member: 'readElements' | 'readSourceElements' | 'none' = 'readElements'): Rig {
  const asked: ElementRefs[] = [];
  const read = async (_scope: unknown, refs: ElementRefs): Promise<SummaryReading> => {
    asked.push(refs);
    return answer(refs, asked.length - 1);
  };
  const members = member === 'none' ? {} : { [member]: read };
  return { request: { principalId: 'p', principalRole: 'investigator', traceId: 't', signal: new AbortController().signal, ...members } as unknown as ExtensionRequest, asked };
}
const INVESTIGATION = { sourceId: SOURCE, investigationId: 'inv', mask: false };

describe.each(SHAPES)('the authorized input of an analysis, %s', (s) => {
  const entities = (count: number): string[] => Array.from({ length: count }, (_, index) => entityKey(s.party, `a${index}`));
  const answerNodes = (refs: ElementRefs): SummaryReading => reading(refs.entities.map((ref) => node(ref.entityType, ref.stableId)));

  it('fails when a key of the view is not one of the four forms the client writes, and reads nothing', async () => {
    const rig = rigOf(answerNodes);
    expect(await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: ['not a key'], roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'view-keys' });
    expect(await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: [JSON.stringify(['node', 'other-source', s.party, 'x'])], roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'view-keys' });
    expect(rig.asked).toHaveLength(0);
  });

  it('fails when the request has no reader, whichever the scope', async () => {
    const none = rigOf(answerNodes, 'none');
    expect(await readAnalysisInput({ request: none.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'not-readable' });
    const wrong = rigOf(answerNodes, 'readSourceElements');
    expect(await readAnalysisInput({ request: wrong.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'not-readable' });
  });

  it('makes no call and says the input is empty when there is nothing to read', async () => {
    const rig = rigOf(answerNodes);
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: [], roles: rolesOf(s), limits: LIMITS });
    expect(result).toMatchObject({ status: 'empty', retrieval: { references: 0, reads: 0, nodes: 0, edges: 0 } });
    expect(rig.asked).toHaveLength(0);
  });

  it('stops at the ceiling: a call the turn may not make is not made, and what was not asked for is counted as unread', async () => {
    const rig = rigOf(answerNodes);
    const charge = vi.fn().mockReturnValueOnce(true).mockReturnValue(false);
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(250), roles: rolesOf(s), limits: LIMITS, charge });
    expect(rig.asked).toHaveLength(1);
    expect(result).toMatchObject({ status: 'ok', retrieval: { references: 250, reads: 1, nodes: 100, unread: 150, notRetrieved: { quality: 'lowerBound', value: 150, scope: 'not-retrieved' } } });
    const none = await readAnalysisInput({ request: rigOf(answerNodes).request, scope: INVESTIGATION, viewKeys: entities(10), roles: rolesOf(s), limits: LIMITS, charge: () => false });
    expect(none).toMatchObject({ status: 'empty', retrieval: { reads: 0, unread: 10 } });
  });

  it('stops when the turn is cancelled, and lets a cancel that happens during a read end the turn', async () => {
    const controller = new AbortController();
    controller.abort();
    const early = rigOf(answerNodes);
    expect(await readAnalysisInput({ request: early.request, scope: INVESTIGATION, viewKeys: entities(3), roles: rolesOf(s), limits: LIMITS, signal: controller.signal })).toMatchObject({ status: 'empty', retrieval: { reads: 0, unread: 3 } });
    const live = new AbortController();
    const rig = rigOf(() => {
      live.abort();
      throw new Error('stopped');
    });
    await expect(readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(3), roles: rolesOf(s), limits: LIMITS, signal: live.signal })).rejects.toThrow('stopped');
  });

  it('lets an audit failure and a refusal of the source reach the turn, and gives any other failure as unexpected', async () => {
    for (const code of ['AUDIT_UNAVAILABLE', 'NOT_FOUND']) {
      const rig = rigOf(() => {
        throw Object.assign(new Error('refused'), { code });
      });
      await expect(readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).rejects.toThrow('refused');
    }
    const broken = rigOf(() => {
      throw new Error('boom');
    });
    expect(await readAnalysisInput({ request: broken.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).toEqual({ status: 'failed', code: 'unexpected-error' });
  });

  it('refuses an input over the limit of the runner, with the counts, and builds nothing', async () => {
    const rig = rigOf(answerNodes);
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(5), roles: rolesOf(s), limits: { maxElements: 3, maxEdges: 10 } });
    expect(result).toMatchObject({ status: 'refused', code: 'limit-elements', counts: { maxElements: 3, maxEdges: 10 } });
  });

  it('reads the view and the earlier reads by reference in chunks of at most the limit of a read, each element once', async () => {
    const rig = rigOf(answerNodes);
    const recorded: ElementRefs = { entities: Array.from({ length: 60 }, (_, index) => ({ sourceId: SOURCE, entityType: s.party, stableId: `a${index + 90}` })), edges: [], aggregates: [], derived: [] };
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: entities(120), recorded, roles: rolesOf(s), limits: LIMITS });
    expect(rig.asked.map((chunk) => chunk.entities.length)).toEqual([MAX_READ_REFS, 50]);
    expect(rig.asked.every((chunk) => chunk.entities.length <= MAX_READ_REFS)).toBe(true);
    expect(new Set(rig.asked.flatMap((chunk) => chunk.entities.map((ref) => ref.stableId))).size).toBe(150);
    expect(result).toMatchObject({ status: 'ok', retrieval: { references: 150, reads: 2, nodes: 150, edges: 0 } });
  });

  it('keeps a masked value masked, and builds the projection from what the gate returned only', async () => {
    const withIdentifier = (refs: ElementRefs): SummaryReading =>
      reading(refs.entities.map((ref) => node(ref.entityType, ref.stableId, ref.entityType === s.ident ? [prop(s.number, null, true)] : [])));
    const rig = rigOf(withIdentifier);
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: [entityKey(s.party, 'a1'), entityKey(s.ident, 'i1')], roles: rolesOf(s), limits: LIMITS });
    if (result.status !== 'ok') throw new Error('not ok');
    expect(result.report.maskedValues.reduce((total, entry) => total + ('value' in entry.count ? entry.count.value : 0), 0)).toBe(1);
    expect(JSON.stringify(result.projection)).not.toContain('"text"');
  });

  it('sums what the reads did not retrieve, as weak as the weakest, and counts what did not resolve and what the person may not export', async () => {
    const answers = [reading([node(s.party, 'a1')], [], { notRetrieved: COUNT(2), uncounted: 1, unresolved: 3 }), reading([node(s.party, 'a2')], [], { notRetrieved: COUNT(3), uncounted: 2, omitted: true })];
    const rig = rigOf((_refs, call) => answers[call] ?? reading([]));
    const keys = [...Array.from({ length: MAX_READ_REFS }, (_, index) => entityKey(s.party, `z${index}`)), entityKey(s.party, 'last')];
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: keys, roles: rolesOf(s), limits: LIMITS });
    expect(result).toMatchObject({ retrieval: { notRetrieved: { quality: 'exact', value: 5 }, uncounted: 3, unresolved: 3, leftOutForExport: true } });
    const unknown = rigOf(() => reading([node(s.party, 'a1')], [], { notRetrieved: { quality: 'unknown', scope: 'page' } }));
    expect(await readAnalysisInput({ request: unknown.request, scope: INVESTIGATION, viewKeys: entities(1), roles: rolesOf(s), limits: LIMITS })).toMatchObject({ retrieval: { notRetrieved: { quality: 'unknown' } } });
  });

  it('reads a source with no investigation through the source reader', async () => {
    const rig = rigOf(answerNodes, 'readSourceElements');
    const result = await readAnalysisInput({ request: rig.request, scope: { sourceId: SOURCE, mask: true }, viewKeys: entities(2), roles: rolesOf(s), limits: LIMITS });
    expect(result).toMatchObject({ status: 'ok', retrieval: { nodes: 2 } });
  });

  it('projects the relationships the gate returned, from the same read as the nodes', async () => {
    const a = node(s.party, 'a1');
    const i = node(s.ident, 'i1');
    const rig = rigOf(() => reading([a, i], [edge(s.rel, a, i, 'e1')]));
    const keys = [entityKey(s.party, 'a1'), entityKey(s.ident, 'i1')];
    const result = await readAnalysisInput({ request: rig.request, scope: INVESTIGATION, viewKeys: keys, roles: rolesOf(s), limits: LIMITS });
    expect(result).toMatchObject({ status: 'ok', retrieval: { nodes: 2, edges: 1 } });
  });
});
