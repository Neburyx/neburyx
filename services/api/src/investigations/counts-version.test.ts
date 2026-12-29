import { rmSync } from 'node:fs';
import { investigationListResponseSchema } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal, Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { LOCAL_PRINCIPAL, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const source = baseSource({ id: 'north', uri: 'neo4j+s://north.example.test:7687', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [] });
const mapping = parseMapping(fileOf(source), 'neburyx.yaml');

type Grants = NonNullable<Principal['grants']>;
const grants = (viewSensitive: boolean): Grants => [{ sourceId: 'north', viewSensitive }];
const person = (over: Partial<Principal> = {}): Principal => ({ ...LOCAL_PRINCIPAL, id: LOCAL_IDENTITY.principal.id, role: 'investigator', grantsVersion: 1, grants: grants(false), ...over });

async function started(policy: Seams['policy'] = createRolePolicy(), asked: { readonly person?: Principal; readonly mask?: boolean } = {}) {
  const [configured] = mapping.sources;
  if (configured === undefined) throw new Error('the mapping has no source');
  const who = { person: asked.person ?? person() };
  const seams: Seams = { ...communitySeams(), policy, principals: { resolve: () => Promise.resolve(who.person) } };
  const store = memoryAppStore();
  const executor = new TestExecutor(withOnlineIndexes(configured, () => Promise.resolve(entityRows(plainNode(['Widget'], { widgetId: 'W-1' })))));
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, gate: testSourceGate(mapping, { executor, seams }).gate });
  const open = (mask = asked.mask) => app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'north', caseRef: 'CASE-1', entity: { sourceId: 'north', entityType: 'widget', stableId: 'W-1' }, ...(mask === undefined ? {} : { mask }) } });
  const created = await open();
  expect(created.statusCode).toBe(201);
  const id = created.json<{ investigation: { id: string } }>().investigation.id;
  const nodes = (ids: readonly string[]) => ({
    notes: null,
    layout: { schemaVersion: 1, layout: 'force', nodes: ids.map((nodeId) => ({ t: 'widget', id: nodeId, pinned: false, hidden: false, groupId: null })), edges: [], groups: [] },
    queryContext: { schemaVersion: 1, loaded: { nodes: ids.map((nodeId) => ({ t: 'widget', id: nodeId })), edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } },
  });
  const save = async (version: number, ids: readonly string[], afterRead: () => void = () => undefined) => {
    // a signed-in person's save says which read of the draft it was made from
    const { basis } = (await app.inject({ method: 'GET', url: `/v1/investigations/${id}` })).json<{ basis: string }>();
    afterRead();
    const answer = await app.inject({ method: 'PUT', url: `/v1/investigations/${id}/draft`, headers: { 'if-match': `"${version}"` }, payload: { ...nodes(ids), basis } });
    expect(answer.statusCode).toBe(200);
  };
  const shownCounts = async () => {
    const [item] = investigationListResponseSchema.parse((await app.inject({ method: 'GET', url: '/v1/investigations' })).json()).items;
    return [item?.nodeCount, item?.edgeCount];
  };
  return { app, who, store, open, save, shownCounts };
}

const AFTER: readonly (readonly [string, Principal])[] = [
  ['the role changed', person({ role: 'administrator' })],
  ['a grant changed', person({ grantsVersion: 2 })],
  ['the sensitive-properties grant was given', person({ grantsVersion: 2, grants: grants(true) })],
];

