import type { GraphEdge, GraphNode, GraphProperty } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { buildProjection } from './build.js';
import { NO_ROLES, type ProjectionRoles } from './roles.js';

interface Shape {
  readonly name: string;
  readonly party: string;
  readonly ident: string;
  readonly otherIdent: string;
  readonly rel: string;
  readonly plainRel: string;
  readonly amount: string;
  readonly when: string;
  readonly code: string;
  readonly number: string;
}

const SHAPES: readonly Shape[] = [
  { name: 'first shape', party: 'node_a', ident: 'node_i', otherIdent: 'node_j', rel: 'MOVES', plainRel: 'USES', amount: 'qty', when: 'seenAt', code: 'unitCode', number: 'num' },
  { name: 'second shape', party: 'unit_p', ident: 'unit_i', otherIdent: 'unit_j', rel: 'SHIFTS', plainRel: 'HOLDS', amount: 'sum', when: 'atTime', code: 'cur', number: 'val' },
];

const SOURCE = 'src';
const LIMITS = { maxElements: 1000, maxEdges: 1000 };
const READ = { scope: 'input' as const, notRetrieved: { quality: 'unknown' as const, scope: 'not-retrieved' }, uncounted: 0 };

const prop = (key: string, value: unknown, dataClass: GraphProperty['dataClass'] = 'text', masked = false): GraphProperty => ({ key, value, dataClass, masked });
const node = (entityType: string, stableId: string, properties: GraphProperty[] = [], sourceId = SOURCE): GraphNode => ({
  ref: { sourceId, entityType, stableId },
  display: { title: stableId, type: entityType },
  properties,
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
});
const stored = (type: string, from: GraphNode, to: GraphNode, stableId: string, properties: GraphProperty[] = [], extra: Partial<GraphEdge> = {}): GraphEdge => ({
  ref: { sourceId: from.ref.sourceId, type, from: from.ref.entityType, to: to.ref.entityType, stableId },
  from: from.ref,
  to: to.ref,
  type,
  direction: 'from-to',
  semantics: 'stored',
  properties,
  evidenceRefs: [],
  qualityFlags: [],
  ...extra,
});

const rolesOf = (s: Shape, over: Partial<ProjectionRoles> = {}): ProjectionRoles => ({
  actors: [s.party],
  identifiers: [{ entityType: s.ident, valueProperty: s.number, valueClass: 'phone' }],
  relationships: [{ type: s.rel, valueProperty: s.amount, timeProperty: s.when, unit: { kind: 'property', property: s.code } }],
  ...over,
});

const project = (input: Partial<Parameters<typeof buildProjection>[1]> & { nodes: GraphNode[]; edges: GraphEdge[] }, roles: ProjectionRoles) => {
  const outcome = buildProjection({ sourceId: SOURCE }, { roles, read: READ, limits: LIMITS, ...input });
  if (outcome.status !== 'ok') throw new Error('expected a projection');
  return outcome;
};

