import { describe, expect, it } from 'vitest';
import type { SourceProfile } from '@neburyx/contracts';
import type { TableColumnChoices } from '../state/presentation-state.js';
import { ENTITY_COLUMNS } from './columns.js';
import { maskedEntityColumns, maskedRelationshipColumns, personalColumns, sortDrop } from './sort-rules.js';
import { PACKS, packEdge, packNode, packOf, textProperty } from './table-kit.js';

const NO_CHOICES: TableColumnChoices = { entities: {}, relationships: {} };
const sort = (column: string) => ({ column, direction: 'ascending' as const, name: column });

describe.each(PACKS)('the sort rules of the columns over the %s pack', (name) => {
  const pack = packOf(name);
  const [first, second] = pack.types;
  const [key = ''] = first.keys;
  const profile: SourceProfile = { ...pack.profile, entityTypes: pack.profile.entityTypes.map((type, at) => ({ ...type, properties: [...type.properties, 'p-a', 'p-b'], pii: at === 0 ? ['p-b', key] : [] })) };
  const plain = packNode('e1', first.type, [textProperty('p-a', 'x')]);
  const hidden = packNode('e2', second.type, [textProperty('p-a', '•', true)]);

  it('takes a column with a masked value in a listed row as masked, Key property for a masked key, and personal data only while the mask is on', () => {
    expect([...maskedEntityColumns([plain], profile, false)]).toEqual([]);
    expect([...maskedEntityColumns([plain, hidden], profile, false)]).toEqual(['property:p-a']);
    expect(new Set(maskedEntityColumns([plain], profile, true))).toEqual(new Set(['property:p-b', 'keyProperty', `property:${key}`]));
    expect([...maskedEntityColumns([hidden], profile, true)]).toEqual(['property:p-a']);
    expect(new Set(personalColumns(profile))).toEqual(new Set(['property:p-b', 'keyProperty', `property:${key}`]));
  });

  it('takes a relationship property with a masked value as masked, and no other', () => {
    const one = { ...packEdge('r1', plain, hidden), properties: [textProperty('p-r', '•', true), textProperty('p-s', 'v')] };
    expect([...maskedRelationshipColumns([one])]).toEqual(['property:p-r']);
  });

  it('drops a sort turned off, left or masked, and while the graph is read again holds one whose column only seems to have left', () => {
    const shown = ENTITY_COLUMNS.filter((spec) => spec.shownByDefault);
    expect(sortDrop(undefined, 'entities', shown, NO_CHOICES, new Set(), false)).toBeUndefined();
    expect(sortDrop(sort('type'), 'entities', shown, NO_CHOICES, new Set(), false)).toBeUndefined();
    expect(sortDrop(sort('source'), 'entities', shown, { entities: { source: false }, relationships: {} }, new Set(), false)).toBe('off');
    expect(sortDrop(sort('property:p-a'), 'entities', shown, NO_CHOICES, new Set(), false)).toBe('gone');
    expect(sortDrop(sort('property:p-a'), 'entities', shown, NO_CHOICES, new Set(), true)).toBeUndefined();
    expect(sortDrop(sort('keyProperty'), 'entities', shown, NO_CHOICES, new Set(['keyProperty']), false)).toBe('masked');
    expect(sortDrop(sort('property:p-b'), 'entities', [], NO_CHOICES, new Set(['property:p-b']), true)).toBe('masked');
  });
});
