import { describe, expect, it } from 'vitest';
import { searchRequestSchema, searchResultSchema } from './search.js';

const node = {
  ref: { sourceId: 'demo', entityType: 'widget', stableId: 'AC-1' },
  display: { title: 'AC-1', type: 'widget' },
  properties: [],
  qualityFlags: [],
  provenanceRefs: [],
  authorization: { canInspect: true, canExport: true },
};
const full = {
  sourceId: 'demo',
  exact: [node],
  exactMatches: [{ ref: node.ref, matchedProperties: ['widgetId'] }],
  counts: { exact: { value: 1, quality: 'exact', scope: 'search:exact' } },
  cap: 25,
  searchable: true,
  disabledTypes: [],
  related: { hits: [], count: { value: 0, quality: 'exact', scope: 'search:related' }, searchable: true, disabledTypes: [] },
  evidence: { hits: [], count: { value: 0, quality: 'exact', scope: 'search:evidence' }, searchable: false, disabledRelationshipTypes: [] },
  failures: [],
  dropped: { 'not-mapped': 0, 'ambiguous-type': 0, 'no-stable-id': 0 },
  warnings: [],
  elapsedMs: 12,
  facets: {
    searchable: true,
    total: { value: 1, quality: 'exact', scope: 'search:facet:total' },
    entityType: [{ entityType: 'widget', count: { value: 1, quality: 'exact', scope: 'search:facet:entityType' } }],
    matchMode: [{ mode: 'exact', count: { value: 1, quality: 'exact', scope: 'search:facet:matchMode' } }],
  },
  filters: { entityTypes: [], matchModes: [] },
};
const group = { nodes: [], count: { value: 0, quality: 'exact', scope: 'search:startsWith' }, dropped: { 'not-mapped': 0, 'ambiguous-type': 0, 'no-stable-id': 0 }, warnings: [] };
const failedGroup = { ...group, count: { quality: 'unknown', scope: 'search:startsWith' } };
const { facets: _facets, filters: _filters, ...withoutFacets } = full;

describe('the startsWith flag of a full search request', () => {
  it.each([[{}], [{ startsWith: true }], [{ startsWith: false }]])('accepts %j', (extra) => {
    expect(searchRequestSchema.safeParse({ sourceId: 'demo', text: 'ab', ...extra }).success).toBe(true);
  });

  it.each([
    ['a value that is not a boolean', { sourceId: 'demo', text: 'ab', startsWith: 'yes' }],
    ['the flag on a type-ahead request', { sourceId: 'demo', text: 'ab', typeahead: true, startsWith: true }],
  ])('refuses %s', (_name, body) => {
    expect(searchRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('a full answer that holds the startsWith group', () => {
  it('holds the facets and the filters with the group', () => {
    expect(searchResultSchema.safeParse({ ...full, startsWith: group }).success).toBe(true);
  });

  it('keeps the rule that the group count is unknown exactly when its read failed', () => {
    const failure = [{ group: 'startsWith', code: 'QUERY_TIMEOUT', timeoutMs: 5000 }];
    expect(searchResultSchema.safeParse({ ...full, startsWith: failedGroup, failures: failure }).success).toBe(true);
    expect(searchResultSchema.safeParse({ ...full, startsWith: group, failures: failure }).success).toBe(false);
    expect(searchResultSchema.safeParse({ ...full, startsWith: failedGroup }).success).toBe(false);
  });

  it('refuses a startsWith failure without the group', () => {
    expect(searchResultSchema.safeParse({ ...full, failures: [{ group: 'startsWith', code: 'QUERY_TIMEOUT', timeoutMs: 5000 }] }).success).toBe(false);
  });

  it('accepts a full answer without the group, as a request that did not ask or read no exact target gets', () => {
    expect(searchResultSchema.safeParse(full).success).toBe(true);
  });

  it.each([
    ['no facets and no filters and no group', withoutFacets],
    ['facets without filters', { ...withoutFacets, facets: full.facets, startsWith: group }],
    ['filters without facets', { ...withoutFacets, filters: full.filters, startsWith: group }],
    ['a facet failure with no facets', { ...withoutFacets, startsWith: group, failures: [{ group: 'facets', code: 'QUERY_TIMEOUT', timeoutMs: 5000 }] }],
  ])('refuses %s', (_name, answer) => {
    expect(searchResultSchema.safeParse(answer).success).toBe(false);
  });

  it('accepts a type-ahead answer, which holds neither facets nor filters', () => {
    expect(searchResultSchema.safeParse({ ...withoutFacets, startsWith: group }).success).toBe(true);
  });
});