describe.each(SHAPES)('the projection from the roles, $name', (s) => {
  const a = node(s.party, 'A');
  const i = node(s.ident, 'I', [prop(s.number, '555-0100', 'text')]);

  it('gives nodes their role, the identifier value under a scoped key, and a value edge its amount, time and role', () => {
    const edge = stored(s.rel, a, i, 'E1', [prop(s.amount, 12.5, 'number'), prop(s.when, '2026-01-02T03:04:05Z', 'dateTime'), prop(s.code, 'XYZ')]);
    const { projection } = project({ nodes: [a, i], edges: [edge] }, rolesOf(s));
    expect(projection.nodes.map((n) => [n.ref.entityType, n.role]).sort()).toEqual([[s.party, 'actor'], [s.ident, 'identifier']].sort());
    expect(projection.nodes.find((n) => n.ref.entityType === s.ident)?.values).toEqual([{ key: 'identifier_value:class:phone', state: 'present', dataClass: 'text', text: '555-0100' }]);
    expect(projection.edges[0]).toMatchObject({ role: 'value', direction: 'directed', amount: { value: '12.5', unit: 'XYZ' }, observedAt: '2026-01-02T03:04:05Z' });
  });

  it('takes a fixed unit, and the time of the edge when the mapping names no time property', () => {
    const edge = stored(s.rel, a, i, 'E1', [prop(s.amount, 3, 'number')], { observedAt: '2026-02-03T04:05:06Z' });
    const { projection } = project({ nodes: [a, i], edges: [edge] }, rolesOf(s, { relationships: [{ type: s.rel, valueProperty: s.amount, unit: { kind: 'text', text: 'ABC' } }] }));
    expect(projection.edges[0]).toMatchObject({ amount: { value: '3', unit: 'ABC' }, observedAt: '2026-02-03T04:05:06Z' });
  });

  it('with no roles projects nodes and edges with no role, amount or time, and guesses nothing from a name', () => {
    const edge = stored(s.rel, a, i, 'E1', [prop(s.amount, 12, 'number'), prop(s.when, '2026-01-02T03:04:05Z', 'dateTime')]);
    const { projection } = project({ nodes: [a, i], edges: [edge] }, NO_ROLES);
    expect(projection.nodes.every((n) => n.role === undefined)).toBe(true);
    expect(projection.edges[0]).not.toHaveProperty('role');
    expect((projection.edges[0] as { amount?: unknown }).amount).toBeUndefined();
    expect(projection.edges[0]).not.toHaveProperty('observedAt');
  });

  it('keeps a masked value masked and carries no text', () => {
    const masked = node(s.ident, 'M', [prop(s.number, 'secret-value', 'phone', true)]);
    const { projection, report } = project({ nodes: [a, masked], edges: [] }, rolesOf(s));
    expect(projection.nodes.find((n) => n.ref.stableId === 'M')?.values).toEqual([{ key: 'identifier_value:class:phone', state: 'masked' }]);
    expect(JSON.stringify(projection)).not.toContain('secret-value');
    expect(report.maskedValues).toEqual([{ key: 'identifier_value:class:phone', count: { quality: 'exact', value: 1, scope: 'input' } }]);
  });

  it.each<[string, unknown, GraphProperty['dataClass']]>([
    ['a number not in canonical form', '007', 'number'],
    ['a date that names no day', '2026-02-31', 'date'],
    ['a class with no counterpart', 'x', 'unknown'],
    ['a pii class on a present value', 'x', 'email'],
    ['an absent value', undefined, 'text'],
    ['text of a non-text value', 5, 'text'],
  ])('states %s as unavailable, with no text', (_name, value, dataClass) => {
    const n = node(s.party, 'U', [prop('field', value, dataClass)]);
    const { projection, report } = project({ nodes: [n], edges: [] }, rolesOf(s));
    expect(projection.nodes[0]?.values).toEqual([{ key: 'field', state: 'unavailable' }]);
    expect(report.unavailableValues).toEqual([{ key: 'field', count: { quality: 'exact', value: 1, scope: 'input' } }]);
  });

  it('omits an amount it cannot form, keeps the edge as a value edge, states the value as unavailable or masked, and counts the omission by key', () => {
    const negative = stored(s.rel, a, i, 'E1', [prop(s.amount, -4, 'number'), prop(s.code, 'XYZ')]);
    const maskedAmount = stored(s.rel, a, i, 'E2', [prop(s.amount, 9, 'number', true), prop(s.code, 'XYZ')]);
    const badUnit = stored(s.rel, a, i, 'E3', [prop(s.amount, 9, 'number'), prop(s.code, 'not a unit!')]);
    const { projection, report } = project({ nodes: [a, i], edges: [negative, maskedAmount, badUnit] }, rolesOf(s));
    expect(projection.edges.every((e) => e.amount === undefined && e.role === 'value')).toBe(true);
    const states = projection.edges.map((e) => e.values?.find((v) => v.key === s.amount)?.state).sort();
    expect(states).toEqual(['masked', 'unavailable', 'unavailable']);
    expect(JSON.stringify(projection.edges)).not.toContain('"-4"');
    expect(report.unavailableValues).toEqual([{ key: s.amount, count: { quality: 'exact', value: 2, scope: 'input' } }]);
    expect(report.maskedValues).toEqual([{ key: s.amount, count: { quality: 'exact', value: 1, scope: 'input' } }]);
    expect(report.omittedAmounts).toEqual([{ key: s.amount, count: { quality: 'exact', value: 3, scope: 'input' } }]);
    expect(report.omittedTimes).toEqual([{ key: s.when, count: { quality: 'exact', value: 3, scope: 'input' } }]);
  });

  it.each(['2026-01-02 junkZ', '2026-01-02Z', '2026-01-02T03:04:05', '2026-13-40T00:00:00Z'])('omits a time of the edge that is not a UTC instant (%s) and still builds the projection', (text) => {
    const edge = stored(s.plainRel, a, i, 'E1', [], { observedAt: text });
    const { projection } = project({ nodes: [a, i], edges: [edge] }, rolesOf(s));
    expect(projection.edges[0]).not.toHaveProperty('observedAt');
  });

  it('holds no placeholder for an element the gate did not return, and counts an edge whose end is missing, as a relationship not in the projection: never an exact coverage', () => {
    const far = node(s.ident, 'F');
    const edge = stored(s.plainRel, a, far, 'E1');
    const { projection, report } = project({ nodes: [a], edges: [edge], read: { ...READ, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' } } }, rolesOf(s));
    expect(projection.nodes).toHaveLength(1);
    expect(projection.edges).toEqual([]);
    expect(report.edgesWithoutEnd).toEqual({ quality: 'exact', value: 1, scope: 'input' });
    expect(projection.coverage.notRetrieved).toEqual({ quality: 'lowerBound', value: 1, scope: 'not-retrieved' });
  });

  it('says nothing is known of the relationships of entities read with none, never an exact nothing', () => {
    const { projection } = project({ nodes: [a, i], edges: [], read: { ...READ, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' } } }, rolesOf(s));
    expect(projection.coverage.notRetrieved).toEqual({ quality: 'unknown', scope: 'not-retrieved' });
  });

  it('leaves out and counts an element of another source, and counts derived edges as not projected', () => {
    const foreign = node(s.party, 'X', [], 'other');
    const derived: GraphEdge = { ...stored(s.rel, a, i, 'E2'), ref: { sourceId: SOURCE, derived: { ruleId: 'r', from: a.ref, to: i.ref } }, semantics: 'derived', derivation: { ruleId: 'r', ruleVersion: 1, supportingEdgeRefs: [] } };
    const { projection, report } = project({ nodes: [a, i, foreign], edges: [derived] }, rolesOf(s));
    expect(projection.nodes).toHaveLength(2);
    expect(report.elementsOfOtherSource.quality === 'exact' && report.elementsOfOtherSource.value).toBe(1);
    expect(report.notProjected.derived).toEqual({ quality: 'exact', value: 1, scope: 'input' });
  });

  it('scopes an identifier value by the mapping class, or by its own type when it has none, so the two never share a key', () => {
    const typed = node(s.otherIdent, 'T', [prop(s.number, '555-0100', 'text')]);
    const sameName = node('phone', 'N', [prop(s.number, '555-0100', 'text')]);
    const roles = rolesOf(s, { identifiers: [{ entityType: s.ident, valueProperty: s.number, valueClass: 'phone' }, { entityType: s.otherIdent, valueProperty: s.number }, { entityType: 'phone', valueProperty: s.number }] });
    const { projection, report } = project({ nodes: [i, typed, sameName], edges: [] }, roles);
    expect(projection.nodes.map((n) => n.values[0]?.key).sort()).toEqual(['identifier_value:class:phone', `identifier_value:type:${s.otherIdent}`, 'identifier_value:type:phone'].sort());
    expect(report.identifierKeys.map((entry) => [entry.key, entry.scope])).toEqual(
      [
        ['identifier_value:class:phone', 'class'],
        [`identifier_value:type:${s.otherIdent}`, 'type'],
        ['identifier_value:type:phone', 'type'],
      ].sort(([x], [y]) => (String(x) < String(y) ? -1 : 1)),
    );
  });

  it('groups two identifier types by one key exactly when the mapping gives them the same class', () => {
    const j = node(s.otherIdent, 'J', [prop(s.number, '555-0100', 'text')]);
    const { report } = project({ nodes: [i, j], edges: [] }, rolesOf(s, { identifiers: [{ entityType: s.ident, valueProperty: s.number, valueClass: 'phone' }, { entityType: s.otherIdent, valueProperty: s.number, valueClass: 'phone' }] }));
    expect(report.identifierKeys).toEqual([{ key: 'identifier_value:class:phone', scope: 'class', entityTypes: [s.ident, s.otherIdent].sort() }]);
  });

  it('reads the source only from the bound request, never from a forged field of the input', () => {
    const foreign = node(s.party, 'X', [], 'forged');
    const input = { nodes: [a, foreign], edges: [], roles: rolesOf(s), read: READ, limits: LIMITS, sourceId: 'forged', mask: false, actor: 'someone' };
    const outcome = buildProjection({ sourceId: SOURCE }, input);
    if (outcome.status !== 'ok') throw new Error('expected a projection');
    expect(outcome.projection.nodes.map((n) => n.ref.sourceId)).toEqual([SOURCE]);
  });

  it('refuses a projection the library does not accept, rather than cutting it', () => {
    const outcome = buildProjection({ sourceId: SOURCE }, { nodes: [node(s.party, '')], edges: [], roles: rolesOf(s), read: READ, limits: LIMITS });
    expect(outcome).toEqual({ status: 'refused', code: 'unexpected-error', issues: [expect.objectContaining({ path: expect.stringMatching(/^nodes\.0\./) })] });
    expect(JSON.stringify(outcome)).not.toContain(s.party);
  });
});
