import { MAX_PROPERTY_UNIT } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { baseSource, fileOf } from '../testing/mapping.js';
import { MappingError } from './diagnostics.js';
import { parseMapping } from './load.js';
import { identifierEntityTypes, relationshipEndsOf, screeningRolesOf, stopListPropertiesOf, valueRelationships } from './roles.js';

const ANALYSIS = { value_property: 'quantity', time_property: 'seenAt', unit: 'XYZ' };

function sourceWith(entityExtra: Record<string, unknown>, analysis: unknown) {
  return baseSource({
    entities: [
      { type: 'node_a', label: 'NodeA', stable_id: 'id', ...entityExtra },
      { type: 'node_b', label: 'NodeB', stable_id: 'key' },
    ],
    relationships: [{ type: 'LINKS', from: 'node_a', to: 'node_b', stable_id: 'linkId', filterable: ['quantity', 'seenAt', 'unitCode'], ...(analysis === undefined ? {} : { analysis }) }],
  });
}

const load = (entityExtra: Record<string, unknown>, analysis: unknown) => parseMapping(fileOf(sourceWith(entityExtra, analysis)), 'neburyx.yaml').sources[0];
const message = (entityExtra: Record<string, unknown>, analysis: unknown): string => {
  try {
    load(entityExtra, analysis);
  } catch (error) {
    expect(error).toBeInstanceOf(MappingError);
    return error instanceof Error ? error.message : '';
  }
  return 'loaded';
};

describe('roles for analysis in the mapping', () => {
  it('loads an identifier type and the value, time and unit of a relationship type', () => {
    const source = load({ analysis_role: 'identifier' }, ANALYSIS);
    expect(source?.entities[0]?.analysisRole).toBe('identifier');
    expect(source?.relationships[0]?.analysis).toEqual({ valueProperty: 'quantity', timeProperty: 'seenAt', unit: { kind: 'text', text: 'XYZ' } });
  });

  it('loads a unit that is a property', () => {
    const source = load({}, { value_property: 'quantity', unit_property: 'unitCode' });
    expect(source?.relationships[0]?.analysis).toEqual({ valueProperty: 'quantity', unit: { kind: 'property', property: 'unitCode' } });
  });

  it('gives a mapping with no role a model with no role member and the hash it had', () => {
    const source = load({}, undefined);
    expect(source?.entities[0]).not.toHaveProperty('analysisRole');
    expect(source?.relationships[0]).not.toHaveProperty('analysis');
    expect(source?.configHash).toBe(load({}, undefined)?.configHash);
    expect(identifierEntityTypes(source ?? { entities: [] })).toEqual([]);
    expect(valueRelationships(source ?? { relationships: [] })).toEqual([]);
  });

  it('changes the hash when one role changes', () => {
    expect(load({ analysis_role: 'identifier' }, ANALYSIS)?.configHash).not.toBe(load({}, ANALYSIS)?.configHash);
    expect(load({}, ANALYSIS)?.configHash).not.toBe(load({}, { ...ANALYSIS, time_property: 'unitCode' })?.configHash);
  });

  it('lists the identifier types and the value-carrying relationship rows of a source', () => {
    const source = load({ analysis_role: 'identifier' }, ANALYSIS);
    expect(identifierEntityTypes(source ?? { entities: [] }).map((entity) => entity.type)).toEqual(['node_a']);
    expect(valueRelationships(source ?? { relationships: [] }).map((relationship) => relationship.type)).toEqual(['LINKS']);
  });

  it.each([
    ['a role word other than identifier', { analysis_role: 'hub' }, ANALYSIS, 'analysis_role'],
    ['an unknown key in the block', {}, { value_property: 'quantity', currency: 'x' }, 'currency'],
    ['a number for value_property', {}, { value_property: 5 }, 'value_property'],
  ])('refuses %s, naming the key', (_name, entityExtra, analysis, key) => {
    const text = message(entityExtra, analysis);
    expect(text).not.toBe('loaded');
    expect(text).toContain(key);
  });
});

