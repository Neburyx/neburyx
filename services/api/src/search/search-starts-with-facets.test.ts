import { searchResultSchema, type SearchResult } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { postSearch, RELATED_ENTITIES, searchMappingOf, startSearchApp } from '../testing/search-app.js';
import { rangeIndex, schemaAnswer, searchModelOf, withSchema, type IndexRow, type StoredNode } from '../testing/search-fixtures.js';

const ALL_RANGE: readonly IndexRow[] = [rangeIndex('Widget', 'widgetId', 'ONLINE', true), rangeIndex('Widget', 'ownerName'), rangeIndex('Gadget', 'gadgetId')];
const stored = (label: string, properties: Record<string, unknown>, number: number): StoredNode => ({ elementId: `4:s:${number}`, label, properties });
const widgets = (count: number): StoredNode[] => Array.from({ length: count }, (_, index) => stored('Widget', { widgetId: `AB-${String(index).padStart(3, '0')}` }, index + 2));
const EXACT = stored('Widget', { widgetId: 'AB' }, 1);

async function searched(nodes: readonly StoredNode[], extra: Record<string, unknown> = {}): Promise<SearchResult> {
  const { app } = await startSearchApp({ ownSchema: true, respond: withSchema(() => schemaAnswer(ALL_RANGE), searchModelOf(nodes)) });
  try {
    const response = await postSearch(app, { sourceId: 'demo', text: 'AB', startsWith: true, ...extra });
    expect(response.statusCode).toBe(200);
    return searchResultSchema.parse(response.json());
  } finally {
    await app.close();
  }
}
const facetsOf = (result: SearchResult) => {
  const facets = result.facets;
  if (facets === undefined || !facets.searchable) throw new Error('the answer has no searchable facets');
  return facets;
};
const typeCount = (result: SearchResult, entityType: string) => facetsOf(result).entityType.find((entry) => entry.entityType === entityType)?.count;

describe('the filter counts with the starts-with group', () => {
  it('count the exact match and the starts-with hits together, exact when every group holds all it found', async () => {
    const result = await searched([EXACT, ...widgets(3)]);
    expect(result.startsWith?.nodes).toHaveLength(3);
    expect(facetsOf(result).total).toMatchObject({ value: 4, quality: 'exact' });
    expect(typeCount(result, 'widget')).toMatchObject({ value: 4, quality: 'exact' });
  });

  it('count an entity once when the related group and the starts-with group both hold it', async () => {
    const indexes: readonly IndexRow[] = [...ALL_RANGE, rangeIndex('Widget', 'batchRef'), rangeIndex('Widget', 'ownerRef'), rangeIndex('Gadget', 'widgetRef')];
    const nodes = [stored('Widget', { widgetId: 'AB-001', batchRef: 'AB' }, 1), stored('Widget', { widgetId: 'AB-002' }, 2)];
    const { app } = await startSearchApp({ ownSchema: true, mapping: searchMappingOf({ entities: RELATED_ENTITIES }), respond: withSchema(() => schemaAnswer(indexes), searchModelOf(nodes)) });
    const response = await postSearch(app, { sourceId: 'demo', text: 'AB', startsWith: true });
    const result = searchResultSchema.parse(response.json());
    await app.close();
    expect(result.related.hits.map((hit) => hit.node.ref.stableId)).toEqual(['AB-001']);
    expect(result.startsWith?.nodes.map((node) => node.ref.stableId).sort()).toEqual(['AB-001', 'AB-002']);
    expect(typeCount(result, 'widget')).toMatchObject({ value: 2, quality: 'exact' });
    expect(facetsOf(result).total).toMatchObject({ value: 2, quality: 'exact' });
  });

  it('are a lower bound, never below the entities held, while the starts-with group has a next page', async () => {
    const result = await searched([EXACT, ...widgets(60)]);
    expect(result.startsWith?.nextCursor).toBeDefined();
    expect(facetsOf(result).total.quality).toBe('lowerBound');
    expect((facetsOf(result).total as { value: number }).value).toBeGreaterThanOrEqual(1 + 25);
    expect(typeCount(result, 'widget')?.quality).toBe('lowerBound');
  });

  it('are as they were when the request does not ask for the starts-with group', async () => {
    const result = await searched([EXACT, ...widgets(3)], { startsWith: undefined });
    expect(result.startsWith).toBeUndefined();
    expect(facetsOf(result).total).toMatchObject({ value: 1, quality: 'exact' });
  });
});
