import { describe, expect, it } from 'vitest';
import { sourceViewOf } from '../gate/source-view.js';
import { patternRequestOf } from '../gate/templates/pattern-request.js';
import { hiddenMapping } from '../testing/hidden-types-fixtures.js';
import { firstSource } from '../testing/mapping.js';
import { narrowSource } from './narrow.js';

const source = firstSource(hiddenMapping());
const narrow = (entityTypes: readonly string[], relationshipTypes: readonly string[] = []) => narrowSource(source, { entityTypes, relationshipTypes });
const rows = (entityTypes: readonly string[], relationshipTypes: readonly string[] = []) => narrow(entityTypes, relationshipTypes).source.relationships.map((row) => `${row.from} ${row.type} ${row.to}`);

describe('the source as a restriction leaves it', () => {
  it('leaves out a restricted type and every declaration that touches it, and keeps the other declarations of the same relationship type', () => {
    const narrowed = narrow(['vault']);
    expect(narrowed.source.entities.map((entity) => entity.type)).toEqual(['person', 'member', 'item']);
    expect(rows(['vault'])).toEqual(['person KNOWS person', 'person OWNS item']);
    expect(narrowed.hiddenLabels).toEqual(['Vault']);
  });

  it('hides every type that has the label of a restricted type', () => {
    const narrowed = narrow(['member']);
    expect([...narrowed.hiddenEntityTypes].sort()).toEqual(['member', 'person']);
    expect(narrowed.source.entities.map((entity) => entity.type)).toEqual(['item', 'vault']);
    expect(rows(['member'])).toEqual(['item KEPT_IN vault']);
  });

  it('leaves out every declaration of a restricted relationship type, and no entity type', () => {
    const narrowed = narrow([], ['OWNS']);
    expect(narrowed.source.entities.map((entity) => entity.type)).toEqual(['person', 'member', 'item', 'vault']);
    expect(rows([], ['OWNS'])).toEqual(['person KNOWS person', 'item KEPT_IN vault', 'person OPENS vault']);
    expect(narrowed.hiddenLabels).toEqual([]);
    expect(narrowed.source.derived).toEqual([]);
  });

  it('leaves out the derived rules, patterns, style rules and demo case that name what is hidden', () => {
    const narrowed = narrow(['vault']).source;
    expect(narrowed.derived.map((rule) => rule.id)).toEqual(['through-item']);
    expect(narrowed.presets.map((preset) => preset.id)).toEqual(['own-item']);
    expect(narrowed.styleRules).toEqual([]);
    expect(narrowed.demoCase).toBeUndefined();
  });

  it('keeps the stop list a left-out derived rule gave a type that stays', () => {
    const { allowlist, model } = sourceViewOf(source, { entityTypes: ['vault'], relationshipTypes: [] });
    expect(model.entitiesByType.get('item')?.stopList).toEqual(['shared']);
    expect(allowlist.derivedRules?.map((rule) => rule.id)).toEqual(['through-item']);
    expect(allowlist.stopRules?.map((rule) => rule.id)).toEqual(['through-item', 'through-vault']);
  });
});

describe('the precomputed degree properties in a narrowed source', () => {
  const kept = firstSource(
    hiddenMapping({
      entities: [
        {
          type: 'person',
          label: 'Person',
          stable_id: 'id',
          degree: [{ type: 'OWNS', direction: 'out', property: 'owned', observed_at: 'ownedAt' }],
          title: '{name} ({owned})',
          search: ['id', 'owned'],
          filterable: ['owned', 'ownedAt', 'state'],
          sortable: ['owned', 'name'],
          pii: ['name'],
          display: { key_properties: ['name', 'owned'], state_property: 'owned' },
          property_display: { owned: { label: 'Owned items' }, name: { label: 'Full name' } },
        },
        { type: 'member', label: 'Person', stable_id: 'memberId', reference: ['owned'], title: 'Member since {ownedAt}' },
        { type: 'item', label: 'Item', stable_id: 'id', filterable: ['state'], title: '{id}: {state}' },
        { type: 'vault', label: 'Vault', stable_id: 'id' },
      ],
    }),
  );
  const view = narrowSource(kept, { entityTypes: ['vault'], relationshipTypes: [] }).source;
  const typeOf = (type: string) => view.entities.find((entity) => entity.type === type);

  it('are named by no listing of the entity type that declares them, and a title that used one is the stable ID', () => {
    const person = typeOf('person');
    expect(person?.degree).toBeUndefined();
    expect(person?.title).toBe('{id}');
    expect(person?.titleProperties).toEqual(['id']);
    expect(person?.titleUsesPii).toBe(false);
    expect(person?.search).toEqual(['id']);
    expect(person?.filterable).toEqual(['state']);
    expect(person?.sortable).toEqual(['name']);
    expect(person?.display.keyProperties).toEqual(['name']);
    expect(person?.display.stateProperty).toBeUndefined();
    expect(person?.propertyDisplay).toEqual({ name: { label: 'Full name' } });
    expect(person?.pii).toEqual(['name']);
  });

  it('are named by no other entity type either, since one node can be read as two', () => {
    const member = typeOf('member');
    expect(member?.reference).toEqual([]);
    expect(member?.title).toBe('{memberId}');
  });

  it('leave a type that names none as it was', () => {
    expect(typeOf('item')).toEqual(kept.entities.find((entity) => entity.type === 'item'));
  });
});