describe('the counts a list shows for a saved investigation', () => {
  it('shows the counts of a new investigation and of a changed draft under the version they were written with', async () => {
    const { app, store, save, shownCounts } = await started();
    expect(store.drafts[0]?.counts).toEqual({ nodeCount: 1, edgeCount: 0, countsPolicyVersion: 'investigator.g1.s0.m1' });
    expect(await shownCounts()).toEqual([1, 0]);
    await save(1, ['W-1', 'W-2']);
    expect(await shownCounts()).toEqual([2, 0]);
    await app.close();
  });

  it.each(AFTER)('shows no count once %s', async (_name, after) => {
    const { app, who, shownCounts } = await started();
    who.person = after;
    expect(await shownCounts()).toEqual([null, null]);
    await app.close();
  });

  it('keeps the stored version when the investigation is opened again', async () => {
    const { app, who, store, open } = await started();
    who.person = person({ grantsVersion: 2 });
    expect((await open()).statusCode).toBe(200);
    expect(store.drafts[0]?.counts?.countsPolicyVersion).toBe('investigator.g1.s0.m1');
    await app.close();
  });

  it('takes the version of the writer of a save that changes the content, and only of that one', async () => {
    const { app, who, store, save, shownCounts } = await started();
    await save(1, ['W-1', 'W-2']);
    who.person = person({ grantsVersion: 2 });
    await save(2, ['W-1', 'W-2']);
    expect(store.drafts[0]?.counts?.countsPolicyVersion).toBe('investigator.g1.s0.m1');
    expect(await shownCounts()).toEqual([null, null]);
    await save(2, ['W-1', 'W-2', 'W-3']);
    expect(await shownCounts()).toEqual([3, 0]);
    await app.close();
  });

  it('stamps a save with the version of the decision its access was judged under, not of one asked for again', async () => {
    const role = createRolePolicy();
    const { decideSource } = role;
    if (decideSource === undefined) throw new Error('the policy under test decides the source');
    // counted from the save on: every decision after its first has the sensitive-properties grant
    let asked: number | undefined;
    const { app, store, save } = await started({
      ...role,
      decideSource: (request) => {
        if (asked !== undefined) asked += 1;
        return decideSource(asked !== undefined && asked > 1 ? { ...request, principal: { ...request.principal, grants: grants(true) } } : request);
      },
    });
    await save(1, ['W-1', 'W-2'], () => {
      asked = 0;
    });
    expect(store.drafts[0]?.counts?.countsPolicyVersion).toBe('investigator.g1.s0.m1');
    await app.close();
  });

  it('shows no count stored as `none` to a signed-in person', async () => {
    const { app, store, shownCounts } = await started();
    const [draft] = store.drafts;
    if (draft?.counts === undefined) throw new Error('the draft holds no counts');
    draft.counts = { ...draft.counts, countsPolicyVersion: 'none' };
    expect(await shownCounts()).toEqual([null, null]);
    await app.close();
  });

  it('shows no count of a source that is no longer configured to a signed-in person who holds its grant', async () => {
    const { app, who, store, shownCounts } = await started();
    who.person = person({ grants: [...grants(false), { sourceId: 'retired', viewSensitive: false }] });
    const [row] = store.investigations;
    const [draft] = store.drafts;
    if (row === undefined || draft?.counts === undefined) throw new Error('nothing was stored');
    store.investigations[0] = { ...row, sourceId: 'retired' };
    draft.counts = { ...draft.counts, countsPolicyVersion: 'none' };
    expect(await shownCounts()).toEqual([null, null]);
    await app.close();
  });

  it.each([
    ['is no longer configured', { sourceId: 'retired' }],
    ['points at another database now', { sourceIdentityHash: 'as-it-was' }],
  ] as const)('shows no count of a source that %s to a person no sign-in resolved either, whose version is unchanged', async (_name, changed) => {
    const seams = communitySeams();
    const store = memoryAppStore();
    const executor = new TestExecutor(withOnlineIndexes(mapping.sources[0] ?? (() => { throw new Error('the mapping has no source'); })(), () => Promise.resolve(entityRows(plainNode(['Widget'], { widgetId: 'W-1' })))));
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, gate: testSourceGate(mapping, { executor, seams }).gate });
    const counts = async () => {
      const [item] = investigationListResponseSchema.parse((await app.inject({ method: 'GET', url: '/v1/investigations' })).json()).items;
      return [item?.nodeCount, item?.edgeCount];
    };
    expect((await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'north', caseRef: 'CASE-1', entity: { sourceId: 'north', entityType: 'widget', stableId: 'W-1' } } })).statusCode).toBe(201);
    expect(await counts()).toEqual([1, 0]);
    const [row] = store.investigations;
    if (row === undefined) throw new Error('nothing was stored');
    store.investigations[0] = { ...row, ...changed };
    expect(await counts()).toEqual([null, null]);
    await app.close();
  });
});

describe('the counts of an investigation where only the mask a person asks for differs', () => {
  it('are stored the same, under the same version, whichever mask is asked when it is made and when it is opened again', async () => {
    // with the reveal on, a holder of the grant is shown the values when they ask for no mask, and not when they ask for one
    const holder = person({ grants: grants(true) });
    const masked = await started(createRolePolicy({ reveal: true }), { person: holder, mask: true });
    const plain = await started(createRolePolicy({ reveal: true }), { person: holder, mask: false });
    expect((await masked.open(false)).statusCode).toBe(200);
    expect((await plain.open(true)).statusCode).toBe(200);
    for (const each of [masked, plain]) {
      expect(each.store.drafts.map((draft) => draft.counts)).toEqual([{ nodeCount: 1, edgeCount: 0, countsPolicyVersion: 'investigator.g1.s1.m1' }]);
      expect(await each.shownCounts()).toEqual([1, 0]);
      await each.app.close();
    }
  });
});
