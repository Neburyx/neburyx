import { SEARCH_GROUP_CAP } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createStarterCatalogue } from './starter-catalogue.js';
import { hostRig } from './testing/host-rig.js';

const durable = () => ({ record: async () => undefined });
const base = { sourceId: 'fixture', durable, sourcePage: 10, search: { pageSize: 10, maxPages: 2 } };
const descriptions = { entityTypes: [{ type: 'alpha', label: 'alpha', displayName: 'alpha' }], relationshipTypes: [{ type: 'LINKS' }] };

describe('the starter catalogue', () => {
  it('builds each tool only where the mapping gives it something, and always get_elements', () => {
    const none = createStarterCatalogue({ ...base, searchable: [], descriptions: undefined });
    expect(Object.keys(none.bindings)).toEqual(['get_elements']);
    const all = createStarterCatalogue({ ...base, searchable: [{ entityType: 'alpha', exact: ['code'], related: [] }], descriptions });
    expect(Object.keys(all.bindings)).toEqual(['get_elements', 'search_entities', 'expand']);
    expect(all.operations).toHaveLength(3);
  });

  it('keeps one coverage store for every tool, so two tools never cite the same key', () => {
    const made = createStarterCatalogue({ ...base, searchable: [], descriptions });
    const empty = { scope: 'page', retrieved: { quality: 'exact', value: 0, scope: 'page' }, notRetrieved: { quality: 'exact', value: 0, scope: 'not-retrieved' }, uncounted: 0 } as const;
    const keys = [made.coverage.record(empty), made.coverage.record(empty)];
    expect(keys).toEqual(['c1', 'c2']);
  });

  it('carries the resolution of the turn keys to the host tool of expand, and none without a table', () => {
    const table = () => new Map([['n3', { kind: 'entity', ref: { entityType: 'alpha', stableId: 'a-1' } }]]);
    const withTable = createStarterCatalogue({ ...base, searchable: [], descriptions, tokens: table });
    const without = createStarterCatalogue({ ...base, searchable: [], descriptions });
    const built = (made: typeof withTable) => made.build(hostRig({}, { operations: made.operations, bindings: made.bindings }).dispatch).expand;
    expect(built(withTable)?.resolve?.({ entity: 'n3' })).toEqual({ entity: { entityType: 'alpha', stableId: 'a-1' } });
    expect(built(without)?.resolve?.({ entity: 'n3' })).toEqual({ entity: 'n3' });
  });

  it('gives every read tool it builds the most rows one call can return: one per element asked for, one search group, one expansion page', () => {
    const made = createStarterCatalogue({ ...base, sourcePage: 7.5, searchable: [{ entityType: 'alpha', exact: ['code'], related: [] }], descriptions });
    const built = made.build(hostRig({}, { operations: made.operations, bindings: made.bindings }).dispatch);
    const element = { sourceId: 'fixture', entityType: 'alpha', stableId: 'a-1' };
    expect(built.get_elements?.rowsAtMost?.({ entities: [element, element], relationships: [element] })).toBe(3);
    expect(built.get_elements?.rowsAtMost?.({})).toBe(0);
    expect(built.search_entities?.rowsAtMost?.({ property: 'code', value: 'v' })).toBe(SEARCH_GROUP_CAP);
    expect(built.expand?.rowsAtMost?.({ entity: element })).toBe(7);
  });
});
