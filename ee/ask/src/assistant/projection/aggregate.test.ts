import { createAlgorithmRegistry, createAnalysisRunner, fanInOutWindowed } from '@neburyx-kit/graph-analysis';
import { AGGREGATE_MEMBERS_SCOPE, type GraphEdge, type GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { buildProjection } from './build.js';
import { EDGE_ROLE, NO_ROLES } from './roles.js';

const SHAPES = [
  { name: 'first shape', party: 'node_a', other: 'node_b', rel: 'TOUCHES' },
  { name: 'second shape', party: 'unit_p', other: 'unit_q', rel: 'NEARS' },
] as const;

const SOURCE = 'src';
const LIMITS = { maxElements: 1000, maxEdges: 1000 };
const READ = { scope: 'input' as const, notRetrieved: { quality: 'unknown' as const, scope: 'not-retrieved' }, uncounted: 0 };
const node = (entityType: string, stableId: string): GraphNode => ({
  ref: { sourceId: SOURCE, entityType, stableId },
  display: { title: stableId, type: entityType },
  properties: [],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
const aggregate = (type: string, from: GraphNode, to: GraphNode, memberCount: NonNullable<GraphEdge['memberCount']>, extra: Partial<GraphEdge> = {}): GraphEdge => ({
  ref: { sourceId: SOURCE, aggregate: { type, from: from.ref, to: to.ref } },
  memberCount,
  from: from.ref,
  to: to.ref,
  type,
  direction: 'from-to',
  semantics: 'stored',
  properties: [],
  evidenceRefs: [],
  qualityFlags: [],
  ...extra,
});

describe.each(SHAPES)('an aggregate in the projection, $name', (s) => {
  const a = node(s.party, 'A');
  const b = node(s.other, 'B');
  const project = (edges: GraphEdge[]) => {
    const outcome = buildProjection({ sourceId: SOURCE }, { nodes: [a, b], edges, roles: NO_ROLES, read: READ, limits: LIMITS });
    if (outcome.status !== 'ok') throw new Error('expected a projection');
    return outcome;
  };

  it.each([
    ['exact', { quality: 'exact', value: 7, scope: 'members' }],
    ['lowerBound', { quality: 'lowerBound', value: 7, scope: 'members' }],
    ['estimated', { quality: 'estimated', value: 7, scope: 'members', observedAt: '2026-01-02T03:04:05Z' }],
  ] as const)('keeps one aggregate with its %s count unchanged, no members and member data none', (_name, count) => {
    const { projection } = project([aggregate(s.rel, a, b, count, { observedFirst: '2026-01-01T00:00:00Z', observedLast: '2026-02-01T00:00:00Z' })]);
    expect(projection.edges).toHaveLength(1);
    expect(projection.edges[0]).toMatchObject({ ref: { form: 'aggregate', type: s.rel, from: a.ref, to: b.ref }, memberCount: count, memberData: 'none', observedFirst: '2026-01-01T00:00:00Z', observedLast: '2026-02-01T00:00:00Z' });
    expect(projection.edges[0]).not.toHaveProperty('members');
    expect((projection.edges[0] as { amount?: unknown }).amount).toBeUndefined();
  });

  it.each([
    ['exact', { quality: 'exact', value: 7, scope: AGGREGATE_MEMBERS_SCOPE }],
    ['unknown', { quality: 'unknown', scope: AGGREGATE_MEMBERS_SCOPE }],
  ] as const)('builds the projection from an aggregate whose %s count carries the scope the gate gives it, in the scope of members the library reads', (_name, count) => {
    const { projection } = project([aggregate(s.rel, a, b, count), aggregate(s.rel, b, a, count)]);
    expect(projection.edges).toHaveLength(2);
    for (const edge of projection.edges) expect(edge && 'memberCount' in edge ? edge.memberCount.scope : undefined).toBe('members');
  });

  it('brings an aggregate with no member data to the windowed fan with its span and the link role of its value type, where it is counted by that span and never left out', async () => {
    const c = node(s.party, 'C');
    const valueRoles = { ...NO_ROLES, relationships: [{ type: s.rel, valueProperty: 'quantity', unit: { kind: 'text' as const, text: 'u' } }] };
    const outcome = buildProjection({ sourceId: SOURCE }, {
      nodes: [a, b, c],
      edges: [
        aggregate(s.rel, a, b, { quality: 'exact', value: 4, scope: 'members' }, { observedFirst: '2026-03-05T00:00:00Z', observedLast: '2026-03-20T00:00:00Z' }),
        aggregate(s.rel, c, b, { quality: 'exact', value: 9, scope: 'members' }, { observedFirst: '2026-01-01T00:00:00Z', observedLast: '2026-03-02T00:00:00Z' }),
      ],
      roles: valueRoles,
      read: READ,
      limits: LIMITS,
    });
    if (outcome.status !== 'ok') throw new Error('expected a projection');
    expect(outcome.projection.edges.map((edge) => edge.role)).toEqual([EDGE_ROLE, EDGE_ROLE]);
    const runner = createAnalysisRunner({ registry: createAlgorithmRegistry([fanInOutWindowed]) });
    const run = (windowStart: string, windowEnd: string) => runner.run({ algorithm: 'fan_in_out_windowed', version: '1.1.0', settings: { minLinks: 1, direction: 'in', linkRole: EDGE_ROLE, windowStart, windowEnd }, projection: outcome.projection });
    const inside = await run('2026-03-01T00:00:00Z', '2026-03-31T23:59:59Z');
    expect(inside.completion).toEqual({ status: 'complete' });
    expect(inside.findings[0]?.counts).toEqual([
      { name: 'links', count: { quality: 'lowerBound', value: 5, scope: 'members' } },
      { name: 'counterparts', count: { quality: 'exact', value: 2, scope: 'input' } },
    ]);
    expect(inside.findings[0]?.payload['counterparts']).toEqual([a.ref, c.ref]);
    const before = await run('2025-01-01T00:00:00Z', '2025-12-31T23:59:59Z');
    expect(before.completion).toEqual({ status: 'complete' });
    expect(before.findings).toEqual([]);
  });

  it('gives an aggregate no link role when its type has no value role', () => {
    const { projection } = project([aggregate(s.rel, a, b, { quality: 'exact', value: 2, scope: 'members' })]);
    expect(projection.edges[0]).not.toHaveProperty('role');
  });

  it('keeps an unknown count unknown with no value, and never turns it into a number', () => {
    const { projection, report } = project([aggregate(s.rel, a, b, { quality: 'unknown', scope: 'members' })]);
    const edge = projection.edges[0];
    expect(edge && 'memberCount' in edge ? edge.memberCount : undefined).toEqual({ quality: 'unknown', scope: 'members' });
    expect(JSON.stringify(report)).not.toContain('"member');
  });

  it('drops an observed time that is not a UTC instant, and an estimate date that is not one', () => {
    const { projection } = project([aggregate(s.rel, a, b, { quality: 'estimated', value: 3, scope: 'members', observedAt: 'last tuesday' }, { observedFirst: '2026-01-01T00:00:00+02:00', observedLast: 'x' })]);
    const edge = projection.edges[0];
    expect(edge).not.toHaveProperty('observedFirst');
    expect(edge).not.toHaveProperty('observedLast');
    expect(edge && 'memberCount' in edge ? edge.memberCount : undefined).toEqual({ quality: 'estimated', value: 3, scope: 'members' });
  });

  it.each([
    ['a text that only starts like a date', '2026-01-02 junkZ', '2026-02-01T00:00:00Z'],
    ['an inverted first and last', '2026-03-01T00:00:00Z', '2026-02-01T00:00:00Z'],
  ])('leaves out the observed times of an aggregate with %s, and still builds the projection', (_name, first, last) => {
    const { projection } = project([aggregate(s.rel, a, b, { quality: 'exact', value: 2, scope: 'members' }, { observedFirst: first, observedLast: last })]);
    const edge = projection.edges[0];
    if (first.includes('junk')) {
      expect(edge).not.toHaveProperty('observedFirst');
      expect(edge).toHaveProperty('observedLast', last);
    } else {
      expect(edge).not.toHaveProperty('observedFirst');
      expect(edge).not.toHaveProperty('observedLast');
    }
  });

  it('counts an aggregate whose end was not returned, and holds no placeholder for it', () => {
    const far = node(s.other, 'Z');
    const { projection, report } = project([aggregate(s.rel, a, far, { quality: 'exact', value: 1, scope: 'members' })]);
    expect(projection.edges).toEqual([]);
    expect(report.edgesWithoutEnd).toEqual({ quality: 'exact', value: 1, scope: 'input' });
  });
});
