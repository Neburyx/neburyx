import type { GraphEdge, GraphNode, GraphProperty } from '@neburyx/contracts';
import type { Coverage } from '@neburyx-kit/contracts';
import { describe, expect, it } from 'vitest';
import { buildProjection } from './build.js';
import type { ProjectionRoles } from './roles.js';

interface Shape {
  readonly name: string;
  readonly party: string;
  readonly link: string;
  readonly first: string;
  readonly second: string;
  readonly amount: string;
  readonly when: string;
  readonly code: string;
}

const SHAPES: readonly Shape[] = [
  { name: 'first shape', party: 'node_a', link: 'node_m', first: 'SENDS', second: 'RECEIVES', amount: 'qty', when: 'seenAt', code: 'unitCode' },
  { name: 'second shape', party: 'unit_p', link: 'unit_x', first: 'GIVES', second: 'TAKES', amount: 'sum', when: 'atTime', code: 'cur' },
];

const SOURCE = 'src';
const COVERAGE: Coverage = { scope: 'input', retrieved: { quality: 'exact', value: 2, scope: 'input' }, notRetrieved: { quality: 'unknown', scope: 'not-retrieved' }, uncounted: 0 };

const prop = (key: string, value: unknown, dataClass: GraphProperty['dataClass'] = 'text', masked = false): GraphProperty => ({ key, value, dataClass, masked });
const node = (entityType: string, stableId: string, properties: GraphProperty[] = []): GraphNode => ({
  ref: { sourceId: SOURCE, entityType, stableId },
  display: { title: stableId, type: entityType },
  properties,
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
const stored = (type: string, from: GraphNode, to: GraphNode, stableId: string): GraphEdge => ({
  ref: { sourceId: SOURCE, type, from: from.ref.entityType, to: to.ref.entityType, stableId },
  from: from.ref,
  to: to.ref,
  type,
  direction: 'from-to',
  semantics: 'stored',
  properties: [],
  evidenceRefs: [],
  qualityFlags: [],
});

const rolesOf = (s: Shape): ProjectionRoles => ({
  actors: [s.party],
  identifiers: [],
  relationships: [],
  intermediaries: [{ entityType: s.link, firstLeg: s.first, secondLeg: s.second, valueProperty: s.amount, timeProperty: s.when, unit: { kind: 'property', property: s.code } }],
});

const run = (s: Shape, nodes: GraphNode[], edges: GraphEdge[], over: { pageStopped?: boolean; roles?: ProjectionRoles } = {}) => {
  const outcome = buildProjection({ sourceId: SOURCE }, { nodes, edges, roles: over.roles ?? rolesOf(s), coverage: COVERAGE, ...(over.pageStopped === undefined ? {} : { pageStopped: over.pageStopped }) });
  if (outcome.status !== 'ok') throw new Error('expected a projection');
  return outcome;
};

describe.each(SHAPES)('an intermediary in the projection, $name', (s) => {
  const sender = node(s.party, 'S');
  const receiver = node(s.party, 'R');
  const full = node(s.link, 'T1', [prop(s.amount, 40, 'number'), prop(s.when, '2026-03-04T05:06:07Z', 'dateTime'), prop(s.code, 'XYZ')]);
  const inLeg = stored(s.first, sender, full, 'L1');
  const outLeg = stored(s.second, full, receiver, 'L2');

  it('links the two parties through one via edge with the amount, unit and time of the intermediary, and keeps its legs and itself out', () => {
    const { projection, report } = run(s, [sender, receiver, full], [inLeg, outLeg]);
    expect(projection.nodes.map((n) => n.ref.stableId).sort()).toEqual(['R', 'S']);
    expect(projection.edges).toHaveLength(1);
    expect(projection.edges[0]).toMatchObject({
      ref: { form: 'via', intermediary: full.ref, firstLeg: { stableId: 'L1' }, secondLeg: { stableId: 'L2' } },
      from: sender.ref,
      to: receiver.ref,
      role: 'value',
      direction: 'directed',
      amount: { value: '40', unit: 'XYZ' },
      observedAt: '2026-03-04T05:06:07Z',
    });
    expect(projection.incompleteLinks).toEqual([]);
    expect(report.skippedIntermediaries.incomplete).toEqual({ quality: 'exact', value: 0, scope: 'input' });
  });

  it('gives the same result whatever the order of the input, and shows an intermediary offered twice once', () => {
    const forward = run(s, [sender, receiver, full], [inLeg, outLeg]);
    const reversed = run(s, [full, full, receiver, sender], [outLeg, inLeg, inLeg]);
    expect(reversed.projection).toEqual(forward.projection);
  });

  it('lists an intermediary with one leg as incomplete with leg-missing, counts it, and keeps its read leg out', () => {
    const { projection, report } = run(s, [sender, full], [inLeg]);
    expect(projection.incompleteLinks).toEqual([{ intermediary: full.ref, reasons: ['leg-missing'] }]);
    expect(projection.edges).toEqual([]);
    expect(projection.nodes.map((n) => n.ref.stableId)).toEqual(['S']);
    expect(report.skippedIntermediaries.incomplete).toEqual({ quality: 'exact', value: 1, scope: 'input' });
  });

  it('gives page-partial and a count that is never exact when the page was stopped by its limit', () => {
    const { projection, report } = run(s, [sender, full], [inLeg], { pageStopped: true });
    expect(projection.incompleteLinks).toEqual([{ intermediary: full.ref, reasons: ['page-partial'] }]);
    expect(report.skippedIntermediaries.incomplete).toEqual({ quality: 'lowerBound', value: 1, scope: 'input' });
  });

  it('is incomplete when a leg\'s far end was not returned, never a link to a node that is not there', () => {
    const { projection } = run(s, [sender, full], [inLeg, outLeg]);
    expect(projection.edges).toEqual([]);
    expect(projection.incompleteLinks).toEqual([{ intermediary: full.ref, reasons: ['leg-missing'] }]);
  });

  it('never produces the reasons the gate gives no output for: leg-masked and leg-unauthorized', () => {
    const maskedFar = node(s.party, 'S', [prop('field', 'x', 'text', true)]);
    const outcomes = [run(s, [maskedFar, receiver, full], [inLeg, outLeg]), run(s, [sender, full], [inLeg]), run(s, [sender, full], [inLeg], { pageStopped: true })];
    for (const { projection } of outcomes) for (const link of projection.incompleteLinks) expect(link.reasons).not.toContain('leg-masked');
    for (const { projection } of outcomes) for (const link of projection.incompleteLinks) expect(link.reasons).not.toContain('leg-unauthorized');
  });

  it('treats two legs of one declared type as ambiguous: no link, not incomplete, nothing of it left in nodes or edges, counted', () => {
    const other = node(s.party, 'Q');
    const second = stored(s.first, other, full, 'L3');
    const { projection, report } = run(s, [sender, receiver, other, full], [inLeg, second, outLeg]);
    expect(projection.edges).toEqual([]);
    expect(projection.incompleteLinks).toEqual([]);
    expect(projection.nodes.map((n) => n.ref.entityType)).not.toContain(s.link);
    expect(report.skippedIntermediaries.ambiguous).toEqual({ quality: 'exact', value: 1, scope: 'input' });
    expect(report.skippedIntermediaries.ambiguousLegsLeftOut).toEqual({ quality: 'exact', value: 3, scope: 'input' });
    expect(run(s, [full, other, receiver, sender], [outLeg, second, inLeg]).projection).toEqual(projection);
  });

  it('keeps the link with no amount when the intermediary value is masked or unavailable, carries the value as such and counts it', () => {
    const masked = node(s.link, 'T2', [prop(s.amount, 40, 'number', true), prop(s.when, '2026-03-04T05:06:07Z', 'dateTime'), prop(s.code, 'XYZ')]);
    const unavailable = node(s.link, 'T3', [prop(s.amount, '007', 'number'), prop(s.when, '2026-03-04T05:06:07Z', 'dateTime'), prop(s.code, 'XYZ')]);
    const nodes = [sender, receiver, masked, unavailable];
    const edges = [masked, unavailable].flatMap((m, index) => [stored(s.first, sender, m, `A${index}`), stored(s.second, m, receiver, `B${index}`)]);
    const { projection, report } = run(s, nodes, edges);
    expect(projection.edges).toHaveLength(2);
    expect(projection.edges.every((edge) => edge.amount === undefined && edge.ref.form === 'via' && edge.role === 'value')).toBe(true);
    const states = projection.edges.flatMap((edge) => (edge.values ?? []).filter((value) => value.key === s.amount).map((value) => value.state)).sort();
    expect(states).toEqual(['masked', 'unavailable']);
    expect(report.maskedValues).toEqual([{ key: s.amount, count: { quality: 'exact', value: 1, scope: 'input' } }]);
    expect(report.unavailableValues).toEqual([{ key: s.amount, count: { quality: 'exact', value: 1, scope: 'input' } }]);
    expect(report.omittedAmounts).toEqual([{ key: s.amount, count: { quality: 'exact', value: 2, scope: 'input' } }]);
  });

  it('projects the same nodes and edges as ordinary ones when the mapping declares no intermediary, whatever their property names', () => {
    const { projection } = run(s, [sender, receiver, full], [inLeg, outLeg], { roles: { actors: [s.party], identifiers: [], relationships: [] } });
    expect(projection.nodes).toHaveLength(3);
    expect(projection.edges.map((edge) => edge.ref.form)).toEqual(['stored', 'stored']);
    expect(projection.edges.every((edge) => edge.amount === undefined && edge.role === undefined)).toBe(true);
    expect(projection.incompleteLinks).toEqual([]);
  });
});
