import { searchResultSchema, startsWithMoreResultSchema, type SearchResult, type StartsWithMoreResult } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { postMore, postSearch, prefixCalls, startSearchApp, type SearchApp } from '../testing/search-app.js';
import { rangeIndex, schemaAnswer, searchModelOf, textIndex, withSchema, type IndexRow, type StoredNode } from '../testing/search-fixtures.js';

const ALL_RANGE: readonly IndexRow[] = [rangeIndex('Widget', 'widgetId', 'ONLINE', true), rangeIndex('Widget', 'ownerName'), rangeIndex('Gadget', 'gadgetId')];

const stored = (label: string, properties: Record<string, unknown>, number: number): StoredNode => ({ elementId: `4:s:${number}`, label, properties });
const AFTER_THE_EXACT = Array.from({ length: 60 }, (_, index) => stored('Widget', { widgetId: `AB-${String(index).padStart(3, '0')}` }, index + 2));
const NODES = [stored('Widget', { widgetId: 'AB' }, 1), ...AFTER_THE_EXACT];

const started = (nodes: readonly StoredNode[] = NODES, indexes: readonly IndexRow[] = ALL_RANGE) => startSearchApp({ ownSchema: true, respond: withSchema(() => schemaAnswer(indexes), searchModelOf(nodes)) });
const first = async (app: SearchApp['app'], extra: Record<string, unknown> = {}): Promise<SearchResult> => {
  const response = await postSearch(app, { sourceId: 'demo', text: 'AB', startsWith: true, ...extra });
  expect(response.statusCode).toBe(200);
  return searchResultSchema.parse(response.json());
};
const more = async (app: SearchApp['app'], cursor: string | undefined): Promise<StartsWithMoreResult> => {
  const response = await postMore(app, { sourceId: 'demo', text: 'AB', group: 'startsWith', cursor });
  expect(response.statusCode).toBe(200);
  return startsWithMoreResultSchema.parse(response.json());
};
const stableIds = (nodes: readonly { readonly ref: { readonly stableId: string } }[]): string[] => nodes.map((node) => node.ref.stableId);
const ids = (nodes: readonly { readonly ref: { readonly stableId: string } }[]): string[] => nodes.map((node) => node.ref.stableId);

describe('the next page of the startsWith group', () => {
  it('gives the first page a lower-bound count and the cursor of the next page, and pages the rest once each, in the order of the matched value', async () => {
    const { app } = await started();
    const answer = await first(app);
    expect(answer.startsWith?.count).toEqual({ value: 25, quality: 'lowerBound', scope: 'search:startsWith' });
    expect(answer.startsWith?.nextCursor).toBeDefined();
    const seen = ids(answer.startsWith?.nodes ?? []);
    const second = await more(app, answer.startsWith?.nextCursor);
    expect(second.count).toEqual({ value: 25, quality: 'lowerBound', scope: 'search:startsWith' });
    const third = await more(app, second.nextCursor);
    expect(third.nextCursor).toBeUndefined();
    expect(third.count).toEqual({ value: 25, quality: 'lowerBound', scope: 'search:startsWith' });
    const all = [...seen, ...ids(second.nodes), ...ids(third.nodes)];
    expect(all).toEqual(AFTER_THE_EXACT.map((node) => node.properties['widgetId']));
    expect(new Set(all).size).toBe(60);
    await app.close();
  });

  it('names a match for each node of the page, as the first page does', async () => {
    const { app } = await started();
    const answer = await first(app);
    const second = await more(app, answer.startsWith?.nextCursor);
    expect(second.matches?.map((entry) => entry.matchedProperties)).toEqual(second.nodes.map(() => ['widgetId']));
    await app.close();
  });

  it('follows the entity types of the first page', async () => {
    const { app } = await started();
    const answer = await first(app, { entityTypes: ['widget'] });
    const response = await postMore(app, { sourceId: 'demo', text: 'AB', group: 'startsWith', cursor: answer.startsWith?.nextCursor, entityTypes: ['widget'] });
    expect(response.statusCode).toBe(200);
    const other = await postMore(app, { sourceId: 'demo', text: 'AB', group: 'startsWith', cursor: answer.startsWith?.nextCursor, entityTypes: ['gadget'] });
    expect(other.statusCode).toBe(409);
    expect(other.json().error.code).toBe('CURSOR_INVALIDATED');
    await app.close();
  });

  it('reads one prefix statement for a page, with the cursor as a parameter and the audit event of a search', async () => {
    const { app, executor, events } = await started();
    const answer = await first(app);
    const before = prefixCalls(executor).length;
    await more(app, answer.startsWith?.nextCursor);
    const calls = prefixCalls(executor);
    expect(calls).toHaveLength(before + 1);
    expect(calls[before]?.parameters['cursor']).toMatchObject({ value: expect.any(String), after: expect.any(String) });
    expect(events.filter((event) => event.action === 'entity.search' && event.result === 'success').length).toBeGreaterThanOrEqual(before + 1);
    await app.close();
  });
});