describe('what acts on a precomputed degree property, in a narrowed source', () => {
  const degreed = firstSource(
    hiddenMapping({
      entities: [
        { type: 'person', label: 'Person', stable_id: 'id' },
        {
          type: 'item',
          label: 'Item',
          stable_id: 'id',
          degree: [{ type: 'OWNS', direction: 'in', property: 'owned', observed_at: 'ownedAt' }],
          filterable: ['owned', 'ownedAt', 'shared'],
          analysis_role: 'identifier',
          identifier_value_property: 'owned',
          screening: { identifiers: [{ property: 'owned', kind: 'number' }, { property: 'shared', kind: 'number' }] },
        },
        { type: 'vault', label: 'Vault', stable_id: 'id' },
      ],
      relationships: [
        { type: 'OWNS', from: 'person', to: 'item' },
        { type: 'KEPT_IN', from: 'item', to: 'vault' },
      ],
      derived: [
        { id: 'stops-on-degree', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1, stop_list_property: 'owned' },
        { id: 'stops-on-flag', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1, stop_list_property: 'shared' },
        { id: 'hidden-stops-on-degree', from: 'person', to: 'person', via: ['OWNS', 'item', 'KEPT_IN', 'vault', 'KEPT_IN', 'item', 'OWNS'], rule_version: 1, stop_list_property: 'owned' },
      ],
      patterns: [
        { id: 'owned-over', name: 'Owned over', definition: { anchorType: 'person', steps: [{ relationshipTypes: ['OWNS'], direction: 'out', arrivesAt: 'item', conditions: [{ on: 'neighbor', property: 'owned', op: 'eq', value: { kind: 'text', value: 'x' } }] }] } },
        { id: 'owned-flag', name: 'Owned flag', definition: { anchorType: 'person', steps: [{ relationshipTypes: ['OWNS'], direction: 'out', arrivesAt: 'item', conditions: [{ on: 'neighbor', property: 'shared', op: 'eq', value: { kind: 'text', value: 'x' } }] }] } },
      ],
      style_rules: [
        { id: 'heavy', label: 'Heavy', applies_to: 'item', when: { property: 'owned', op: 'eq', value: 1 }, effect: { badge: 'amber' } },
        { id: 'flagged', label: 'Flagged', applies_to: 'item', when: { property: 'shared', op: 'eq', value: true }, effect: { badge: 'amber' } },
      ],
      demo_case: undefined,
    }),
  );
  const restriction = { entityTypes: ['vault'], relationshipTypes: [] };

  it('leaves out the style rule on it', () => {
    expect(narrowSource(degreed, restriction).source.styleRules.map((rule) => rule.id)).toEqual(['flagged']);
  });

  it('leaves out the rule that stops on it, and takes it out of every stop list without leaving out the others', () => {
    const { source: view, allowlist, model } = sourceViewOf(degreed, restriction);
    expect(view.derived.map((rule) => rule.id)).toEqual(['stops-on-flag']);
    expect(allowlist.derivedRules?.map((rule) => rule.id)).toEqual(['stops-on-flag']);
    expect(allowlist.stopRules?.map((rule) => [rule.id, rule.stopListProperty])).toEqual([
      ['stops-on-degree', undefined],
      ['stops-on-flag', 'shared'],
      ['hidden-stops-on-degree', undefined],
    ]);
    expect(model.entitiesByType.get('item')?.stopList).toEqual(['shared']);
  });

  it('takes it out of the stop list a pattern run passes through an entity type under, and keeps the other property of that list', () => {
    const through = { anchorType: 'person', steps: [{ relationshipTypes: ['OWNS'], direction: 'out', arrivesAt: 'item' }, { relationshipTypes: ['OWNS'], direction: 'in', arrivesAt: 'person' }] };
    const stopsOf = (hidden: Parameters<typeof sourceViewOf>[1]) => patternRequestOf(sourceViewOf(degreed, hidden).allowlist, through).stopListed.get('item');
    expect(stopsOf(restriction)).toEqual(['shared']);
    expect(stopsOf(undefined)).toEqual(['owned', 'shared']);
  });

  it('names it in no analysis, screening or identifier-value declaration', () => {
    const item = narrowSource(degreed, restriction).source.entities.find((entity) => entity.type === 'item');
    expect(item?.identifierValueProperty).toBeUndefined();
    expect(item?.screening?.identifiers.map((identifier) => identifier.property)).toEqual(['shared']);
  });

  it('leaves out the built-in pattern with a condition on it', () => {
    expect(narrowSource(degreed, restriction).source.builtInDefinitions?.map((definition) => definition.id)).toEqual(['owned-flag']);
    expect(degreed.builtInDefinitions?.map((definition) => definition.id)).toEqual(['owned-over', 'owned-flag']);
  });

  it('keeps all of it for a person nothing is hidden from', () => {
    const { source: view, model } = sourceViewOf(degreed, undefined);
    expect(view.styleRules.map((rule) => rule.id)).toEqual(['heavy', 'flagged']);
    expect(view.derived).toHaveLength(3);
    expect(model.entitiesByType.get('item')?.stopList).toEqual(['owned', 'shared']);
  });
});

