import { rmSync } from 'node:fs';
import { communityDecision, investigationListResponseSchema, ownedViewListResponseSchema, type ProfileExtension } from '@neburyx/contracts';
import { z } from 'zod';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import { createRolePolicy } from '@neburyx/ee-policy';
import type { Principal, Seams } from '../seams/seams.js';
import { LOCAL_PRINCIPAL } from '../testing/gate.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { initialDraftDocuments } from './draft.js';
import { ruleDigestForTest } from '../testing/hidden-types-fixtures.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const entities = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId' },
  { type: 'vault', label: 'Vault', stable_id: 'vaultId' },
];
const source = (id: string) => baseSource({ id, uri: `neo4j+s://${id}.example.test:7687`, entities, relationships: [] });
const mapping = parseMapping(fileOf(source('north'), source('south')), 'neburyx.yaml');
const identityOf = (sourceId: string): string => {
  const found = mapping.sources.find((each) => each.id === sourceId);
  return found === undefined ? 'as-it-was' : identityHashOf(found);
};

/** Nothing of `north` of one type is shown to the person; `south` is read as a whole. */
const restrictingNorth: Seams['policy'] = {
  authorizeSource: () => Promise.resolve({ allowed: true }),
  decidePerson: () => Promise.resolve(communityDecision()),
  decideSource: ({ sourceId }) => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: sourceId === 'north' ? ['vault'] : [] }),
};
const signedIn: Principal = { ...LOCAL_PRINCIPAL, id: LOCAL_IDENTITY.principal.id, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'north', viewSensitive: false }, { sourceId: 'south', viewSensitive: false }, { sourceId: 'retired', viewSensitive: false }] };

let counter = 0;
function row(sourceId: string, title: string, overrides: Partial<InvestigationRow> = {}): InvestigationRow {
  counter += 1;
  const at = new Date(Date.UTC(2026, 10, 5, 12, 0, counter)).toISOString();
  return {
    id: `0192f000-0000-7000-8000-${String(counter).padStart(12, '0')}`,
    sourceId,
    sourceIdentityHash: identityOf(sourceId),
    ownerId: LOCAL_IDENTITY.principal.id,
    title,
    titleSource: 'generated',
    caseRef: null,
    startingEntityType: 'widget',
    startingStableId: `W-${counter}`,
    status: 'open',
    createdAt: at,
    lastEditedAt: at,
    closedAt: null,
    archivedAt: null,
    version: 1,
    ...overrides,
  };
}

async function started(seams: Seams) {
  const store = memoryAppStore();
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, gate: testSourceGate(mapping, { seams }).gate, declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'vault']), relationshipTypes: new Set(), ruleDigestOf: ruleDigestForTest }) });
  const list = async (query = '') => {
    const response = await app.inject({ method: 'GET', url: `/v1/investigations${query}` });
    expect(response.statusCode, response.body).toBe(200);
    return investigationListResponseSchema.parse(response.json());
  };
  /** Each row as `title / starting entity type`, newest first. */
  const shown = async (query = '') => (await list(query)).items.map((item) => `${item.title} / ${item.startingEntity?.entityType ?? '-'}`);
  return { app, store, list, shown };
}

const rows = () => [
  row('north', 'Widget Alder', { caseRef: 'CASE-1' }),
  row('north', 'My own plan', { titleSource: 'typed' }),
  row('north', 'Widget Birch', { titleSource: null }),
  row('south', 'Widget Cedar'),
];

