// @vitest-environment node
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { GraphEdge, GraphNode, SourceProfile } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { testProfile } from '../dev/test-profile.js';
import { NOT_READ_FLAG, UNMAPPED_FLAG } from '../draft/unmapped.js';
import { edge, node, ref } from '../state/test-data.js';
import { entityPropertyColumns, relationshipPropertyColumns } from './property-columns.js';
import { PACKS } from './table-kit.js';

type EntityType = SourceProfile['entityTypes'][number];

function profileWith(types: Readonly<Record<string, Partial<EntityType>>>): SourceProfile {
  const base = testProfile('a', Object.keys(types));
  return { ...base, entityTypes: base.entityTypes.map((entry) => ({ ...entry, ...types[entry.type] })) };
}

const typed = (id: string, type: string, flags: readonly string[] = []): GraphNode => ({ ...node('a', id), ref: ref('a', type, id), qualityFlags: [...flags] });

describe('the configured properties offered for entities', () => {
  it('list the properties of the types present, in the profile order of types and properties, each key once', () => {
    const profile = profileWith({ one: { properties: ['p1', 'p2'] }, two: { properties: ['p2', 'p3'] }, three: { properties: ['p4'] } });
    const columns = entityPropertyColumns(profile, [typed('n2', 'two'), typed('n1', 'one')]);
    expect(columns.map((column) => column.key)).toEqual(['p1', 'p2', 'p3']);
  });

  it('name a property by the label and unit every listing type gives, and by its key when the types differ or give none', () => {
    const profile = profileWith({
      one: { properties: ['same', 'differs', 'half'], propertyDisplay: { same: { label: 'Same', unit: 'u1' }, differs: { label: 'One way', unit: 'u1' }, half: { unit: 'u2' } } },
      two: { properties: ['same', 'differs', 'half'], propertyDisplay: { same: { label: 'Same', unit: 'u1' }, differs: { label: 'Other way', unit: 'u1' } } },
    });
    expect(entityPropertyColumns(profile, [typed('n1', 'one'), typed('n2', 'two')])).toEqual([
      { key: 'same', label: 'Same', unit: 'u1' },
      { key: 'differs', unit: 'u1' },
      { key: 'half' },
    ]);
  });

  it('take nothing from an unmapped item, and list the type of an item that was not read again', () => {
    const profile = profileWith({ one: { properties: ['p1'] }, two: { properties: ['p2'] } });
    expect(entityPropertyColumns(profile, [typed('n1', 'one', [UNMAPPED_FLAG]), typed('n2', 'two', [NOT_READ_FLAG])]).map((column) => column.key)).toEqual(['p2']);
  });

  it('offer nothing before the profile is known or when nothing is loaded', () => {
    expect(entityPropertyColumns(undefined, [typed('n1', 'one')])).toEqual([]);
    expect(entityPropertyColumns(profileWith({ one: { properties: ['p1'] } }), [])).toEqual([]);
  });
});

