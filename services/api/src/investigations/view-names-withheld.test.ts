import { rmSync } from 'node:fs';
import { communityDecision, namedViewSchema, ownedViewListResponseSchema, saveViewResponseSchema, viewListResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { contentHashOf, initialDraftDocuments } from './draft.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const entities = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId' },
  { type: 'vault', label: 'Vault', stable_id: 'vaultId' },
];
const mapping = parseMapping(fileOf(baseSource({ id: 'north', uri: 'neo4j+s://north.example.test:7687', entities, relationships: [] })), 'neburyx.yaml');
const identity = identityHashOf(mapping.sources[0] ?? (() => { throw new Error('the mapping has no source'); })());

const ID = '0192f000-0000-7000-8000-000000000001';

async function started(start: 'widget' | 'vault', title: string) {
  const restricted: string[] = [];
  const seams: Seams = {
    ...communitySeams(),
    policy: {
      authorizeSource: () => Promise.resolve({ allowed: true }),
      decidePerson: () => Promise.resolve(communityDecision()),
      decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: [...restricted] }),
    },
  };
  const store = memoryAppStore();
  const at = new Date(Date.UTC(2026, 10, 5, 12)).toISOString();
  const row: InvestigationRow = { id: ID, sourceId: 'north', sourceIdentityHash: identity, ownerId: LOCAL_IDENTITY.principal.id, title, titleSource: 'generated', caseRef: null, startingEntityType: start, startingStableId: 'X-1', status: 'open', createdAt: at, lastEditedAt: at, closedAt: null, archivedAt: null, version: 1 };
  const documents = initialDraftDocuments({ entityType: start, stableId: 'X-1' });
  store.investigations.push(row);
  store.drafts.push({ id: '0192f000-0000-7000-8000-0000000000d1', version: 1, notes: null, basedOnViewId: null, ...documents, mappingHash: 'm1', investigationId: ID, contentHash: contentHashOf(documents) });
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, gate: testSourceGate(mapping, { seams }).gate, declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'vault']), relationshipTypes: new Set() }) });

  let draftVersion = 1;
  const save = async (name: string, retitle: object = {}) => {
    const response = await app.inject({ method: 'POST', url: `/v1/investigations/${ID}/views`, headers: { 'if-match': `"${draftVersion}"` }, payload: { name, notes: null, ...retitle } });
    expect(response.statusCode, response.body).toBeLessThan(300);
    const saved = saveViewResponseSchema.parse(response.json());
    draftVersion = saved.draft.version;
    return saved.view;
  };
  const retitle = async (to: string) => {
    const response = await app.inject({ method: 'PUT', url: `/v1/investigations/${ID}`, payload: { title: to, expectedVersion: 1 } });
    expect(response.statusCode, response.body).toBe(200);
  };
  const rename = async (viewId: string, name: string, version: number) => {
    const response = await app.inject({ method: 'PUT', url: `/v1/investigations/${ID}/views/${viewId}`, headers: { 'if-match': `"${version}"` }, payload: { name } });
    expect(response.statusCode, response.body).toBe(200);
    return namedViewSchema.parse(response.json());
  };
  /** The names of the views of the investigation, then of the list across investigations, each by when it was saved. */
  const listed = async () => {
    const own = await app.inject({ method: 'GET', url: `/v1/investigations/${ID}/views` });
    const all = await app.inject({ method: 'GET', url: '/v1/views' });
    const savedAt = (id: string): number => store.namedViews.findIndex((view) => view.id === id);
    const inOrder = (items: readonly { readonly id: string; readonly name: string }[]) => [...items].sort((left, right) => savedAt(left.id) - savedAt(right.id)).map((item) => item.name);
    return { investigation: inOrder(viewListResponseSchema.parse(own.json()).items), everywhere: inOrder(ownedViewListResponseSchema.parse(all.json()).items) };
  };
  return { app, store, save, retitle, rename, listed, hide: () => void restricted.push('vault') };
}

/** The same work on an investigation that starts at a hidden type and on one that starts elsewhere, where the type is hidden all the same. */
const starts = [
  ['a hidden start', 'vault', 'Vault X-1'],
  ['a hidden type that is not the start', 'widget', 'Widget X-1'],
] as const;

describe.each(starts)('the names of saved views with %s', (_what, start, made) => {
  it('answers the made title as the plain one on every answer that carries a name, and keeps what a person wrote', async () => {
    const { app, store, save, rename, listed, hide } = await started(start, made);
    const atDefault = await save(made);
    await save('Before the call');
    await save(`${made} again`);
    expect((await listed()).investigation).toEqual([made, 'Before the call', `${made} again`]);

    hide();
    const names = ['Investigation', 'Before the call', `${made} again`];
    expect(await listed()).toEqual({ investigation: names, everywhere: names });
    expect((await save(made)).name).toBe('Investigation');
    expect((await rename(atDefault.id, made, 1)).name).toBe('Investigation');
    expect(store.namedViews.map((view) => view.name)).toEqual([made, 'Before the call', `${made} again`, made]);
    await app.close();
  });

  it('still does so once the investigation was named by a person, also for a title the type was called by then', async () => {
    const then = `Former ${made}`;
    const { app, save, retitle, listed, hide } = await started(start, then);
    await save(then);
    await retitle('Ring of three');
    await save('Ring of three');
    hide();
    const names = ['Investigation', 'Ring of three'];
    expect(await listed()).toEqual({ investigation: names, everywhere: names });
    await app.close();
  });

  it('does so for a view saved before the mark was kept, by making the title again', async () => {
    const { app, store, save, retitle, listed, hide } = await started(start, made);
    await save(made);
    await retitle('Ring of three');
    store.namedViews.splice(0, 1, ...store.namedViews.map(({ nameGenerated: _nameGenerated, ...view }) => view));
    hide();
    expect(await listed()).toEqual({ investigation: ['Investigation'], everywhere: ['Investigation'] });
    await app.close();
  });

  it('shows a name a person gave the view in its place, and a save that names the investigation is theirs', async () => {
    const { app, save, rename, listed, hide } = await started(start, made);
    const atDefault = await save(made);
    await rename(atDefault.id, 'After the call', 1);
    await save('Second look', { title: 'Second look', expectedInvestigationVersion: 1 });
    hide();
    const names = ['After the call', 'Second look'];
    expect(await listed()).toEqual({ investigation: names, everywhere: names });
    await app.close();
  });
});
