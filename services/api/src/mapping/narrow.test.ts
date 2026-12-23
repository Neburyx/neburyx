import { describe, expect, it } from 'vitest';
import { sourceViewOf } from '../gate/source-view.js';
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