describe('the ends of each relationship type', () => {
  it('are the entity types the mapping declares it starts and ends at, names only, whether or not it has a role, and none for an unknown source', () => {
    expect(relationshipEndsOf(load({}, undefined))).toEqual([{ type: 'LINKS', from: 'node_a', to: 'node_b' }]);
    expect(relationshipEndsOf(load({ analysis_role: 'actor' }, ANALYSIS))).toEqual([{ type: 'LINKS', from: 'node_a', to: 'node_b' }]);
    expect(relationshipEndsOf(undefined)).toEqual([]);
  });

  it('say a relationship type carries a time when the mapping gives it an observed time, the property a window of an expansion reads', () => {
    const timed = parseMapping(fileOf(baseSource({ entities: [{ type: 'node_a', label: 'NodeA', stable_id: 'aId', search: ['aId'] }], relationships: [{ type: 'LINKS', from: 'node_a', to: 'node_a', observed_at: 'lastAt' }] })), 'neburyx.yaml').sources[0];
    expect(relationshipEndsOf(timed)).toEqual([{ type: 'LINKS', from: 'node_a', to: 'node_a', timed: true }]);
  });
});

describe('an inconsistent role is refused with a plain message', () => {
  it.each([
    ['a block with no role', {}, 'analysis', 'names no role'],
    ['a role property the relationship type does not read', { value_property: 'other' }, 'analysis.value_property', 'add it to the relationship type\'s evidence or filterable list'],
    ['a time property the relationship type does not read', { time_property: 'other' }, 'analysis.time_property', 'does not read'],
    ['the stable_id as the value', { value_property: 'linkId' }, 'analysis.value_property', 'stable_id property'],
    ['one property for two roles', { value_property: 'quantity', time_property: 'quantity' }, 'analysis.time_property', 'same property as value_property'],
    ['a unit property equal to the value property', { value_property: 'quantity', unit_property: 'quantity' }, 'analysis.unit_property', 'same property as value_property'],
    ['both unit and unit_property', { value_property: 'quantity', unit: 'XYZ', unit_property: 'unitCode' }, 'analysis.unit', 'give one of them'],
    ['a unit without a value property', { unit: 'XYZ' }, 'analysis.unit', 'needs a value_property'],
    ['a unit property without a value property', { unit_property: 'unitCode' }, 'analysis.unit_property', 'needs a value_property'],
    ['an empty unit', { value_property: 'quantity', unit: '' }, 'analysis.unit', 'unit'],
    ['a unit over the limit', { value_property: 'quantity', unit: 'x'.repeat(MAX_PROPERTY_UNIT + 1) }, 'analysis.unit', 'unit'],
    ['a unit with a control character', { value_property: 'quantity', unit: 'a\u0007b' }, 'analysis.unit', 'plain text'],
  ])('refuses %s', (_name, analysis, place, reason) => {
    const text = message({}, analysis);
    expect(text).toContain(place);
    expect(text).toContain(reason);
  });

  it('accepts the time property that is the relationship type\'s observed_at', () => {
    const source = parseMapping(fileOf(baseSource({ relationships: [{ type: 'LINKS', from: 'node_a', to: 'node_b', observed_at: 'seenAt', analysis: { time_property: 'seenAt' } }] })), 'neburyx.yaml').sources[0];
    expect(source?.relationships[0]?.analysis).toEqual({ timeProperty: 'seenAt' });
  });
});

