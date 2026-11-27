// @vitest-environment node
import type { GraphEdge, GraphNode, GraphProperty, SourceProfile } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { testProfile } from '../dev/test-profile.js';
import { NOT_READ_FLAG, UNMAPPED_FLAG } from '../draft/unmapped.js';
import { edge, node, ref } from '../state/test-data.js';
import { entityPropertyCell, isNumericColumn, relationshipPropertyCell } from './property-cells.js';

const base = testProfile('a', ['one', 'two']);
const profile: SourceProfile = {
  ...base,
  entityTypes: base.entityTypes.map((entry) => ({ ...entry, properties: entry.type === 'one' ? ['p', 'q'] : ['q'] })),
  relationshipTypes: [{ type: 'rel-a', from: 'type-a', to: 'type-a', aggregate: false, observedAt: null, filterable: [], sortable: [], evidence: [], properties: ['r'], stableIdProperty: 'r' }],
};

const item = (type: string, properties: readonly GraphProperty[], flags: readonly string[] = []): GraphNode => ({ ...node('a', 'n1'), ref: ref('a', type, 'n1'), properties: [...properties], qualityFlags: [...flags] });
const valued = (key: string, value: unknown, dataClass: GraphProperty['dataClass'] = 'text', masked = false): GraphProperty => ({ key, value, dataClass, masked });

describe('a property cell of an entity row', () => {
  it('says "not mapped" when the type does not list the property, the type is unknown or the item is unmapped', () => {
    expect(entityPropertyCell(item('two', []), profile, 'p')).toEqual({ kind: 'word', text: 'not mapped' });
    expect(entityPropertyCell(item('other', [valued('p', 'x')]), profile, 'p')).toEqual({ kind: 'word', text: 'not mapped' });
    expect(entityPropertyCell(item('one', [valued('p', 'x')], [UNMAPPED_FLAG]), profile, 'p')).toEqual({ kind: 'word', text: 'not mapped' });
    expect(entityPropertyCell(item('one', [valued('p', 'x')]), undefined, 'p')).toEqual({ kind: 'word', text: 'not mapped' });
  });

  it('says "unavailable" for an item that was not read again, and for a value the server could not describe', () => {
    expect(entityPropertyCell(item('one', [valued('p', 'x')], [NOT_READ_FLAG]), profile, 'p')).toEqual({ kind: 'word', text: 'unavailable' });
    expect(entityPropertyCell(item('one', [{ key: 'p', dataClass: 'other', masked: false }]), profile, 'p')).toEqual({ kind: 'word', text: 'unavailable' });
  });

  it('says "empty" when the read item holds no value for a listed property', () => {
    expect(entityPropertyCell(item('one', []), profile, 'p')).toEqual({ kind: 'word', text: 'empty' });
    expect(entityPropertyCell(item('one', [{ key: 'p', dataClass: 'unknown', masked: false }]), profile, 'p')).toEqual({ kind: 'word', text: 'empty' });
  });

  it('shows the value as the inspector writes it, and a mask exactly as the server returned it, marked masked', () => {
    expect(entityPropertyCell(item('one', [valued('p', 42, 'number')]), profile, 'p')).toEqual({ kind: 'value', value: { text: '42', masked: false } });
    expect(entityPropertyCell(item('one', [valued('p', 'J••• L••', 'name', true)]), profile, 'p')).toEqual({ kind: 'value', value: { text: 'J••• L••', masked: true } });
  });
});

describe('a property cell of a relationship row', () => {
  const stored = { ...edge('a', 'e1', 'x', 'y'), properties: [valued('r', 'web')] };
  it('shows the value of a property its mapping row lists', () => {
    expect(relationshipPropertyCell(stored, profile, 'r')).toEqual({ kind: 'value', value: { text: 'web', masked: false } });
    expect(relationshipPropertyCell({ ...stored, properties: [] }, profile, 'r')).toEqual({ kind: 'word', text: 'empty' });
  });

  it('says "not mapped" for an aggregate, a rule-derived and an unmapped relationship, and for a property its row does not list', () => {
    const aggregate: GraphEdge = { ...stored, ref: { sourceId: 'a', aggregate: { type: 'rel-a', from: ref('a', 'type-a', 'x'), to: ref('a', 'type-a', 'y') } }, memberCount: { value: 2, quality: 'exact', scope: 'members' } };
    const derived: GraphEdge = { ...stored, semantics: 'derived', derivation: { ruleId: 'rule-1', ruleVersion: 1, supportingEdgeRefs: [] } };
    for (const subject of [aggregate, derived, { ...stored, qualityFlags: [UNMAPPED_FLAG] }]) expect(relationshipPropertyCell(subject, profile, 'r')).toEqual({ kind: 'word', text: 'not mapped' });
    expect(relationshipPropertyCell(stored, profile, 'other')).toEqual({ kind: 'word', text: 'not mapped' });
  });

  it('says "unavailable" for a relationship that was not read again', () => {
    expect(relationshipPropertyCell({ ...stored, qualityFlags: [NOT_READ_FLAG] }, profile, 'r')).toEqual({ kind: 'word', text: 'unavailable' });
  });
});

describe('a numeric property column', () => {
  it('follows a declared number kind, and is not numeric when the listing types declare different kinds', () => {
    expect(isNumericColumn(['number', undefined], [valued('p', 'x')])).toBe(true);
    expect(isNumericColumn(['number', 'text'], [valued('p', 1, 'number')])).toBe(false);
    expect(isNumericColumn(['text'], [valued('p', 1, 'number')])).toBe(false);
  });

  it('with no declared kind, is numeric only when every unmasked value has the number data class', () => {
    expect(isNumericColumn([undefined, 'unknown'], [valued('p', 1, 'number'), valued('p', 2.5, 'number'), valued('p', '•••', 'text', true), undefined])).toBe(true);
    expect(isNumericColumn([], [valued('p', 1, 'number'), valued('p', 'x')])).toBe(false);
    expect(isNumericColumn([], [undefined])).toBe(false);
  });
});
