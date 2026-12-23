import { describe, expect, it } from 'vitest';
import { baseSource, fileOf } from '../testing/mapping.js';
import { MappingError } from './diagnostics.js';
import { parseMapping } from './load.js';
import { narrowSource } from './narrow.js';
import { actorEntityTypes, analysisRolesOf, identifierValueRoles, intermediaryRoles } from './roles.js';

interface Names {
  readonly party: string;
  readonly link: string;
  readonly ident: string;
  readonly first: string;
  readonly second: string;
}

const SHAPES: readonly (readonly [string, Names])[] = [
  ['first shape', { party: 'node_a', link: 'node_m', ident: 'node_i', first: 'SENDS', second: 'RECEIVES' }],
  ['second shape', { party: 'unit_p', link: 'unit_x', ident: 'unit_i', first: 'GIVES', second: 'TAKES' }],
];

const sourceOf = (n: Names, link: Record<string, unknown> | undefined, over: { identifier?: Record<string, unknown>; linkExtra?: Record<string, unknown>; relationships?: Record<string, unknown>[] } = {}) =>
  baseSource({
    entities: [
      { type: n.party, label: 'Party', stable_id: 'id', analysis_role: 'actor' },
      { type: n.link, label: 'Link', stable_id: 'key', filterable: ['qty', 'when', 'code'], ...(link === undefined ? {} : { intermediary: link }), ...over.linkExtra },
      { type: n.ident, label: 'Ident', stable_id: 'ref', search: ['number'], pii: [{ property: 'number', class: 'phone' }], analysis_role: 'identifier', ...over.identifier },
    ],
    relationships: over.relationships ?? [
      { type: n.first, from: n.party, to: n.link, stable_id: 'legId' },
      { type: n.second, from: n.link, to: n.party, stable_id: 'legId' },
    ],
  });

const LEGS = (n: Names) => ({ first_leg: n.first, second_leg: n.second });
const load = (source: Record<string, unknown>) => parseMapping(fileOf(source), 'neburyx.yaml').sources[0];
const message = (source: Record<string, unknown>): string => {
  try {
    load(source);
  } catch (error) {
    expect(error).toBeInstanceOf(MappingError);
    return error instanceof Error ? error.message : '';
  }
  return 'loaded';
};

