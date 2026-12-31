import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal, Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryAppStore, type MemoryNamedView } from '../testing/app-store.js';
import { changingRule } from '../testing/changing-rule.js';
import { LOCAL_PRINCIPAL, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const entities = [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }, { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId' }];
const source = (id: string) => baseSource({ id, uri: `neo4j+s://${id}.example.test:7687`, entities, relationships: [] });
const mapping = parseMapping(fileOf(source('north'), source('east'), source('west')), 'neburyx.yaml');

type Grants = NonNullable<Principal['grants']>;
const granted = (...sourceIds: readonly string[]): Grants => sourceIds.map((sourceId) => ({ sourceId, viewSensitive: false }));
const person = (over: Partial<Principal> = {}): Principal => ({ ...LOCAL_PRINCIPAL, id: LOCAL_IDENTITY.principal.id, role: 'investigator', grantsVersion: 1, grants: granted('north', 'west'), ...over });

const CHANGES: readonly (readonly [string, Principal])[] = [
  ['the role changed', person({ role: 'administrator' })],
  ['a grant changed', person({ grantsVersion: 2 })],
  ['the sensitive-properties grant of one source changed', person({ grantsVersion: 2, grants: [{ sourceId: 'north', viewSensitive: true }, ...granted('west')] })],
  ['a source was gained', person({ grantsVersion: 2, grants: granted('north', 'west', 'east') })],
  ['a source was lost', person({ grantsVersion: 2, grants: granted('north') })],
];

let counter = 0;
const nextId = (): string => `0192f000-0000-7000-8000-${String((counter += 1)).padStart(12, '0')}`;

function investigation(minutes: number): InvestigationRow {
  const [north] = mapping.sources;
  if (north === undefined) throw new Error('the mapping has no source');
  const at = new Date(Date.UTC(2026, 10, 5, 12, minutes)).toISOString();
  return { id: nextId(), sourceId: 'north', sourceIdentityHash: identityHashOf(north), ownerId: LOCAL_IDENTITY.principal.id, title: `Widget W-${minutes}`, caseRef: null, startingEntityType: 'widget', startingStableId: `W-${minutes}`, status: 'open', createdAt: at, lastEditedAt: at, closedAt: null, archivedAt: null, version: 1 };
}

function view(owner: InvestigationRow, seconds: number): MemoryNamedView {
  return { id: nextId(), investigationId: owner.id, name: `View ${seconds}`, notes: '', layout: { schemaVersion: 1, layout: 'force', nodes: [], edges: [], groups: [] }, queryContext: { schemaVersion: 1, loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } }, contentHash: 'hash', createdAt: new Date(Date.UTC(2026, 10, 5, 13, 0, seconds)).toISOString(), version: 1 };
}

async function started() {
  const who = { person: person() };
  const rule = changingRule(mapping);
  const seams: Seams = { ...communitySeams(), policy: rule.policy, principals: { resolve: () => Promise.resolve(who.person) } };
  const store = memoryAppStore();
  const executor = new TestExecutor(() => Promise.reject(new Error('a list reads no source')));
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, declaredTypesOf: rule.declaredTypesOf, gate: testSourceGate(mapping, { executor, seams, declaredTypesOf: rule.declaredTypesOf }).gate });
  const [first, second, deletedOne, deletedTwo] = [investigation(1), investigation(2), investigation(3), investigation(4)];
  store.investigations.push(first, second, deletedOne, deletedTwo);
  store.namedViews.push(view(first, 1), view(first, 2));
  store.drafts.push({ id: nextId(), version: 1, notes: null, basedOnViewId: null, mappingHash: mapping.sources[0]?.configHash ?? '', layout: { schemaVersion: 1, layout: 'force', nodes: [], edges: [], groups: [] }, queryContext: { schemaVersion: 1, loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } }, investigationId: first.id, contentHash: 'hash' });
  for (const gone of [deletedOne, deletedTwo]) await store.deleteInvestigation({ investigationId: gone.id, ownerId: gone.ownerId, expectedVersion: 1, retentionDays: async () => 30, beforeCommit: () => Promise.resolve() });
  const get = (url: string) => app.inject({ method: 'GET', url });
  /** The cursor of the first page of one item, and what asking for the page after it answers. */
  const paged = async (path: string) => {
    const joined = path.includes('?') ? '&' : '?';
    const cursor = (await get(`${path}${joined}limit=1`)).json<{ nextCursor: string }>().nextCursor;
    expect(cursor).toEqual(expect.any(String));
    return async () => {
      const answer = await get(`${path}${joined}limit=1&cursor=${encodeURIComponent(cursor)}`);
      return answer.statusCode === 200 ? 'next page' : answer.json<{ error: { code: string } }>().error.code;
    };
  };
  const lists = { investigations: '/v1/investigations', ofOneSource: '/v1/investigations?source=north', deleted: '/v1/investigations?deleted=true', views: '/v1/views', viewsOfOne: `/v1/investigations/${first.id}/views` };
  return { app, who, rule, paged, lists };
}

const LISTS = ['investigations', 'ofOneSource', 'deleted', 'views', 'viewsOfOne'] as const;

describe('a page of a list of the person\'s saved work and their access', () => {
  it.each(LISTS)('gives the next page of %s while the decisions are unchanged', async (list) => {
    const { app, paged, lists } = await started();
    const next = await paged(lists[list]);
    expect(await next()).toBe('next page');
    await app.close();
  });

  it.each(LISTS.filter((list) => list !== 'viewsOfOne').flatMap((list) => CHANGES.map(([name, after]) => [list, name, after] as const)))('ends the pages of %s once %s', async (list, _name, after) => {
    const { app, who, paged, lists } = await started();
    const next = await paged(lists[list]);
    who.person = after;
    expect(await next()).toBe('CURSOR_INVALIDATED');
    await app.close();
  });

  it.each(CHANGES.slice(0, 3))('ends the pages of one investigation\'s views once %s', async (_name, after) => {
    const { app, who, paged, lists } = await started();
    const next = await paged(lists.viewsOfOne);
    who.person = after;
    expect(await next()).toBe('CURSOR_INVALIDATED');
    await app.close();
  });

  it.each(LISTS)('ends the pages of %s once a rule hides something on a source', async (list) => {
    const { app, rule, paged, lists } = await started();
    const next = await paged(lists[list]);
    rule.change({ entityTypes: ['gadget'], relationshipTypes: [] });
    expect(await next()).toBe('CURSOR_INVALIDATED');
    rule.change();
    expect(await next()).toBe('next page');
    await app.close();
  });

  it('answers the views of an investigation as not found once the grant on its source was removed', async () => {
    const { app, who, paged, lists } = await started();
    const next = await paged(lists.viewsOfOne);
    who.person = person({ grantsVersion: 2, grants: granted('west') });
    expect(await next()).toBe('NOT_FOUND');
    await app.close();
  });
});