describe('the count of the pages of the startsWith group', () => {
  it('leaves out of the count an entity the exact group holds, from the first page on, so page two is not the first page plus the rows left out', async () => {
    const held = stored('Widget', { widgetId: 'AB-005', ownerName: 'AB' }, 500);
    const nodes = [...AFTER_THE_EXACT.filter((node) => node.properties['widgetId'] !== 'AB-005'), held];
    const { app } = await started(nodes);
    const answer = await first(app);
    expect(stableIds(answer.exact)).toEqual(['AB-005']);
    expect(answer.startsWith?.nodes).toHaveLength(24);
    expect(answer.startsWith?.count).toEqual({ value: 24, quality: 'lowerBound', scope: 'search:startsWith' });
    const second = await more(app, answer.startsWith?.nextCursor);
    expect(second.count).toEqual({ value: 25, quality: 'lowerBound', scope: 'search:startsWith' });
    const third = await more(app, second.nextCursor);
    expect(third.count).toEqual({ value: 25, quality: 'lowerBound', scope: 'search:startsWith' });
    await app.close();
  });
});

describe('a cursor of the startsWith group that does not belong to the page asked for', () => {
  it('refuses another text, another group, a changed byte and a cursor sent masked, as CURSOR_INVALIDATED or INVALID_REQUEST, and reads nothing', async () => {
    const { app, executor } = await started();
    const answer = await first(app);
    const cursor = answer.startsWith?.nextCursor ?? '';
    const changed = cursor.slice(0, 12) + (cursor[12] === 'A' ? 'B' : 'A') + cursor.slice(13);
    const calls = prefixCalls(executor).length;
    const refused: readonly (readonly [Record<string, unknown>, number, string])[] = [
      [{ cursor, text: 'AC' }, 409, 'CURSOR_INVALIDATED'],
      [{ cursor, group: 'exact' }, 409, 'CURSOR_INVALIDATED'],
      [{ cursor: changed }, 409, 'CURSOR_INVALIDATED'],
      [{ cursor, mask: true }, 400, 'INVALID_REQUEST'],
    ];
    for (const [change, status, code] of refused) {
      const response = await postMore(app, { sourceId: 'demo', text: 'AB', group: 'startsWith', ...change });
      expect(response.statusCode).toBe(status);
      expect(response.json().error.code).toBe(code);
    }
    expect(prefixCalls(executor)).toHaveLength(calls);
    await app.close();
  });

  it('refuses a cursor edited to hold another matched value, count or position, as CURSOR_INVALIDATED', async () => {
    const { app } = await started();
    const answer = await first(app);
    const [version, body, mac] = (answer.startsWith?.nextCursor ?? '').split('.');
    const payload = JSON.parse(Buffer.from(body ?? '', 'base64url').toString('utf8')) as { readonly d: Record<string, unknown> };
    for (const edit of [{ held: 1000 }, { value: 'AB-000' }, { after: '4:s:1' }]) {
      const edited = `${version}.${Buffer.from(JSON.stringify({ ...payload, d: { ...payload.d, ...edit } }), 'utf8').toString('base64url')}.${mac}`;
      const response = await postMore(app, { sourceId: 'demo', text: 'AB', group: 'startsWith', cursor: edited });
      expect(response.statusCode).toBe(409);
      expect(response.json().error.code).toBe('CURSOR_INVALIDATED');
    }
    await app.close();
  });

  it('holds a matched value the first page already showed, and no value it did not', async () => {
    const { app } = await started();
    const answer = await first(app);
    const [, body] = (answer.startsWith?.nextCursor ?? '').split('.');
    const payload = JSON.parse(Buffer.from(body ?? '', 'base64url').toString('utf8')) as { readonly d: { readonly value: string } };
    expect(ids(answer.startsWith?.nodes ?? [])).toContain(payload.d.value);
    await app.close();
  });

  it('refuses a cursor once an index of the plan is no longer online', async () => {
    let indexes = ALL_RANGE;
    const { app } = await startSearchApp({ ownSchema: true, respond: withSchema(() => schemaAnswer(indexes), searchModelOf(NODES)) });
    const answer = await first(app);
    indexes = indexes.filter((index) => index.property !== 'widgetId');
    const response = await postMore(app, { sourceId: 'demo', text: 'AB', group: 'startsWith', cursor: answer.startsWith?.nextCursor });
    expect(response.statusCode).toBe(409);
    await app.close();
  });
});