describe('the properties of an intermediary that hold a precomputed degree, in a narrowed source', () => {
  /** `person` declares the degree under the two names, and `transfer`, an intermediary, names the same properties of its own records as its value, time or unit. */
  const transferred = (degree: { readonly property: string; readonly observed_at: string }) =>
    firstSource(
      hiddenMapping({
        entities: [
          { type: 'person', label: 'Person', stable_id: 'id', degree: [{ type: 'SENT', direction: 'out', ...degree }] },
          { type: 'transfer', label: 'Transfer', stable_id: 'id', filterable: ['moved', 'movedAt', 'currency'], intermediary: { first_leg: 'SENT', second_leg: 'PAID', value_property: 'moved', time_property: 'movedAt', unit_property: 'currency' } },
          { type: 'vault', label: 'Vault', stable_id: 'id' },
        ],
        relationships: [
          { type: 'SENT', from: 'person', to: 'transfer', stable_id: 'sentId' },
          { type: 'PAID', from: 'transfer', to: 'person', stable_id: 'paidId' },
        ],
        derived: [],
        patterns: [],
        style_rules: [],
        demo_case: undefined,
      }),
    );

  it.each([
    ['its value, which takes the unit with it', { property: 'moved', observed_at: 'seen' }, { timeProperty: 'movedAt' }],
    ['its time', { property: 'total', observed_at: 'movedAt' }, { valueProperty: 'moved', unit: { kind: 'property', property: 'currency' } }],
    ['its unit', { property: 'currency', observed_at: 'seen' }, { valueProperty: 'moved', timeProperty: 'movedAt' }],
  ])('names no degree property as %s', (_name, degree, kept) => {
    const view = narrowSource(transferred(degree), { entityTypes: ['vault'], relationshipTypes: [] }).source;
    expect(view.entities.find((entity) => entity.type === 'transfer')?.intermediary).toEqual({ firstLeg: 'SENT', secondLeg: 'PAID', ...kept });
  });
});

describe('the view of a source', () => {
  it('is the mapping itself for a person nothing is hidden from, with no hidden member', () => {
    const view = sourceViewOf(source, undefined);
    expect(view.source).toBe(source);
    expect(view.allowlist.hidden).toBeUndefined();
    expect(view.model.hidden).toBeUndefined();
  });

  it('is made once for a restriction, in whatever order it names its types, and apart for another', () => {
    const first = sourceViewOf(source, { entityTypes: ['vault', 'item'], relationshipTypes: [] });
    expect(sourceViewOf(source, { entityTypes: ['item', 'vault'], relationshipTypes: [] })).toBe(first);
    expect(sourceViewOf(source, { entityTypes: ['vault'], relationshipTypes: [] })).not.toBe(first);
  });
});
