import { rmSync } from 'node:fs';
import { investigationResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { MappingModel } from '../mapping/model.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import { LOCAL_IDENTITY, memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { mappingOf } from '../testing/gate-fixtures.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { baseSource, firstSource } from '../testing/mapping.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const ME = LOCAL_IDENTITY.principal.id;

/** One source in two vocabularies: the type a test hides, the relationship types and rules that reach it, and the properties only it and they have. */
const VOCABULARIES = [
  { plain: 'person', Plain: 'Person', item: 'item', Item: 'Item', hidden: 'vault', Hidden: 'Vault', knows: 'KNOWS', owns: 'OWNS', keptIn: 'KEPT_IN', opens: 'OPENS', viaItem: 'through-item', viaHidden: 'through-vault', hiddenKey: 'vaultCode', linkKey: 'keyNo' },
  { plain: 'pilot', Plain: 'Pilot', item: 'crate', Item: 'Crate', hidden: 'hangar', Hidden: 'Hangar', knows: 'FLIES_WITH', owns: 'HOLDS', keptIn: 'STORED_AT', opens: 'ENTERS', viaItem: 'shared-crate', viaHidden: 'shared-hangar', hiddenKey: 'bayCode', linkKey: 'badgeNo' },
] as const;
type Words = (typeof VOCABULARIES)[number];

const HIDDEN_ID = 'S-900';

function mappingFor(words: Words, plainFilterable: readonly string[] = ['tier']): MappingModel {
  return mappingOf(
    baseSource({
      id: 'demo',
      synthetic: true,
      entities: [
        { type: words.plain, label: words.Plain, stable_id: 'id', search: ['id'], filterable: [...plainFilterable] },
        { type: words.item, label: words.Item, stable_id: 'id', search: ['id'] },
        { type: words.hidden, label: words.Hidden, stable_id: 'id', search: ['id'], filterable: [words.hiddenKey] },
      ],
      relationships: [
        { type: words.knows, from: words.plain, to: words.plain },
        { type: words.owns, from: words.plain, to: words.item, stable_id: 'ownId' },
        { type: words.owns, from: words.plain, to: words.hidden, filterable: [words.linkKey] },
        { type: words.keptIn, from: words.item, to: words.hidden },
        { type: words.opens, from: words.plain, to: words.hidden, filterable: [words.linkKey] },
      ],
      derived: [
        { id: words.viaItem, from: words.plain, to: words.plain, via: [words.owns, words.item, words.owns], rule_version: 1 },
        { id: words.viaHidden, from: words.plain, to: words.plain, via: [words.owns, words.item, words.keptIn, words.hidden, words.opens], rule_version: 1 },
      ],
    }),
  );
}

async function started(words: Words, hidden: Hidden, store: MemoryAppStore, options: { readonly node?: 'plain' | 'hidden'; readonly mapping?: MappingModel } = {}) {
  const mapping = options.mapping ?? mappingFor(words);
  const node = options.node === 'hidden' ? plainNode([words.Hidden], { id: HIDDEN_ID }) : plainNode([words.Plain], { id: 'P-1' });
  const executor = new TestExecutor(withOnlineIndexes(firstSource(mapping), () => Promise.resolve({ status: 'rows', rows: [{ n: node }] })));
  const declaredTypesOf = () => ({ entityTypes: new Set([words.plain, words.item, words.hidden]), relationshipTypes: new Set([words.knows, words.owns, words.keptIn, words.opens]) });
  const seams = { ...communitySeams(), policy: restrictingPolicy({ [ME]: hidden }) };
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, declaredTypesOf, referenceKeys: TEST_REFERENCE_KEYS, gate: testSourceGate(mapping, { executor, seams, declaredTypesOf, referenceKeys: TEST_REFERENCE_KEYS }).gate });
  const open = (entityType: string, stableId: string, caseRef: string) => app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', caseRef, entity: { sourceId: 'demo', entityType, stableId } } });
  const read = (id: string) => app.inject({ method: 'GET', url: `/v1/investigations/${id}` });
  return { app, store, executor, open, read };
}

