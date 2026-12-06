import { rmSync } from 'node:fs';
import { expandPageSchema, expandResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { EXPAND_NEIGHBORS_ID } from '../gate/templates/expand-neighbors.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryAppStore } from '../testing/app-store.js';
import { entityRows } from '../testing/entity-fixtures.js';
import { plainNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { onlineIndexesOf, schemaAnswer, withSchema } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

/** Two sources with different entity vocabularies: the index is the same on both. */
const packs = [
  { id: 'demo', hub: 'hub', leaf: 'leaf', other: 'other', hubLabel: 'Hub', leafLabel: 'Leaf', hubKey: 'hubId', leafKey: 'leafId', otherKey: 'otherId' },
  { id: 'demo', hub: 'depot', leaf: 'crate', other: 'courier', hubLabel: 'Depot', leafLabel: 'Crate', hubKey: 'depotId', leafKey: 'crateId', otherKey: 'courierId' },
] as const;

type Pack = (typeof packs)[number];

const mappingOf = (pack: Pack) =>
  parseMapping(
    fileOf(
      baseSource({
        id: pack.id,
        entities: [
          { type: pack.hub, label: pack.hubLabel, stable_id: pack.hubKey },
          { type: pack.leaf, label: pack.leafLabel, stable_id: pack.leafKey, filterable: ['band'], sortable: ['rating'] },
          { type: pack.other, label: 'Other', stable_id: pack.otherKey },
        ],
        relationships: [
          { type: 'LINKED', from: pack.hub, to: pack.leaf, stable_id: 'relId', observed_at: 'seenAt' },
          { type: 'MET', from: pack.hub, to: pack.other },
        ],
      }),
    ),
    'neburyx.yaml',
  );

async function started(pack: Pack, answer: (call: ExecuteCall) => ExecuteOutcome) {
  const mapping = mappingOf(pack);
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const hub = plainNode([pack.hubLabel], { [pack.hubKey]: 'H-1' }, 'e-hub');
  const respond = (call: ExecuteCall): Promise<ExecuteOutcome> => (call.templateId === 'entity-load' ? Promise.resolve(entityRows(hub)) : Promise.resolve(answer(call)));
  const executor = new TestExecutor(withSchema(() => schemaAnswer(onlineIndexesOf(source)), respond));
  const seams = communitySeams();
  const parts = testSourceGate(mapping, { executor, seams });
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate: parts.gate, seams });
  return { app, executor, hub };
}

/** Three relationships for each type, so every page of a page size of two has more. */
const threeRows = (pack: Pack, hub: ReturnType<typeof plainNode>) => (call: ExecuteCall): ExecuteOutcome => {
  const other = call.parameters['neighborType'] === pack.other;
  const label = other ? 'Other' : pack.leafLabel;
  const key = other ? pack.otherKey : pack.leafKey;
  return {
    status: 'rows',
    rows: Array.from({ length: 3 }, (_, index) => {
      const far = plainNode([label], { [key]: `n${index}` }, `e-n${index}`);
      return { a: hub, m: far, rel: plainRelationship(other ? 'MET' : 'LINKED', hub, far, { relId: `r${index}` }, `rel-${index}`), phase: other ? 3 : 2, ts: null, id: `r${index}`, rtype: other ? 'MET' : 'LINKED', dir: 'out', ntype: other ? pack.other : null, flag: null, members: 1, first: null };
    }),
  };
};

type Started = Awaited<ReturnType<typeof started>>;
const post = (app: Started['app'], body: object) => app.inject({ method: 'POST', url: '/v1/graph/expand', payload: body });
const requestOf = (pack: Pack, extra: Record<string, unknown> = {}) => ({ sourceId: pack.id, ref: { entityType: pack.hub, stableId: 'H-1' }, neighborTypes: [pack.leaf], limit: 2, ...extra });
const readsOf = (executor: TestExecutor) => executor.calls.filter((call) => call.templateId === EXPAND_NEIGHBORS_ID);

