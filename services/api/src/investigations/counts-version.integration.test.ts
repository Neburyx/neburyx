import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppStore, type AppStore } from '../app-store.js';
import type { SavedAccess } from '../identity/saved-access.js';
import { uuidv7 } from '../identity/uuid.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { runCli } from '../testing/cli.js';
import { rows } from '../testing/database.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { contentHashOf, initialDraftDocuments } from './draft.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const entities = [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }];
const mapping = parseMapping(fileOf(baseSource({ id: 'demo', uri: 'neo4j+s://demo.example.test:7687', entities, relationships: [] })), 'neburyx.yaml');

let postgres: TestPostgres;
const stores: AppStore[] = [];
beforeAll(async () => {
  postgres = await startPostgres();
});
afterAll(async () => {
  await Promise.all(stores.map((store) => store.close()));
  await postgres.stop();
});

async function started(createdWith?: SavedAccess) {
  const database = await postgres.newDatabase();
  expect((await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done).code).toBe(0);
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  stores.push(store);
  await store.initialize();
  await store.syncSources(mapping.sources);
  const [owner] = await rows(database.ownerUrl, `SELECT id FROM users WHERE issuer = 'local'`);
  const ownerId = String(owner?.['id']);
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has no source');
  const investigationId = uuidv7();
  const documents = initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' });
  await store.createInvestigation({
    id: investigationId,
    sourceId: 'demo',
    sourceIdentityHash: identityHashOf(source),
    ownerId,
    title: 'Widget W-1',
    caseRef: null,
    startingEntityType: 'widget',
    startingStableId: 'W-1',
    draft: { id: uuidv7(), ...documents, mappingHash: 'm1', contentHash: contentHashOf(documents), nodeCount: 1, edgeCount: 0, countsPolicyVersion: 'investigator.g1.s0.m1', ...(createdWith === undefined ? {} : { access: createdWith }) },
  });
  const held = async () => (await rows(database.ownerUrl, `SELECT version, counts_policy_version FROM saved_views WHERE investigation_id = $1 AND kind = 'draft'`, [investigationId]))[0];
  const listed = async () => (await store.readLibrary((reader) => reader.listInvestigations({ ownerId, sourceIds: ['demo'], status: 'open', sourceId: undefined, text: undefined, limit: 10, after: undefined })))[0]?.countsPolicyVersion;
  const stored = async () => (await rows(database.ownerUrl, `SELECT kind, saved_access FROM saved_views WHERE investigation_id = $1 ORDER BY kind`, [investigationId])).map((row) => [row['kind'], row['saved_access']]);
  const save = async (expectedVersion: number, notes: string | null, mappingHash: string, countsPolicyVersion: string, access?: SavedAccess) =>
    store.saveDraft({ ...(access === undefined ? {} : { access }), investigationId, ownerId, expectedVersion, ...documents, notes, mappingHash, nodeCount: 1, edgeCount: 0, countsPolicyVersion, contentHashOf: ({ aiNotes }) => contentHashOf(documents, notes, aiNotes) });
  return { store, ownerId, investigationId, held, listed, save, stored };
}

const FIRST = 'investigator.g1.s0.m1';
const SECOND = 'investigator.g2.s0.m1';

describe('the version stored with the counts of a saved investigation, against Postgres', () => {
  it('is the one a new investigation was created under, and moves with a save that changes the content alone', async () => {
    const { held, listed, save } = await started();
    expect(await listed()).toBe(FIRST);
    // the same content, then the same content under another mapping
    await save(1, null, 'm1', SECOND);
    expect((await held())?.['counts_policy_version']).toBe(FIRST);
    await save(1, null, 'm2', SECOND);
    expect(await held()).toMatchObject({ version: 2, counts_policy_version: FIRST });
    await save(2, 'changed', 'm2', SECOND);
    expect(await held()).toMatchObject({ version: 3, counts_policy_version: SECOND });
    expect(await listed()).toBe(SECOND);
  });

  it('is kept by a named view and comes back with it on a restore', async () => {
    const { store, ownerId, investigationId, held, save } = await started();
    const viewId = uuidv7();
    await store.saveNamedView({ investigationId, ownerId, viewId, expectedDraftVersion: 1, name: 'As found', nameGenerated: false, notes: null, title: undefined, contentHashOf: ({ layout, queryContext, aiNotes }) => contentHashOf({ layout, queryContext }, null, aiNotes) });
    await expect(save(2, 'changed', 'm1', SECOND)).resolves.toMatchObject({ outcome: 'saved' });
    expect((await held())?.['counts_policy_version']).toBe(SECOND);
    await expect(store.restoreNamedView({ investigationId, viewId, ownerId, expectedDraftVersion: 3, beforeCommit: () => Promise.resolve() })).resolves.toMatchObject({ outcome: 'restored' });
    expect((await held())?.['counts_policy_version']).toBe(FIRST);
  });
});