/** A stored draft that holds the hidden type in every place a draft can name it, beside what stays. */
function documentsOf(words: Words) {
  const p1 = { t: words.plain, id: 'P-1' };
  const p2 = { t: words.plain, id: 'P-2' };
  const i1 = { t: words.item, id: 'I-1' };
  const secret = { t: words.hidden, id: HIDDEN_ID };
  const edges = [
    { t: words.knows, from: p1, to: p2, id: 'k1' },
    { t: words.owns, from: p1, to: i1, id: 'o1' },
    { t: words.owns, from: p1, to: secret },
    { t: words.opens, from: p1, to: secret, id: 'o-secret' },
    { t: words.keptIn, from: i1, to: secret, id: 's-secret' },
    { t: words.knows, from: p1, to: p2, ruleId: words.viaItem },
    { t: words.knows, from: p1, to: p2, ruleId: words.viaHidden },
  ];
  const node = (ref: { t: string; id: string }, groupId: string | null) => ({ ...ref, pinned: false, hidden: false, groupId });
  const typed = (on: 'entity' | 'relationship', type: string, key: string) => ({ on, type, key, kind: 'text' as const, op: 'in', values: ['a'] });
  const expansion = (from: { t: string; id: string }, relTypes: string[], neighborTypes: string[], window: unknown) => ({ from, relTypes, neighborTypes, window, sort: 'default', pages: 1 });
  return {
    notes: null,
    layout: {
      schemaVersion: 1,
      layout: 'force',
      nodes: [node(p1, 'component:1'), node(p2, `type:${words.plain}`), node(i1, `property:${words.hiddenKey}:a`), node(secret, `type:${words.hidden}`)],
      edges: edges.map((edge) => ({ ...edge, hidden: false })),
      groups: [
        { id: 'component:1', label: 'component', by: 'component', members: [p1, secret] },
        { id: `type:${words.plain}`, label: words.plain, by: 'entityType', members: [p2] },
        { id: `property:${words.hiddenKey}:a`, label: words.hiddenKey, by: `property:${words.hiddenKey}`, members: [i1] },
        { id: `type:${words.hidden}`, label: words.hidden, by: 'entityType', members: [secret] },
      ],
    },
    queryContext: {
      schemaVersion: 1,
      loaded: { nodes: [p1, p2, i1, secret], edges },
      expansions: [
        expansion(p1, [words.owns], [words.item], null),
        expansion(secret, [], [], null),
        expansion(p1, [words.opens], [], null),
        expansion(p1, [], [words.hidden], null),
        expansion(p1, [], [], { only: [words.keptIn] }),
      ],
      filters: {
        entityTypes: [words.plain, words.item, words.hidden],
        relTypes: [words.knows, words.owns, words.opens, words.keptIn, words.viaHidden],
        time: { days: 30 },
        properties: [
          typed('entity', words.hidden, words.hiddenKey),
          typed('entity', words.plain, 'tier'),
          typed('relationship', words.opens, words.linkKey),
          typed('relationship', words.owns, words.linkKey),
          { key: words.hiddenKey, op: 'in', values: ['a'] },
          { key: words.linkKey, op: 'in', values: ['a'] },
        ],
      },
    },
  };
}

/** Every name and ID only the hidden type, or what reaches it, has. */
const secretsOf = (words: Words): readonly string[] => [words.hidden, words.Hidden, words.hiddenKey, words.linkKey, words.opens, words.keptIn, words.viaHidden, HIDDEN_ID, 'o-secret', 's-secret'];

function expectNoSecret(words: Words, body: string): void {
  expect(secretsOf(words).filter((secret) => body.includes(secret))).toEqual([]);
}

/** An investigation of a plain starting entity with the whole draft stored and saved as a view, by a person with no restriction. */
async function saved(words: Words) {
  const store = memoryAppStore();
  const whole = await started(words, {}, store);
  const opened = await whole.open(words.plain, 'P-1', 'CASE-1');
  expect(opened.body).toContain('"created":true');
  const id = opened.json<{ investigation: { id: string } }>().investigation.id;
  expect((await whole.app.inject({ method: 'PUT', url: `/v1/investigations/${id}/draft`, headers: { 'if-match': '"1"' }, payload: documentsOf(words) })).statusCode).toBe(200);
  const view = await whole.app.inject({ method: 'POST', url: `/v1/investigations/${id}/views`, headers: { 'if-match': '"2"' }, payload: { name: 'Whole', notes: null } });
  expect(view.statusCode).toBe(201);
  const before = await whole.read(id);
  await whole.app.close();
  const { view: named, draft } = view.json<{ view: { id: string }; draft: { version: number } }>();
  return { store, id, viewId: named.id, draftVersion: draft.version, before: investigationResponseSchema.parse(before.json()) };
}