describe.each(packs)('the page index of an expansion ($leaf)', (pack) => {
  const run = async () => {
    const hub = plainNode([pack.hubLabel], { [pack.hubKey]: 'H-1' }, 'e-hub');
    return started(pack, threeRows(pack, hub));
  };

  it('numbers the pages of a type 1, 2, 3 as they are read with each cursor', async () => {
    const { app } = await run();
    const first = expandResponseSchema.parse((await post(app, requestOf(pack))).json());
    expect(first.pages[0]?.pageIndex).toBe(1);
    const second = expandResponseSchema.parse((await post(app, requestOf(pack, { cursors: { [pack.leaf]: first.pages[0]?.nextCursor } }))).json());
    expect(second.pages[0]?.pageIndex).toBe(2);
    const third = expandResponseSchema.parse((await post(app, requestOf(pack, { cursors: { [pack.leaf]: second.pages[0]?.nextCursor } }))).json());
    expect(third.pages[0]?.pageIndex).toBe(3);
    await app.close();
  });

  it('counts each type on its own: a type read for the first time in a later request is on page 1, and the type that was continued goes on', async () => {
    const { app } = await run();
    const first = expandResponseSchema.parse((await post(app, requestOf(pack, { neighborTypes: [pack.leaf, pack.other] }))).json());
    expect(first.pages.map((page) => page.pageIndex)).toEqual([1, 1]);
    const next = expandResponseSchema.parse((await post(app, requestOf(pack, { neighborTypes: [pack.other, pack.leaf], cursors: { [pack.leaf]: first.pages[0]?.nextCursor } }))).json());
    expect(next.pages.map((page) => [page.neighborType, page.pageIndex])).toEqual([[pack.other, 1], [pack.leaf, 2]]);
    await app.close();
  });

  it('starts again at 1 for a changed filter, and refuses the old cursor or the cursor of another type with CURSOR_INVALIDATED and no read', async () => {
    const { app, executor } = await run();
    const first = expandResponseSchema.parse((await post(app, requestOf(pack, { neighborTypes: [pack.leaf, pack.other] }))).json());
    const cursor = first.pages[0]?.nextCursor ?? '';
    const band = [{ on: 'neighbor', property: 'band', op: 'eq', value: { kind: 'text', value: 'x' } }];
    executor.calls.length = 0;
    const filtered = expandResponseSchema.parse((await post(app, requestOf(pack, { filters: band }))).json());
    expect(filtered.pages[0]?.pageIndex).toBe(1);
    executor.calls.length = 0;
    const old = await post(app, requestOf(pack, { filters: band, cursors: { [pack.leaf]: cursor } }));
    expect(old.statusCode).toBe(409);
    expect(old.json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
    const foreign = await post(app, requestOf(pack, { neighborTypes: [pack.other], cursors: { [pack.other]: cursor } }));
    expect(foreign.statusCode).toBe(409);
    expect(readsOf(executor)).toEqual([]);
    await app.close();
  });

  it('gives the page of a type that is not read, because no asked relationship type joins it, the index 1 and makes no read for it', async () => {
    const { app, executor } = await run();
    executor.calls.length = 0;
    const answer = expandResponseSchema.parse((await post(app, requestOf(pack, { neighborTypes: [pack.leaf, pack.other], relTypes: ['MET'] }))).json());
    expect(answer.pages[0]).toMatchObject({ neighborType: pack.leaf, returned: 0, hasMore: false, pageIndex: 1 });
    expect(answer.pages[1]?.pageIndex).toBe(1);
    expect(readsOf(executor).map((call) => call.parameters['neighborType'])).toEqual([pack.other]);
    await app.close();
  });

  it.each([
    ['window', { window: { days: 7 } }, { window: { days: 30 } }],
    ['rank', { rank: { on: 'neighbor', property: 'rating', order: 'asc' } }, { rank: { on: 'neighbor', property: 'rating', order: 'desc' } }],
  ])('starts again at 1 for a changed %s, and refuses the old cursor sent with it, before any read', async (_name, was, changed) => {
    const { app, executor } = await run();
    const first = expandResponseSchema.parse((await post(app, requestOf(pack, was))).json());
    expect(first.pages[0]?.pageIndex).toBe(1);
    const second = expandResponseSchema.parse((await post(app, requestOf(pack, { ...was, cursors: { [pack.leaf]: first.pages[0]?.nextCursor } }))).json());
    expect(second.pages[0]?.pageIndex).toBe(2);
    const fresh = expandResponseSchema.parse((await post(app, requestOf(pack, changed))).json());
    expect(fresh.pages[0]?.pageIndex).toBe(1);
    executor.calls.length = 0;
    const old = await post(app, requestOf(pack, { ...changed, cursors: { [pack.leaf]: second.pages[0]?.nextCursor } }));
    expect(old.statusCode).toBe(409);
    expect(old.json()).toMatchObject({ error: { code: 'CURSOR_INVALIDATED' } });
    expect(readsOf(executor)).toEqual([]);
    await app.close();
  });

  it('answers a page whose next position is over the value bound as withheld, with its own index and no cursor', async () => {
    const hub = plainNode([pack.hubLabel], { [pack.hubKey]: 'H-1' }, 'e-hub');
    const { app } = await started(pack, (call) => {
      const rows = (threeRows(pack, hub)(call) as unknown as { rows: Record<string, unknown>[] }).rows.map((row) => ({ ...row, sv: 'z'.repeat(5000) }));
      return { status: 'rows', rows } as ExecuteOutcome;
    });
    const answer = expandResponseSchema.parse((await post(app, requestOf(pack, { rank: { on: 'neighbor', property: 'rating', order: 'asc' } }))).json());
    expect(answer.pages[0]).toMatchObject({ hasMore: true, nextPageWithheld: true, pageIndex: 1 });
    expect(answer.pages[0]?.nextCursor).toBeUndefined();
    await app.close();
  });
});

describe('the page index in the contract', () => {
  const page = { neighborType: 'leaf', returned: 0, hasMore: false, matchingTotal: { value: 0, quality: 'exact', scope: 'x' } };

  it.each([[1], [2], [Number.MAX_SAFE_INTEGER]])('accepts %s', (pageIndex) => {
    expect(expandPageSchema.safeParse({ ...page, pageIndex }).success).toBe(true);
  });

  it.each([[0], [-1], [1.5], ['1'], [null], [Number.MAX_SAFE_INTEGER + 2]])('rejects %s', (pageIndex) => {
    expect(expandPageSchema.safeParse({ ...page, pageIndex }).success).toBe(false);
  });

  it('accepts a page with no index', () => {
    expect(expandPageSchema.safeParse(page).success).toBe(true);
  });
});
