import { searchResultSchema, type SearchResult } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall } from '../gate/executor.js';
import { postSearch, startSearchApp } from '../testing/search-app.js';
import { rangeIndex, schemaAnswer, searchModelOf, withSchema, type IndexRow, type StoredNode } from '../testing/search-fixtures.js';

const ALL_ONLINE: readonly IndexRow[] = [rangeIndex('Widget', 'widgetId', 'ONLINE', true), rangeIndex('Widget', 'ownerName'), rangeIndex('Gadget', 'gadgetId')];

const stored = (label: string, properties: Record<string, unknown>, number: number): StoredNode => ({ elementId: `4:s:${number}`, label, properties });
const NODES = [stored('Widget', { widgetId: 'AB' }, 1), stored('Widget', { widgetId: 'AB-1' }, 2), stored('Widget', { widgetId: 'AB-2' }, 3), stored('Gadget', { gadgetId: 'ABX-1' }, 4)];

const started = (nodes: readonly StoredNode[] = NODES) => startSearchApp({ ownSchema: true, respond: withSchema(() => schemaAnswer(ALL_ONLINE), searchModelOf(nodes)) });
const full = (extra: Record<string, unknown> = {}) => ({ sourceId: 'demo', text: 'AB', ...extra });
const ids = (calls: readonly ExecuteCall[]): string[] => calls.map((call) => call.templateId);
const resultOf = (response: { json(): unknown }): SearchResult => searchResultSchema.parse(response.json());
const stableIds = (nodes: readonly { readonly ref: { readonly stableId: string } }[]): string[] => nodes.map((node) => node.ref.stableId);
const withoutTime = (response: { json(): unknown }): unknown => ({ ...(response.json() as Record<string, unknown>), elapsedMs: 0 });

describe('a full request with the startsWith flag', () => {
  it('answers with the startsWith group, read once with the prefix template, apart from the exact group, with facets and filters', async () => {
    const { app, executor } = await started();
    const result = resultOf(await postSearch(app, full({ startsWith: true })));
    expect(stableIds(result.exact)).toEqual(['AB']);
    expect(stableIds(result.startsWith?.nodes ?? [])).toEqual(['AB-1', 'AB-2', 'ABX-1']);
    expect(result.startsWith?.count).toEqual({ value: 3, quality: 'exact', scope: 'search:startsWith' });
    expect(result.facets).toBeDefined();
    expect(result.filters).toEqual({ entityTypes: [], matchModes: [] });
    expect(ids(executor.calls).filter((id) => id === 'entity-search-prefix')).toHaveLength(1);
    await app.close();
  });

  it('is one search audit event for each read, the prefix read counted among them, and asks the schema once', async () => {
    const { app, executor, events } = await started();
    await postSearch(app, full({ startsWith: true }));
    const searches = events.filter((event) => event.action === 'entity.search');
    expect(searches).toHaveLength(ids(executor.calls).filter((id) => id.startsWith('entity-search')).length);
    expect(ids(executor.calls).filter((id) => id === 'schema-indexes')).toHaveLength(1);
    await app.close();
  });

  it('follows the chosen entity types', async () => {
    const { app } = await started();
    const result = resultOf(await postSearch(app, full({ startsWith: true, entityTypes: ['gadget'] })));
    expect(stableIds(result.startsWith?.nodes ?? [])).toEqual(['ABX-1']);
    await app.close();
  });

  it('keeps every other group and says the group was not read when the prefix read fails', async () => {
    const model = searchModelOf(NODES);
    const respond = withSchema(() => schemaAnswer(ALL_ONLINE), (call) => (call.templateId === 'entity-search-prefix' ? Promise.resolve({ status: 'timeout' as const }) : model(call)));
    const { app } = await startSearchApp({ ownSchema: true, respond });
    const response = await postSearch(app, full({ startsWith: true }));
    const result = resultOf(response);
    expect(stableIds(result.exact)).toEqual(['AB']);
    expect(result.startsWith).toMatchObject({ nodes: [], count: { quality: 'unknown' } });
    expect(result.failures).toEqual([{ group: 'startsWith', code: 'QUERY_TIMEOUT', timeoutMs: 5000 }]);
    expect(result.facets).toBeDefined();
    await app.close();
  });

  it('refuses the request in a fail-closed way when the audit record of a read cannot be written', async () => {
    const { app } = await startSearchApp({ ownSchema: true, respond: withSchema(() => schemaAnswer(ALL_ONLINE), searchModelOf(NODES)), audit: { record: () => Promise.reject(new Error('the audit store is down')) } });
    const response = await postSearch(app, full({ startsWith: true }));
    expect(response.statusCode).toBeGreaterThanOrEqual(500);
    expect(response.json()).not.toHaveProperty('startsWith');
    await app.close();
  });
});

describe('a full request without the startsWith flag', () => {
  it('answers the same with the flag absent or false, with no startsWith and no prefix read', async () => {
    const absent = await started();
    const off = await started();
    const first = await postSearch(absent.app, full());
    const second = await postSearch(off.app, full({ startsWith: false }));
    expect(withoutTime(first)).toEqual(withoutTime(second));
    expect(first.json()).not.toHaveProperty('startsWith');
    expect(ids(absent.executor.calls)).toEqual(['schema-indexes', 'entity-search', 'search-facets']);
    expect(ids(off.executor.calls)).toEqual(ids(absent.executor.calls));
    await absent.app.close();
    await off.app.close();
  });
});

describe('a request with the startsWith flag that is refused before any read', () => {
  it.each([
    ['a masked request', full({ startsWith: true, mask: true })],
    ['one character', full({ startsWith: true, text: 'A' })],
    ['a narrowed property', full({ startsWith: true, property: 'widgetId', matchModes: ['exact'] })],
    ['a type-ahead request', { sourceId: 'demo', text: 'AB', typeahead: true, startsWith: true }],
    ['a value that is not a boolean', full({ startsWith: 'yes' })],
  ])('refuses %s with INVALID_REQUEST and reads nothing', async (_name, body) => {
    const { app, executor } = await started();
    const response = await postSearch(app, body);
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
    expect(executor.calls).toEqual([]);
    await app.close();
  });
});

describe('a request for the group when no exact target is read', () => {
  it('answers without the group and makes no prefix read when the match modes leave out exact', async () => {
    const { app, executor } = await started();
    const response = await postSearch(app, full({ startsWith: true, matchModes: ['related'] }));
    expect(response.statusCode).toBe(200);
    expect(resultOf(response).startsWith).toBeUndefined();
    expect(ids(executor.calls)).not.toContain('entity-search-prefix');
    await app.close();
  });
});