describe.each(VOCABULARIES)('a reopened investigation of a person who may not see $hidden', (words) => {
  it('holds nothing of the type: no node, edge, group, expansion, filter, and no word that anything was left out', async () => {
    const { store, id } = await saved(words);
    const restricted = await started(words, { entityTypes: [words.hidden] }, store);
    const answer = await restricted.read(id);
    expect(answer.statusCode).toBe(200);
    expectNoSecret(words, answer.body);
    const { draft, unmapped, mappingChange, investigation } = investigationResponseSchema.parse(answer.json());
    const p1 = { t: words.plain, id: 'P-1' };
    expect(draft.layout.nodes.map((node) => [node.id, node.groupId])).toEqual([['P-1', 'component:1'], ['P-2', `type:${words.plain}`], ['I-1', null]]);
    expect(draft.layout.edges.map((edge) => edge.id ?? edge.ruleId)).toEqual(['k1', 'o1', words.viaItem]);
    expect(draft.layout.groups.map((group) => [group.id, group.members.length])).toEqual([['component:1', 1], [`type:${words.plain}`, 1]]);
    expect(draft.queryContext.loaded.nodes.map((node) => node.id)).toEqual(['P-1', 'P-2', 'I-1']);
    expect(draft.queryContext.loaded.edges.map((edge) => edge.id ?? edge.ruleId)).toEqual(['k1', 'o1', words.viaItem]);
    expect(draft.queryContext.expansions).toEqual([{ from: p1, relTypes: [words.owns], neighborTypes: [words.item], window: null, sort: 'default', pages: 1 }]);
    expect(draft.queryContext.filters).toEqual({ entityTypes: [words.plain, words.item], relTypes: [words.knows, words.owns], time: { days: 30 }, properties: [{ on: 'entity', type: words.plain, key: 'tier', kind: 'text', op: 'in', values: ['a'] }] });
    expect(unmapped).toEqual({ nodes: [], edges: [] });
    expect(mappingChange).toBeUndefined();
    expect(investigation.startingEntity).toEqual({ entityType: words.plain, stableId: 'P-1' });
    await restricted.app.close();
  });

  it('is answered whole to a person with no restriction, and keeps everything stored', async () => {
    const { store, id, before } = await saved(words);
    expect(before.draft.layout.nodes).toHaveLength(4);
    expect(before.draft.layout.edges).toHaveLength(7);
    expect(before.draft.queryContext.expansions).toHaveLength(5);
    const restricted = await started(words, { entityTypes: [words.hidden] }, store);
    await restricted.read(id);
    await restricted.app.close();
    const after = await started(words, {}, store);
    expect(investigationResponseSchema.parse((await after.read(id)).json())).toEqual(before);
    await after.app.close();
  });

  it('reports a changed mapping for what the person sees, and nothing of what they do not', async () => {
    const { store, id } = await saved(words);
    const restricted = await started(words, { entityTypes: [words.hidden] }, store, { mapping: mappingFor(words, []) });
    const answer = await restricted.read(id);
    expectNoSecret(words, answer.body);
    expect(investigationResponseSchema.parse(answer.json()).mappingChange).toEqual({ droppedFilters: [{ name: `${words.plain}.tier`, reason: 'property-removed' }] });
    await restricted.app.close();
  });

  it('holds nothing of it after a view is restored, saved or deleted, or the status changes', async () => {
    const { store, id, viewId, draftVersion } = await saved(words);
    const restricted = await started(words, { entityTypes: [words.hidden] }, store);
    const path = `/v1/investigations/${id}`;
    const restored = await restricted.app.inject({ method: 'POST', url: `${path}/views/${viewId}/restore`, headers: { 'if-match': `"${String(draftVersion)}"` } });
    expect(restored.body).toContain('"draft"');
    expectNoSecret(words, restored.body);
    expect(restored.json<{ draft: { layout: { nodes: unknown[] } } }>().draft.layout.nodes).toHaveLength(3);
    const version = () => restricted.store.investigations[0]?.version ?? 0;
    const view = await restricted.app.inject({ method: 'POST', url: `${path}/views`, headers: { 'if-match': `"${String(restored.json<{ draft: { version: number } }>().draft.version)}"` }, payload: { name: 'Again', notes: null } });
    const deleted = await restricted.app.inject({ method: 'POST', url: `${path}/views/${viewId}/delete`, headers: { 'if-match': '"1"' }, payload: {} });
    const closed = await restricted.app.inject({ method: 'POST', url: `${path}/status`, payload: { status: 'closed', expectedVersion: version() } });
    const answers = [view, deleted, closed];
    expect(answers.map((answer) => answer.statusCode)).toEqual([201, 200, 200]);
    for (const answer of answers) expectNoSecret(words, answer.body);
    await restricted.app.close();
  });

  it('has no starting entity and a plain title where the starting entity is of the type, until the person types one', async () => {
    const store = memoryAppStore();
    const whole = await started(words, {}, store, { node: 'hidden' });
    const created = await whole.open(words.hidden, HIDDEN_ID, 'CASE-2');
    const id = created.json<{ investigation: { id: string } }>().investigation.id;
    expect(created.body).toContain(`${words.Hidden} ${HIDDEN_ID}`);
    await whole.app.close();

    const restricted = await started(words, { entityTypes: [words.hidden] }, store);
    const path = `/v1/investigations/${id}`;
    const generated = await restricted.read(id);
    expectNoSecret(words, generated.body);
    expect(investigationResponseSchema.parse(generated.json()).investigation).toMatchObject({ title: 'Investigation', startingEntity: null, sourceState: 'available' });
    const gone = await restricted.app.inject({ method: 'DELETE', url: path, headers: { 'if-match': '"1"' } });
    expect(gone.body).toContain('purgeAfter');
    const back = await restricted.app.inject({ method: 'POST', url: `${path}/restore`, payload: { expectedVersion: gone.json<{ version: number }>().version } });
    expect(back.statusCode).toBe(200);
    expectNoSecret(words, back.body);
    const renamed = await restricted.app.inject({ method: 'PUT', url: path, payload: { title: 'My case', expectedVersion: back.json<{ investigation: { version: number } }>().investigation.version } });
    expect(renamed.json()).toMatchObject({ investigation: { title: 'My case', startingEntity: null } });
    expectNoSecret(words, renamed.body);
    expect(restricted.executor.calls).toEqual([]);
    await restricted.app.close();
  });
});
