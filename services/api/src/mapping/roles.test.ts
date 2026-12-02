import { MAX_PROPERTY_UNIT } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { baseSource, fileOf } from '../testing/mapping.js';
import { MappingError } from './diagnostics.js';
import { parseMapping } from './load.js';
import { identifierEntityTypes, valueRelationships } from './roles.js';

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