describe.each(SHAPES)('intermediary and actor roles, %s', (_label, n) => {
  it('exposes the legs, properties, actors and the identifier value', () => {
    const source = load(sourceOf(n, { ...LEGS(n), value_property: 'qty', time_property: 'when', unit_property: 'code' }, { identifier: { identifier_value_property: 'number' } }));
    expect(intermediaryRoles(source ?? { entities: [] })).toEqual([
      { entityType: n.link, firstLeg: n.first, secondLeg: n.second, valueProperty: 'qty', timeProperty: 'when', unit: { kind: 'property', property: 'code' } },
    ]);
    expect(actorEntityTypes(source ?? { entities: [] }).map((entity) => entity.type)).toEqual([n.party]);
    expect(identifierValueRoles(source ?? { entities: [] })).toEqual([{ entityType: n.ident, property: 'number', piiClass: 'phone' }]);
  });

  it.each([
    ['its first leg', { entityTypes: [], relationshipTypes: [n.first] }],
    ['its second leg', { entityTypes: [], relationshipTypes: [n.second] }],
    ['the type at the far end of both', { entityTypes: [n.party], relationshipTypes: [] }],
  ])('is not given an intermediary role by a view that hides %s', (_hidden, restriction) => {
    const source = load(sourceOf(n, LEGS(n)));
    if (source === undefined) throw new Error('no source');
    expect(analysisRolesOf(source).intermediaries).toMatchObject([{ entityType: n.link, firstLeg: n.first, secondLeg: n.second }]);
    expect(analysisRolesOf(narrowSource(source, restriction).source).intermediaries).toEqual([]);
  });

  it('lists an identifier with no value property as having no value role, and keeps the hash of a mapping with no new role', () => {
    const plain = load(sourceOf(n, undefined));
    expect(identifierValueRoles(plain ?? { entities: [] })).toEqual([]);
    expect(intermediaryRoles(plain ?? { entities: [] })).toEqual([]);
    const bare = load(baseSource({ entities: [{ type: n.party, label: 'Party', stable_id: 'id' }], relationships: [] }));
    expect(bare?.entities[0]).not.toHaveProperty('analysisRole');
    expect(bare?.entities[0]).not.toHaveProperty('intermediary');
    expect(bare?.entities[0]).not.toHaveProperty('identifierValueProperty');
  });

  it('gives no class for a value property the type declares none for', () => {
    const source = load(sourceOf(n, undefined, { identifier: { search: ['number', 'other'], pii: [{ property: 'number' }], identifier_value_property: 'other' } }));
    expect(identifierValueRoles(source ?? { entities: [] })).toEqual([{ entityType: n.ident, property: 'other' }]);
  });

  it.each<[string, (n: Names) => Record<string, unknown>, string, string]>([
    ['a leg the source does not map', (m) => sourceOf(m, { first_leg: 'MISSING', second_leg: m.second }), 'intermediary.first_leg', 'not a relationship type'],
    ['a leg with no stable_id', (m) => sourceOf(m, LEGS(m), { relationships: [{ type: m.first, from: m.party, to: m.link }, { type: m.second, from: m.link, to: m.party, stable_id: 'legId' }] }), 'intermediary.first_leg', 'no stable_id'],
    ['two legs of the same type', (m) => sourceOf(m, { first_leg: m.first, second_leg: m.first }), 'intermediary.second_leg', 'must differ'],
    ['a first leg that does not end at the type', (m) => sourceOf(m, LEGS(m), { relationships: [{ type: m.first, from: m.link, to: m.party, stable_id: 'legId' }, { type: m.second, from: m.link, to: m.party, stable_id: 'legId' }] }), 'intermediary.first_leg', 'not at entity type'],
    ['a second leg that does not start at the type', (m) => sourceOf(m, LEGS(m), { relationships: [{ type: m.first, from: m.party, to: m.link, stable_id: 'legId' }, { type: m.second, from: m.party, to: m.link, stable_id: 'legId' }] }), 'intermediary.second_leg', 'not at entity type'],
    ['a property the projection does not read', (m) => sourceOf(m, { ...LEGS(m), value_property: 'other' }), 'intermediary.value_property', 'does not read'],
    ['one property for two roles', (m) => sourceOf(m, { ...LEGS(m), value_property: 'qty', time_property: 'qty' }), 'intermediary.time_property', 'same property as value_property'],
    ['the stable ID as the value', (m) => sourceOf(m, { ...LEGS(m), value_property: 'key' }), 'intermediary.value_property', 'stable_id property'],
    ['a unit given twice', (m) => sourceOf(m, { ...LEGS(m), value_property: 'qty', unit: 'XYZ', unit_property: 'code' }), 'intermediary.unit', 'give one of them'],
    ['a unit with no value', (m) => sourceOf(m, { ...LEGS(m), unit: 'XYZ' }), 'intermediary.unit', 'needs a value_property'],
    ['an intermediary that is also an actor', (m) => sourceOf(m, LEGS(m), { linkExtra: { analysis_role: 'actor' } }), 'intermediary', 'more than one role'],
    ['an intermediary that is also an identifier', (m) => sourceOf(m, LEGS(m), { linkExtra: { analysis_role: 'identifier' } }), 'intermediary', 'more than one role'],
    ['a value property on a type that is not an identifier', (m) => sourceOf(m, undefined, { identifier: { analysis_role: 'actor', identifier_value_property: 'number' } }), 'identifier_value_property', 'not an identifier'],
    ['an identifier value property the projection does not read', (m) => sourceOf(m, undefined, { identifier: { identifier_value_property: 'other' } }), 'identifier_value_property', 'does not read'],
  ])('refuses %s, naming the entity type and the field', (_name, build, place, reason) => {
    const text = message(build(n));
    expect(text).toContain(place);
    expect(text).toContain(reason);
    expect(text).toMatch(new RegExp(`${n.link}|${n.ident}`));
  });
});

describe.each(SHAPES)("an operator's copy of a mapping with intermediary roles, %s", (_label, n) => {
  const defaults = () => sourceOf(n, { ...LEGS(n), value_property: 'qty' }, { identifier: { identifier_value_property: 'number' } });
  const entityOf = (source: Record<string, unknown>, type: string): Record<string, unknown> => {
    const found = (source.entities as Record<string, unknown>[]).find((entity) => entity.type === type);
    if (found === undefined) throw new Error('expected the entity type');
    return found;
  };

  it('is the only source of roles: a changed role replaces the default', () => {
    const copy = defaults();
    entityOf(copy, n.link).intermediary = { first_leg: n.first, second_leg: n.second, time_property: 'when' };
    expect(intermediaryRoles(load(copy) ?? { entities: [] })).toEqual([{ entityType: n.link, firstLeg: n.first, secondLeg: n.second, timeProperty: 'when' }]);
  });

  it('has no role once the copy removes it, and nothing restores one', () => {
    const copy = defaults();
    delete entityOf(copy, n.link).intermediary;
    delete entityOf(copy, n.party).analysis_role;
    delete entityOf(copy, n.ident).identifier_value_property;
    const source = load(copy) ?? { entities: [] };
    expect(intermediaryRoles(source)).toEqual([]);
    expect(actorEntityTypes(source)).toEqual([]);
    expect(identifierValueRoles(source)).toEqual([]);
  });
});