describe('the list where something of a source is hidden', () => {
  it.each(['open', 'closed', 'archived'] as const)('shows no generated title, starting entity or count of an %s investigation on that source, and all of the others', async (status) => {
    const { app, store, list, shown } = await started({ ...communitySeams(), policy: restrictingNorth });
    store.investigations.push(...rows().map((each) => ({ ...each, status })));
    expect(await shown(`?status=${status}`)).toEqual(['Widget Cedar / widget', 'Investigation / -', 'My own plan / -', 'Investigation / -']);
    for (const item of (await list(`?status=${status}`)).items.filter((each) => each.sourceId === 'north')) expect([item.nodeCount, item.edgeCount]).toEqual([null, null]);
    await app.close();
  });

  it('names the owner of a signed-in person\'s row whose values are withheld, with no key another row has not', async () => {
    const role = createRolePolicy();
    // the role policy's answer for a signed-in person, with one type of `north` taken out of it
    const policy: Seams['policy'] = { ...role, decideSource: async (request) => ({ ...(await (role.decideSource?.(request) ?? Promise.reject(new Error('the role policy decides sources')))), ...(request.sourceId === 'north' ? { restrictedEntityTypes: ['vault'] } : {}) }) };
    const { app, store, list } = await started({ ...communitySeams(), policy, principals: { resolve: () => Promise.resolve(signedIn) } });
    store.investigations.push(...rows());
    const { items } = await list();
    const whole = items.find((item) => item.sourceId === 'south');
    const withheld = items.find((item) => item.title === 'Investigation');
    expect(withheld).toMatchObject({ sourceId: 'north', startingEntity: null, nodeCount: null, edgeCount: null, owner: { name: LOCAL_IDENTITY.principal.displayName } });
    expect(Object.keys(withheld ?? {}).sort()).toEqual(Object.keys(whole ?? {}).sort());
    await app.close();
  });

  it('matches a search against what each row shows, and counts the rows that match', async () => {
    const { app, store, list, shown } = await started({ ...communitySeams(), policy: restrictingNorth });
    store.investigations.push(...rows());
    for (const withheld of ['alder', 'birch', 'widget%20a']) expect([await shown(`?q=${withheld}`), (await list(`?q=${withheld}`)).matching.value]).toEqual([[], 0]);
    expect(await shown('?q=investigation')).toEqual(['Investigation / -', 'Investigation / -']);
    expect((await list('?q=investigation')).matching.value).toBe(2);
    expect(await shown('?q=own')).toEqual(['My own plan / -']);
    expect(await shown('?q=case-1')).toEqual(['Investigation / -']);
    expect(await shown('?q=cedar')).toEqual(['Widget Cedar / widget']);
    await app.close();
  });

  it('pages through the rows that match what is shown', async () => {
    const { app, store, list } = await started({ ...communitySeams(), policy: restrictingNorth });
    store.investigations.push(...rows());
    const first = await list('?q=investigation&limit=1');
    const second = await list(`?q=investigation&limit=1&cursor=${encodeURIComponent(first.nextCursor ?? '')}`);
    expect([...first.items, ...second.items].map((item) => item.title)).toEqual(['Investigation', 'Investigation']);
    expect(second.nextCursor).toBeNull();
    await app.close();
  });

  it('treats a deleted investigation the same way', async () => {
    const { app, store, shown } = await started({ ...communitySeams(), policy: restrictingNorth });
    const [deleted] = rows();
    if (deleted === undefined) throw new Error('there is a row');
    store.investigations.push(deleted);
    expect((await app.inject({ method: 'DELETE', url: `/v1/investigations/${deleted.id}`, headers: { 'if-match': '"1"' } })).statusCode).toBe(200);
    expect(await shown('?deleted=true')).toEqual(['Investigation / -']);
    expect(await shown('?deleted=true&q=alder')).toEqual([]);
    expect(await shown('?deleted=true&q=investigation')).toEqual(['Investigation / -']);
    await app.close();
  });
});

