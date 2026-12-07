import type { GraphEdge, GraphNode, GraphProperty } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { buildProjection } from './build.js';
import type { ProjectionRoles } from './roles.js';

const SHAPES = [
  { name: 'first shape', party: 'node_a', link: 'node_m', first: 'SENDS', second: 'RECEIVES', rel: 'TOUCHES', amount: 'qty' },
  { name: 'second shape', party: 'unit_p', link: 'unit_x', first: 'GIVES', second: 'TAKES', rel: 'NEARS', amount: 'sum' },
] as const;

const SOURCE = 'src';
type Read = Parameters<typeof buildProjection>[1]['read'];
const READ: Read = { scope: 'input', notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' }, uncounted: 0 };
const prop = (key: string, value: unknown, dataClass: GraphProperty['dataClass'] = 'text'): GraphProperty => ({ key, value, dataClass, masked: false });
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

describe.each(SHAPES)('the coverage, limits and report, $name', (s) => {
  const a = node(s.party, 'A');
  const b = node(s.party, 'B');
  const mid = node(s.link, 'T', [prop(s.amount, 5, 'number')]);
  const roles: ProjectionRoles = { actors: [s.party], identifiers: [], relationships: [], intermediaries: [{ entityType: s.link, firstLeg: s.first, secondLeg: s.second, valueProperty: s.amount, unit: { kind: 'text', text: 'XYZ' } }] };
  const run = (nodes: GraphNode[], edges: GraphEdge[], over: { read?: Read; limits?: { maxElements: number; maxEdges: number }; pageStopped?: boolean } = {}) =>
    buildProjection({ sourceId: SOURCE }, { nodes, edges, roles, read: over.read ?? READ, limits: over.limits ?? { maxElements: 1000, maxEdges: 1000 }, ...(over.pageStopped === undefined ? {} : { pageStopped: over.pageStopped }) });
  const ok = (outcome: ReturnType<typeof run>) => {
    if (outcome.status !== 'ok') throw new Error('expected a projection');
    return outcome;
  };

  it('counts a stored edge as 1, an aggregate as its member count, a link through an intermediary as its two legs, and an incomplete link as nothing', () => {
    const edges = [stored(s.rel, a, b, 'E1'), aggregate(s.rel, a, b, { quality: 'exact', value: 4, scope: 'members' }), stored(s.first, a, mid, 'L1'), stored(s.second, mid, b, 'L2')];
    expect(ok(run([a, b, mid], edges)).projection.coverage.retrieved).toEqual({ quality: 'exact', value: 7, scope: 'input' });
    const incomplete = ok(run([a, mid], [stored(s.first, a, mid, 'L1')]));
    expect(incomplete.projection.coverage.retrieved).toEqual({ quality: 'exact', value: 0, scope: 'input' });
  });

  it('gives the weakest quality of any part to the retrieved count, and unknown when a member count is unknown', () => {
    const lower = ok(run([a, b], [stored(s.rel, a, b, 'E1'), aggregate(s.rel, a, b, { quality: 'lowerBound', value: 4, scope: 'members' })]));
    expect(lower.projection.coverage.retrieved).toEqual({ quality: 'lowerBound', value: 5, scope: 'input' });
    const unknown = ok(run([a, b], [aggregate(s.rel, a, b, { quality: 'unknown', scope: 'members' })]));
    expect(unknown.projection.coverage.retrieved).toEqual({ quality: 'unknown', scope: 'input' });
  });

  it('holds the legs an incomplete link lacks in notRetrieved as a lower bound, and never turns an unknown remainder into a number', () => {
    const missing = ok(run([a, mid], [stored(s.first, a, mid, 'L1')], { read: { ...READ, notRetrieved: { quality: 'exact', value: 2, scope: 'not-retrieved' } } }));
    expect(missing.projection.coverage.notRetrieved).toEqual({ quality: 'lowerBound', value: 3, scope: 'not-retrieved' });
    const unknown = ok(run([a, mid], [stored(s.first, a, mid, 'L1')], { read: { ...READ, notRetrieved: { quality: 'unknown', scope: 'not-retrieved' } } }));
    expect(unknown.projection.coverage.notRetrieved).toEqual({ quality: 'unknown', scope: 'not-retrieved' });
    expect(ok(run([a, b], [stored(s.rel, a, b, 'E1')])).projection.coverage.notRetrieved).toEqual({ quality: 'exact', value: 0, scope: 'not-retrieved' });
  });

  it('keeps an estimated remainder estimated, with the missing legs added, and never calls it a lower bound', () => {
    const { projection } = ok(run([a, mid], [stored(s.first, a, mid, 'L1')], { read: { ...READ, notRetrieved: { quality: 'estimated', value: 2, scope: 'not-retrieved' } } }));
    expect(projection.coverage.notRetrieved).toEqual({ quality: 'estimated', value: 3, scope: 'not-retrieved' });
  });

  it('carries the scope of the reads and the uncounted entities', () => {
    const { projection } = ok(run([a, b], [stored(s.rel, a, b, 'E1')], { read: { scope: 'page', notRetrieved: READ.notRetrieved, uncounted: 3 } }));
    expect(projection.coverage).toMatchObject({ scope: 'page', retrieved: { scope: 'page' }, uncounted: 3 });
  });

  it('refuses a projection over the limits, with labelled counts, and does not cut it', () => {
    const edges = [stored(s.rel, a, b, 'E1'), stored(s.rel, b, a, 'E2')];
    expect(run([a, b], edges, { limits: { maxElements: 1, maxEdges: 10 } })).toEqual({
      status: 'refused',
      code: 'over-limit',
      counts: { nodes: { quality: 'exact', value: 2, scope: 'input' }, edges: { quality: 'exact', value: 2, scope: 'input' }, maxElements: 1, maxEdges: 10 },
    });
    expect(run([a, b], edges, { limits: { maxElements: 10, maxEdges: 1 } }).status).toBe('refused');
  });

  it('reports a limit it reached as reached, and a projection under its limits as not', () => {
    const edges = [stored(s.rel, a, b, 'E1')];
    expect(ok(run([a, b], edges, { limits: { maxElements: 2, maxEdges: 10 } })).report.limitReached).toBe(true);
    expect(ok(run([a, b], edges, { limits: { maxElements: 3, maxEdges: 10 } })).report.limitReached).toBe(false);
  });

  it('refuses a defective projection with no value in the outcome, and uses no repaired one', () => {
    const outcome = run([node(s.party, '')], []);
    expect(outcome).toEqual({ status: 'refused', code: 'unexpected-error', issues: [expect.objectContaining({ path: expect.stringMatching(/^nodes\.0\./) })] });
    expect(JSON.stringify(outcome)).not.toContain(s.party);
  });

  it('holds in the report no entity value, property value or question text', () => {
    const secret = node(s.party, 'S', [prop('field', 'SECRET-TEXT-VALUE')]);
    const outcome = ok(run([secret, a, mid], [stored(s.first, a, mid, 'L1')], { pageStopped: true }));
    const text = JSON.stringify(outcome.report);
    expect(text).not.toContain('SECRET-TEXT-VALUE');
    expect(text).not.toContain('"stableId"');
  });

  it('gives the same nodes, edges, counts and coverage for the same input in another order', () => {
    const nodes = [a, b, mid];
    const edges = [stored(s.rel, a, b, 'E1'), aggregate(s.rel, b, a, { quality: 'exact', value: 2, scope: 'members' }), stored(s.first, a, mid, 'L1'), stored(s.second, mid, b, 'L2')];
    const forward = ok(run(nodes, edges));
    const reversed = ok(run([...nodes].reverse(), [...edges].reverse()));
    expect(reversed).toEqual(forward);
  });
});
