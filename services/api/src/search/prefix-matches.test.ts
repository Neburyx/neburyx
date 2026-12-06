import type { GraphNode } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { SearchTarget } from '../gate/templates/search-exact.js';
import { prefixMatchesOf } from './matched-properties.js';

const targets = [{ entityType: 'doc', property: 'title', match: 'value' }, { entityType: 'doc', property: 'note', match: 'value' }] as unknown as readonly SearchTarget[];
const node = (properties: readonly object[]): GraphNode => ({ ref: { sourceId: 'a', entityType: 'doc', stableId: 'd1' }, properties }) as unknown as GraphNode;
const text = (key: string, value: unknown, extra: object = {}) => ({ key, value, dataClass: 'text', ...extra });

describe('the properties a starts-with hit names', () => {
  it('names a property whose whole value starts with the text, with the mode prefix', () => {
    expect(prefixMatchesOf([node([text('title', 'Alpha 1'), text('note', 'zzz')])], targets, 'Alp')).toEqual([{ ref: { sourceId: 'a', entityType: 'doc', stableId: 'd1' }, matchedProperties: ['title'], mode: 'prefix' }]);
  });

  it('names a cut property when the text fits in the kept start, even when the kept start equals the text', () => {
    const cut = text('note', 'Customer called twice', { truncated: { limit: 21 } });
    expect(prefixMatchesOf([node([cut])], targets, 'Customer called')[0]?.matchedProperties).toEqual(['note']);
    expect(prefixMatchesOf([node([cut])], targets, 'Customer called twice')[0]?.matchedProperties).toEqual(['note']);
  });

  it('names no property when the text is longer than the kept start, since the node cannot show the match', () => {
    const cut = text('note', 'Customer called', { truncated: { limit: 15 } });
    expect(prefixMatchesOf([node([cut])], targets, 'Customer called twice')[0]?.matchedProperties).toEqual([]);
  });

  it('does not name a whole value equal to the text (the exact group holds it), a masked or non-text property, or a property that is no target', () => {
    expect(prefixMatchesOf([node([text('title', 'Alpha')])], targets, 'Alpha')[0]?.matchedProperties).toEqual([]);
    expect(prefixMatchesOf([node([text('title', 'Alp•••', { masked: true })])], targets, 'Alp')[0]?.matchedProperties).toEqual([]);
    expect(prefixMatchesOf([node([{ key: 'title', value: 123, dataClass: 'number' }])], targets, '12')[0]?.matchedProperties).toEqual([]);
    expect(prefixMatchesOf([node([text('other', 'Alpha 1')])], targets, 'Alp')[0]?.matchedProperties).toEqual([]);
  });

  it('is one entry for each node, in order', () => {
    expect(prefixMatchesOf([node([text('title', 'Alpha 1')]), node([text('title', 'Alpha 2')])], targets, 'Alp')).toHaveLength(2);
  });
});