describe('the list of a signed-in person after a source was removed or re-pointed', () => {
  const changed = () => [row('retired', 'Widget Alder'), row('north', 'Widget Birch', { sourceIdentityHash: 'as-it-was' }), row('north', 'My own plan', { titleSource: 'typed', sourceIdentityHash: 'as-it-was' }), row('south', 'Widget Cedar')];

  it('shows no generated title, starting entity or count of those rows, and a search finds nothing of them', async () => {
    const seams = { ...communitySeams(), policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(signedIn) } };
    const { app, store, shown } = await started(seams);
    store.investigations.push(...changed());
    expect(await shown()).toEqual(['Widget Cedar / widget', 'My own plan / -', 'Investigation / -', 'Investigation / -']);
    expect(await shown('?q=alder')).toEqual([]);
    expect(await shown('?q=birch')).toEqual([]);
    expect(await shown('?q=cedar')).toEqual(['Widget Cedar / widget']);
    await app.close();
  });

  it('shows the plain title on a saved view of each of them', async () => {
    const seams = { ...communitySeams(), policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(signedIn) } };
    const { app, store } = await started(seams);
    const made = changed();
    store.investigations.push(...made);
    made.forEach((each, index) => store.namedViews.push({ id: `0192f000-0000-7000-9000-${String(index).padStart(12, '0')}`, investigationId: each.id, name: `View ${index}`, notes: null, ...initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' }), contentHash: 'c', createdAt: '2026-11-05T13:00:00.000Z', version: 1 }));
    const views = ownedViewListResponseSchema.parse((await app.inject({ url: '/v1/views' })).json());
    const titleOf = new Map(views.items.map((view) => [view.investigation.id, view.investigation.title]));
    expect(made.map((each) => titleOf.get(each.id))).toEqual(['Investigation', 'Investigation', 'My own plan', 'Widget Cedar']);
    await app.close();
  });

  it('shows them as before to a person no sign-in resolved', async () => {
    const { app, store, shown } = await started(communitySeams());
    store.investigations.push(...changed());
    expect(await shown()).toEqual(['Widget Cedar / widget', 'My own plan / widget', 'Widget Birch / widget', 'Widget Alder / widget']);
    await app.close();
  });
});

describe('the other places that show the title of an investigation', () => {
  const NAMED_AT = '2026-11-05T13:00:00.000Z';

  it('show the plain one for a saved view of an investigation the list withholds, in the saved views tab and in what chat and evidence packs take', async () => {
    let asked: readonly string[] = [];
    const extension: ProfileExtension = { name: 'probe', routeGroups: [{ routes: [{ method: 'GET', url: '/v1/probe', permission: 'principal', responseSchema: z.unknown(), handler: async (request) => ({ chat: await request.chatInvestigations?.(asked), labels: await request.investigationLabels?.(asked) }) }] }] };
    const seams = { ...communitySeams(), policy: restrictingNorth };
    const store = memoryAppStore();
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, gate: testSourceGate(mapping, { seams }).gate, extension, declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'vault']), relationshipTypes: new Set(), ruleDigestOf: ruleDigestForTest }) });
    const made = rows();
    store.investigations.push(...made);
    asked = made.map((each) => each.id);
    made.forEach((each, index) => store.namedViews.push({ id: `0192f000-0000-7000-9000-${String(index).padStart(12, '0')}`, investigationId: each.id, name: `View ${index}`, notes: null, ...initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' }), contentHash: 'c', createdAt: NAMED_AT, version: 1 }));

    const views = ownedViewListResponseSchema.parse((await app.inject({ url: '/v1/views' })).json());
    const titleOf = new Map(views.items.map((view) => [view.investigation.id, view.investigation.title]));
    const expected = ['Investigation', 'My own plan', 'Investigation', 'Widget Cedar'];
    expect(made.map((each) => titleOf.get(each.id))).toEqual(expected);

    const answered = (await app.inject({ url: '/v1/probe' })).json<{ chat: { id: string; title: string }[]; labels: { id: string; title: string }[] }>();
    for (const list of [answered.chat, answered.labels]) expect(made.map((each) => list.find((item) => item.id === each.id)?.title)).toEqual(expected);
    await app.close();
  });
});
