import type { GraphEdge, GraphNode, GraphProperty } from '@neburyx/contracts';
import { createAlgorithmRegistry, createAnalysisRunner, sharedIdentifiers, type CooperativeAlgorithm } from '@neburyx-kit/graph-analysis';
import { describe, expect, it, vi } from 'vitest';
import { buildProjection } from './build.js';
import type { ProjectionRoles } from './roles.js';

vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const SHAPES = [
  { name: 'first shape', party: 'node_a', ident: 'node_i', rel: 'USES', number: 'num' },
  { name: 'second shape', party: 'unit_p', ident: 'unit_i', rel: 'HOLDS', number: 'val' },
] as const;

const SOURCE = 'src';
const LIMITS = { maxElements: 1000, maxEdges: 1000 };
const READ = { scope: 'input' as const, notRetrieved: { quality: 'exact' as const, value: 0, scope: 'not-retrieved' }, uncounted: 0 };
const prop = (key: string, value: unknown, masked = false, dataClass: GraphProperty['dataClass'] = 'text'): GraphProperty => ({ key, value, dataClass, masked });
const node = (entityType: string, stableId: string, properties: GraphProperty[] = []): GraphNode => ({
  ref: { sourceId: SOURCE, entityType, stableId },
  display: { title: stableId, type: entityType },
  properties,
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
const base: Pick<GraphEdge, 'evidenceRefs' | 'qualityFlags' | 'properties' | 'direction' | 'semantics'> = { evidenceRefs: [], qualityFlags: [], properties: [], direction: 'from-to', semantics: 'stored' };
const stored = (type: string, from: GraphNode, to: GraphNode, stableId: string): GraphEdge => ({ ...base, ref: { sourceId: SOURCE, type, from: from.ref.entityType, to: to.ref.entityType, stableId }, from: from.ref, to: to.ref, type });
const aggregate = (type: string, from: GraphNode, to: GraphNode, memberCount: NonNullable<GraphEdge['memberCount']>): GraphEdge => ({ ...base, ref: { sourceId: SOURCE, aggregate: { type, from: from.ref, to: to.ref } }, memberCount, from: from.ref, to: to.ref, type });

const needsMembers: CooperativeAlgorithm = { kind: 'cooperative', name: 'needs_members', version: '1.0.0', settingsSchema: { type: 'object' }, needsMemberData: true, run: async () => ({ findings: [] }) };
const seen: unknown[] = [];
const usesAggregates: CooperativeAlgorithm = {
  kind: 'cooperative',
  name: 'uses_aggregates',
  version: '1.0.0',
  settingsSchema: { type: 'object' },
  run: async (input) => {
    seen.push(...input.edges.map((edge) => [edge.ref.form, edge.multiplicity]));
    return { findings: [] };
  },
};
const runner = createAnalysisRunner({ registry: createAlgorithmRegistry([sharedIdentifiers, needsMembers, usesAggregates]) });

describe.each(SHAPES)('the projection through the real runner, $name', (s) => {
  const roles: ProjectionRoles = { actors: [s.party], identifiers: [{ entityType: s.ident, valueProperty: s.number, valueClass: 'phone' }], relationships: [] };
  const project = (nodes: GraphNode[], edges: GraphEdge[]) => {
    const outcome = buildProjection({ sourceId: SOURCE }, { nodes, edges, roles, read: READ, limits: LIMITS });
    if (outcome.status !== 'ok') throw new Error('expected a projection');
    return outcome.projection;
  };
  const sharedRun = (projection: ReturnType<typeof project>) =>
    runner.run({ algorithm: 'shared_identifiers', version: '1.0.0', settings: { actorRole: 'actor', identifierRole: 'identifier', valueKey: 'identifier_value:class:phone' }, projection });

  const p1 = node(s.party, 'P1');
  const p2 = node(s.party, 'P2');
  const link = (actor: GraphNode, identifier: GraphNode, id: string) => stored(s.rel, actor, identifier, id);

  it('groups two identifiers of the same value under one key and cites their edges', async () => {
    const i1 = node(s.ident, 'I1', [prop(s.number, '555-0100')]);
    const i2 = node(s.ident, 'I2', [prop(s.number, '555-0100')]);
    const result = await sharedRun(project([p1, p2, i1, i2], [link(p1, i1, 'E1'), link(p2, i2, 'E2')]));
    expect(result.completion).toEqual({ status: 'complete' });
    expect(result.findings.some((finding) => JSON.stringify(finding.payload).includes('"value"'))).toBe(true);
  });

  it('never groups two masked values, nor two unavailable ones: each is skipped and counted', async () => {
    const m1 = node(s.ident, 'M1', [prop(s.number, 'x', true)]);
    const m2 = node(s.ident, 'M2', [prop(s.number, 'x', true)]);
    const u1 = node(s.ident, 'U1', [prop(s.number, undefined)]);
    const u2 = node(s.ident, 'U2', [prop(s.number, undefined)]);
    const result = await sharedRun(project([p1, p2, m1, m2, u1, u2], [link(p1, m1, 'E1'), link(p2, m2, 'E2'), link(p1, u1, 'E3'), link(p2, u2, 'E4')]));
    expect(result.findings.filter((finding) => JSON.stringify(finding.payload).includes('"basis":"value"'))).toEqual([]);
    expect(result.skipped.map((entry) => [entry.code, entry.count])).toEqual(expect.arrayContaining([['masked-value', { quality: 'exact', value: 2, scope: 'input' }], ['unavailable-value', { quality: 'exact', value: 2, scope: 'input' }]]));
  });

  it('leaves out and counts the aggregates for an algorithm that needs member data, and refuses when only aggregates are left', async () => {
    const i1 = node(s.ident, 'I1');
    const mixed = project([p1, p2, i1], [link(p1, i1, 'E1'), aggregate(s.rel, p2, i1, { quality: 'exact', value: 3, scope: 'members' })]);
    const partial = await runner.run({ algorithm: 'needs_members', version: '1.0.0', settings: {}, projection: mixed });
    expect(partial.completion).toEqual({ status: 'partial', notDone: [{ code: 'member-data-unavailable', count: { quality: 'exact', value: 1, scope: 'input' } }] });
    const onlyAggregates = project([p1, i1], [aggregate(s.rel, p1, i1, { quality: 'exact', value: 3, scope: 'members' })]);
    const refused = await runner.run({ algorithm: 'needs_members', version: '1.0.0', settings: {}, projection: onlyAggregates });
    expect(refused.completion).toEqual({ status: 'refused', code: 'member-data-unavailable' });
  });

  it('uses the aggregates as aggregates, with nothing left out, for an algorithm that needs no member data', async () => {
    seen.length = 0;
    const i1 = node(s.ident, 'I1');
    const projection = project([p1, i1], [aggregate(s.rel, p1, i1, { quality: 'lowerBound', value: 3, scope: 'members' })]);
    const result = await runner.run({ algorithm: 'uses_aggregates', version: '1.0.0', settings: {}, projection });
    expect(result.completion).toEqual({ status: 'complete' });
    expect(result.skipped).toEqual([]);
    expect(seen).toEqual([['aggregate', { quality: 'lowerBound', value: 3, scope: 'members' }]]);
  });
});
