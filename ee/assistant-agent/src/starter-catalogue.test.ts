import { describe, expect, it } from 'vitest';
import { createStarterCatalogue } from './starter-catalogue.js';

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
});