describe('the configured properties offered for relationships', () => {
  const base = testProfile('a', ['type-a', 'type-b']);
  const profile: SourceProfile = {
    ...base,
    relationshipTypes: [
      { type: 'rel-a', from: 'type-a', to: 'type-a', aggregate: false, observedAt: null, filterable: [], sortable: [], evidence: [], properties: ['r1', 'r2'], stableIdProperty: 'r1', propertyDisplay: { r2: { label: 'Second', unit: 'u' } } },
      { type: 'rel-a', from: 'type-a', to: 'type-b', aggregate: false, observedAt: null, filterable: [], sortable: [], evidence: [], properties: ['r3'], stableIdProperty: 'r3' },
      { type: 'rel-a', from: 'type-a', to: 'type-a', aggregate: true, observedAt: null, filterable: [], sortable: [], evidence: [], properties: ['agg'], stableIdProperty: null },
    ],
  };
  const aggregate: GraphEdge = { ...edge('a', 'g1', 'x', 'y'), ref: { sourceId: 'a', aggregate: { type: 'rel-a', from: ref('a', 'type-a', 'x'), to: ref('a', 'type-a', 'y') } }, memberCount: { value: 2, quality: 'exact', scope: 'members' } };
  const derived: GraphEdge = { ...edge('a', 'd1', 'x', 'y'), semantics: 'derived', derivation: { ruleId: 'rule-1', ruleVersion: 1, supportingEdgeRefs: [] } };

  it('list the properties of the mapping row of each loaded stored relationship, matched by its type and its ends', () => {
    expect(relationshipPropertyColumns(profile, [edge('a', 'r', 'x', 'y')])).toEqual([{ key: 'r1' }, { key: 'r2', label: 'Second', unit: 'u' }]);
  });

  it('take nothing from an aggregate, a rule-derived or an unmapped relationship', () => {
    expect(relationshipPropertyColumns(profile, [aggregate, derived, { ...edge('a', 'u', 'x', 'y'), qualityFlags: [UNMAPPED_FLAG] }])).toEqual([]);
  });
});

/** Each entity type of a pack's own mapping file with the properties it filters on and shows as key properties, and the labels and units it gives: no name is written here. */
function packProfile(directory: string): { readonly profile: SourceProfile; readonly expected: readonly { readonly key: string; readonly label?: string; readonly unit?: string }[] } {
  const mapping = readFileSync(resolve(process.cwd(), '../../domain-packs', directory, 'neburyx.yaml'), 'utf8');
  const entities = mapping.slice(mapping.indexOf('entities:'), mapping.indexOf('relationships:'));
  const blocks = entities.split(/\n\s+- type: /).slice(1);
  const list = (block: string, field: string): string[] => (new RegExp(`${field}: \\[([^\\]]*)\\]`).exec(block)?.[1] ?? '').split(',').map((name) => name.trim()).filter((name) => name !== '');
  const types = blocks.map((block) => {
    const type = block.split('\n')[0]?.trim() ?? '';
    const display: Record<string, { label?: string; unit?: string }> = {};
    for (const match of (/property_display: \{(.*)\}\s*$/m.exec(block)?.[1] ?? '').matchAll(/(\w+): \{ label: (\w+)(?:, unit: (\w+))? \}/g)) display[match[1] ?? ''] = { label: match[2] ?? '', ...(match[3] === undefined ? {} : { unit: match[3] }) };
    return { type, properties: [...new Set([...list(block, 'filterable'), ...list(block, 'key_properties')])], display };
  });
  const base = testProfile('a', types.map((entry) => entry.type));
  const profile = { ...base, entityTypes: base.entityTypes.map((entry, at) => ({ ...entry, properties: types[at]?.properties ?? [], propertyDisplay: types[at]?.display ?? {} })) };
  const keys = [...new Set(types.flatMap((entry) => entry.properties))];
  const expected = keys.map((key) => {
    const given = types.filter((entry) => entry.properties.includes(key)).map((entry) => entry.display[key]);
    const label = given.every((display) => display?.label !== undefined && display.label === given[0]?.label) ? given[0]?.label : undefined;
    const unit = given.every((display) => display?.unit !== undefined && display.unit === given[0]?.unit) ? given[0]?.unit : undefined;
    return { key, ...(label === undefined ? {} : { label }), ...(unit === undefined ? {} : { unit }) };
  });
  return { profile, expected };
}

describe.each(PACKS)('the configured properties of the %s pack', (name) => {
  it('are the properties its own mapping names for the loaded types, with its labels and units', () => {
    const { profile, expected } = packProfile(name);
    expect(expected.length).toBeGreaterThan(0);
    const loaded = profile.entityTypes.map((entry, at) => typed(`n${at}`, entry.type));
    expect(entityPropertyColumns(profile, loaded)).toEqual(expected);
  });
});
