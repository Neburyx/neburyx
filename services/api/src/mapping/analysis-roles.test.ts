import { describe, expect, it } from 'vitest';
import { baseSource, fileOf } from '../testing/mapping.js';
import { hashSource } from './hash.js';
import { parseMapping } from './load.js';
import { analysisRolesOf } from './roles.js';

interface Names {
  readonly party: string;
  readonly link: string;
  readonly ident: string;
  readonly first: string;
  readonly second: string;
  readonly transfer: string;
}

const SHAPES: readonly (readonly [string, Names])[] = [
  ['first shape', { party: 'node_a', link: 'node_m', ident: 'node_i', first: 'SENDS', second: 'RECEIVES', transfer: 'MOVES' }],
  ['second shape', { party: 'unit_p', link: 'unit_x', ident: 'unit_i', first: 'GIVES', second: 'TAKES', transfer: 'PASSES' }],
];

interface Variation {
  readonly identifier?: Record<string, unknown>;
  readonly intermediary?: Record<string, unknown> | undefined;
  readonly transfer?: Record<string, unknown>;
  readonly noRoles?: boolean;
}

const sourceOf = (n: Names, variation: Variation = {}) =>
  baseSource({
    entities: [
      { type: n.party, label: 'Party', stable_id: 'id', ...(variation.noRoles === true ? {} : { analysis_role: 'actor' }) },
      { type: n.link, label: 'Link', stable_id: 'key', filterable: ['qty', 'when', 'code'], ...(variation.intermediary === undefined ? {} : { intermediary: variation.intermediary }) },
      { type: n.ident, label: 'Ident', stable_id: 'ref', search: ['number'], pii: [{ property: 'number', class: 'phone' }], ...(variation.noRoles === true ? {} : { analysis_role: 'identifier' }), ...variation.identifier },
    ],
    relationships: [
      { type: n.first, from: n.party, to: n.link, stable_id: 'legId' },
      { type: n.second, from: n.link, to: n.party, stable_id: 'legId' },
      { type: n.transfer, from: n.party, to: n.party, stable_id: 'trId', filterable: ['qty', 'when', 'code'], ...variation.transfer },
    ],
  });

const load = (source: Record<string, unknown>) => parseMapping(fileOf(source), 'neburyx.yaml').sources[0];

describe.each(SHAPES)('the analysis roles of a source, %s', (_label, n) => {
  it('lists the actors, the identifiers with their value property and class, the value links and the intermediaries, with names from the mapping', () => {
    const source = load(sourceOf(n, { identifier: { identifier_value_property: 'number' }, intermediary: { first_leg: n.first, second_leg: n.second, value_property: 'qty', time_property: 'when', unit_property: 'code' }, transfer: { analysis: { value_property: 'qty', time_property: 'when', unit: 'XYZ' } } }));
    expect(analysisRolesOf(source)).toEqual({
      actors: [n.party],
      identifiers: [{ entityType: n.ident, valueProperty: 'number', valueClass: 'phone' }],
      relationships: [{ type: n.transfer, valueProperty: 'qty', timeProperty: 'when', unit: { kind: 'text', text: 'XYZ' }, hasTime: true }],
      intermediaries: [{ entityType: n.link, firstLeg: n.first, secondLeg: n.second, valueProperty: 'qty', timeProperty: 'when', unit: { kind: 'property', property: 'code' }, hasTime: true }],
    });
  });

  it('leaves the configHash of the source as the hash of its model, before and after the roles are read', () => {
    const source = load(sourceOf(n, { identifier: { identifier_value_property: 'number' }, intermediary: { first_leg: n.first, second_leg: n.second, value_property: 'qty', time_property: 'when', unit_property: 'code' } }));
    if (source === undefined) throw new Error('the source did not load');
    const { configHash, ...model } = source;
    expect(configHash).toBe(hashSource(model));
    analysisRolesOf(source);
    expect(source.configHash).toBe(configHash);
    expect(hashSource(model)).toBe(configHash);
  });

  it('returns empty lists for a mapping that declares no role, and for a source that is not mapped, never a default or a guess', () => {
    const empty = { actors: [], identifiers: [], relationships: [], intermediaries: [] };
    expect(analysisRolesOf(load(sourceOf(n, { noRoles: true })))).toEqual(empty);
    expect(analysisRolesOf(undefined)).toEqual(empty);
  });

  it('names no value property and no class for an identifier whose mapping names no value property', () => {
    expect(analysisRolesOf(load(sourceOf(n))).identifiers).toEqual([{ entityType: n.ident }]);
  });

  it('says a value link has a time when its mapping gives a time property or an observed-at property, and has none otherwise', () => {
    const timed = analysisRolesOf(load(sourceOf(n, { transfer: { analysis: { value_property: 'qty' }, observed_at: 'when' } })));
    expect(timed.relationships).toEqual([{ type: n.transfer, valueProperty: 'qty', hasTime: true }]);
    const untimed = analysisRolesOf(load(sourceOf(n, { transfer: { analysis: { value_property: 'qty' } } })));
    expect(untimed.relationships).toEqual([{ type: n.transfer, valueProperty: 'qty', hasTime: false }]);
  });

  it('says an intermediary has a time only when it declares a time property', () => {
    const none = analysisRolesOf(load(sourceOf(n, { intermediary: { first_leg: n.first, second_leg: n.second, value_property: 'qty' } })));
    expect(none.intermediaries).toEqual([{ entityType: n.link, firstLeg: n.first, secondLeg: n.second, valueProperty: 'qty', hasTime: false }]);
  });

  it('carries only names: no value, no key and no hash', () => {
    const text = JSON.stringify(analysisRolesOf(load(sourceOf(n, { identifier: { identifier_value_property: 'number' } }))));
    expect(text).not.toMatch(/sha256|configHash/u);
  });
});