describe('where the title of an investigation came from, against Postgres', () => {
  it('is generated at creation, typed after a rename or a view save that sets it, and unknown for a row from before', async () => {
    const { store, ownerId, investigationId } = await started();
    const source = async () => (await store.readInvestigation(investigationId, ownerId))?.investigation.titleSource;
    expect(await source()).toBe('generated');
    // the very text a generated title holds is a change like any other, so that the version says nothing of a guess
    await expect(store.renameInvestigation({ investigationId, ownerId, expectedVersion: 1, title: 'Widget W-1' })).resolves.toMatchObject({ outcome: 'renamed', row: { titleSource: 'typed', version: 2 } });
    expect(await source()).toBe('typed');
    await expect(store.renameInvestigation({ investigationId, ownerId, expectedVersion: 2, title: 'Widget W-1' })).resolves.toMatchObject({ outcome: 'unchanged', row: { version: 2 } });
    await expect(store.renameInvestigation({ investigationId, ownerId, expectedVersion: 2, title: 'Ring of three' })).resolves.toMatchObject({ outcome: 'renamed', row: { titleSource: 'typed', version: 3 } });
  });

  it('is typed after a view save that sets the title, on the owner’s list of views too', async () => {
    const { store, ownerId, investigationId } = await started();
    await expect(
      store.saveNamedView({ investigationId, ownerId, viewId: uuidv7(), expectedDraftVersion: 1, name: 'As found', nameGenerated: false, notes: null, title: { value: 'Ring of three', expectedInvestigationVersion: 1 }, contentHashOf: ({ layout, queryContext, aiNotes }) => contentHashOf({ layout, queryContext }, null, aiNotes) }),
    ).resolves.toMatchObject({ outcome: 'saved' });
    expect((await store.readInvestigation(investigationId, ownerId))?.investigation.titleSource).toBe('typed');
    const listed = await store.listOwnedViews({ ownerId, sourceIds: ['demo'], limit: 10, after: undefined });
    expect(listed.items.map((item) => item.investigation.titleSource)).toEqual(['typed']);
  });
});

describe('the access a saved view was made under, against Postgres', () => {
  const access = (masked: boolean): SavedAccess => ({ masked, sensitive: !masked, reveal: false, hiddenEntityTypes: masked ? ['widget'] : [], hiddenRelationshipTypes: [] });
  const WIDE = access(false);
  const NARROW = access(true);

  it('is stored with the draft of a new investigation', async () => {
    const { store, ownerId, investigationId, stored } = await started(WIDE);
    expect(await stored()).toEqual([['draft', WIDE]]);
    expect((await store.readInvestigation(investigationId, ownerId))?.draft.access).toEqual(WIDE);
  });

  it('is stored by a draft save, changed content or not, kept by a named view and brought back by its restore', async () => {
    const { store, ownerId, investigationId, stored, save } = await started();
    const viewId = uuidv7();
    const read = async () => (await store.readInvestigation(investigationId, ownerId))?.draft.access;
    expect(await stored()).toEqual([['draft', null]]);
    await expect(save(1, null, 'm1', FIRST, WIDE)).resolves.toMatchObject({ outcome: 'unchanged' });
    expect([await stored(), await read()]).toEqual([[['draft', WIDE]], WIDE]);
    await store.saveNamedView({ investigationId, ownerId, viewId, expectedDraftVersion: 1, name: 'As found', nameGenerated: false, notes: null, title: undefined, contentHashOf: ({ layout, queryContext, aiNotes }) => contentHashOf({ layout, queryContext }, null, aiNotes) });
    expect(await stored()).toEqual([['draft', WIDE], ['named', WIDE]]);
    await expect(save(2, 'changed', 'm1', SECOND, NARROW)).resolves.toMatchObject({ outcome: 'saved' });
    expect([await stored(), await read()]).toEqual([[['draft', NARROW], ['named', WIDE]], NARROW]);
    const restored = await store.restoreNamedView({ investigationId, viewId, ownerId, expectedDraftVersion: 3, beforeCommit: () => Promise.resolve() });
    expect(restored).toMatchObject({ outcome: 'restored', draft: { access: WIDE } });
    expect([await stored(), await read()]).toEqual([[['draft', WIDE], ['named', WIDE]], WIDE]);
  });
});