describe('the page of the startsWith group is refused before any read', () => {
  it.each([
    ['a masked request', { mask: true }],
    ['a text of one character', { text: 'A' }],
    ['an entity type the mapping does not name', { entityTypes: ['nothing'] }],
    ['exact references, which only the related group takes', { exactRefs: [{ sourceId: 'demo', entityType: 'widget', stableId: 'AB' }] }],
  ])('refuses %s as INVALID_REQUEST', async (_name, change) => {
    const { app, executor } = await started();
    const calls = executor.calls.length;
    const response = await postMore(app, { sourceId: 'demo', text: 'AB', group: 'startsWith', cursor: 'v1.a.b', ...change });
    expect(response.statusCode).toBe(400);
    expect(response.json().error.code).toBe('INVALID_REQUEST');
    expect(executor.calls).toHaveLength(calls);
    await app.close();
  });

  it('answers a source that is not configured with NOT_FOUND', async () => {
    const { app } = await started();
    const response = await postMore(app, { sourceId: 'absent', text: 'AB', group: 'startsWith', cursor: 'v1.a.b' });
    expect(response.statusCode).toBe(404);
    await app.close();
  });
});

describe('a page of the startsWith group whose read fails', () => {
  it('answers the failure of the group with no hit and an unknown count, and the cursor sent stays usable', async () => {
    let failing = false;
    const model = searchModelOf(NODES);
    const { app } = await startSearchApp({
      ownSchema: true,
      respond: withSchema(() => schemaAnswer(ALL_RANGE), (call) => (failing && call.templateId === 'entity-search-prefix' ? Promise.resolve({ status: 'timeout' as const }) : model(call))),
    });
    const answer = await first(app);
    failing = true;
    const failed = await more(app, answer.startsWith?.nextCursor);
    expect(failed.failure).toMatchObject({ group: 'startsWith', code: 'QUERY_TIMEOUT' });
    expect(failed.nodes).toEqual([]);
    expect(failed.count).toEqual({ quality: 'unknown', scope: 'search:startsWith' });
    failing = false;
    const retried = await more(app, answer.startsWith?.nextCursor);
    expect(retried.failure).toBeUndefined();
    expect(retried.nodes).toHaveLength(25);
    await app.close();
  });
});

describe('a target held by a TEXT index alone', () => {
  const TEXT_ONLY: readonly IndexRow[] = [rangeIndex('Widget', 'widgetId', 'ONLINE', true), textIndex('Widget', 'ownerName'), rangeIndex('Gadget', 'gadgetId')];
  const OWNED = Array.from({ length: 60 }, (_, index) => stored('Widget', { widgetId: `Z-${index}`, ownerName: `AB owner ${String(index).padStart(3, '0')}` }, index + 1));

  it('is named in the first page when more was left, and is read on that page only, the other target going on with a cursor', async () => {
    const { app, executor } = await started(OWNED, TEXT_ONLY);
    const answer = await first(app);
    expect(answer.startsWith?.notPaged).toEqual([{ entityType: 'widget', property: 'ownerName' }]);
    expect(answer.startsWith?.count.quality).toBe('lowerBound');
    expect(answer.startsWith?.nextCursor).toBeDefined();
    expect(prefixCalls(executor)).toHaveLength(1);
    await app.close();
  });

  it('has no next page when every target of the read is held by a TEXT index alone', async () => {
    const { app } = await started(OWNED, [textIndex('Widget', 'widgetId'), textIndex('Widget', 'ownerName'), rangeIndex('Gadget', 'gadgetId')]);
    const answer = await first(app, { entityTypes: ['widget'] });
    expect(answer.startsWith?.notPaged).toEqual([{ entityType: 'widget', property: 'widgetId' }, { entityType: 'widget', property: 'ownerName' }]);
    expect(answer.startsWith?.count.quality).toBe('lowerBound');
    expect(answer.startsWith?.nextCursor).toBeUndefined();
    await app.close();
  });

  it('is not named when its rows were all read', async () => {
    const { app } = await started(OWNED.slice(0, 3), TEXT_ONLY);
    const answer = await first(app);
    expect(answer.startsWith?.notPaged).toBeUndefined();
    expect(answer.startsWith?.count).toEqual({ value: 3, quality: 'exact', scope: 'search:startsWith' });
    await app.close();
  });
});