describe('screening roles in the mapping', () => {
  const NODE = { type: 'node_a', label: 'NodeA', stable_id: 'id', search: ['nm'], filterable: ['ph', 'ident'] };
  const entities = (screening: unknown) => [{ ...NODE, ...(screening === undefined ? {} : { screening }) }, { type: 'node_b', label: 'NodeB', stable_id: 'key' }];
  const loadScreening = (screening: unknown) => parseMapping(fileOf(baseSource({ entities: entities(screening) })), 'neburyx.yaml').sources[0];
  const screeningMessage = (screening: unknown): string => {
    try {
      loadScreening(screening);
    } catch (error) {
      expect(error).toBeInstanceOf(MappingError);
      return error instanceof Error ? error.message : '';
    }
    return 'loaded';
  };
  const BLOCK = { names: ['nm'], identifiers: [{ property: 'ph', kind: 'tel' }, { property: 'ident', kind: 'serial' }] };

  it('exposes the names and identifiers of a type through one accessor, and nothing for a type without a block', () => {
    const source = loadScreening(BLOCK);
    expect([...screeningRolesOf(source).entries()]).toEqual([['node_a', { names: ['nm'], identifiers: [{ property: 'ph', kind: 'tel' }, { property: 'ident', kind: 'serial' }] }]]);
  });

  it('gives a mapping with no block the model and hash it had, and an empty accessor', () => {
    const source = loadScreening(undefined);
    expect(source?.entities[0]).not.toHaveProperty('screening');
    expect(screeningRolesOf(source).size).toBe(0);
    expect(screeningRolesOf(undefined).size).toBe(0);
    expect(source?.configHash).toBe(loadScreening(undefined)?.configHash);
    expect(loadScreening(BLOCK)?.configHash).not.toBe(source?.configHash);
  });

  it.each([
    ['a block with neither names nor identifiers', {}, 'screening', 'names no property'],
    ['a name the type does not read', { names: ['other'] }, 'screening.names', 'does not read'],
    ['an identifier the type does not read', { identifiers: [{ property: 'other', kind: 'tel' }] }, 'screening.identifiers', 'does not read'],
    ['a property named twice among the names', { names: ['nm', 'nm'] }, 'screening.names', 'more than once'],
    ['one property as a name and as an identifier', { names: ['nm'], identifiers: [{ property: 'nm', kind: 'tel' }] }, 'screening.identifiers', 'more than once'],
    ['an identifier with no kind', { identifiers: [{ property: 'ph' }] }, 'kind', ''],
    ['a kind that is not a string', { identifiers: [{ property: 'ph', kind: 5 }] }, 'kind', ''],
    ['an empty kind', { identifiers: [{ property: 'ph', kind: ' ' }] }, 'kind', ''],
    ['an unknown key in the block', { names: ['nm'], aliases: ['x'] }, 'aliases', ''],
    ['an unknown key in an identifier', { identifiers: [{ property: 'ph', kind: 'tel', format: 'x' }] }, 'format', ''],
  ])('refuses %s, naming the place and holding no value', (_name, screening, place, reason) => {
    const text = screeningMessage(screening);
    expect(text).not.toBe('loaded');
    expect(text).toContain(place);
    expect(text).toContain(reason);
  });
});

describe('the stop-list properties of each entity type', () => {
  it('gives none for no rule, a rule with no stop list, or a type no rule passes through', () => {
    expect(stopListPropertiesOf([])).toEqual(new Map());
    expect(stopListPropertiesOf([{ via: ['LINKS', 'node_b', 'LINKS'] }])).toEqual(new Map());
    expect(stopListPropertiesOf([{ via: ['LINKS', 'node_b', 'LINKS'], stopListProperty: 'isCommon' }]).has('node_a')).toBe(false);
  });

  it('puts the property on each type the chain passes through, never on a relationship type, and each property once for a type two rules pass through', () => {
    const byType = stopListPropertiesOf([
      { via: ['LINKS', 'node_b', 'HOLDS', 'node_c', 'LINKS'], stopListProperty: 'isCommon' },
      { via: ['LINKS', 'node_b', 'LINKS'], stopListProperty: 'isHub' },
      { via: ['LINKS', 'node_b', 'LINKS'], stopListProperty: 'isCommon' },
    ]);
    expect(byType).toEqual(new Map([['node_b', ['isCommon', 'isHub']], ['node_c', ['isCommon']]]));
  });
});
