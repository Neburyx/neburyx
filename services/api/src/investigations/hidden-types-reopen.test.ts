import { investigationResponseSchema } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { memoryAppStore } from '../testing/app-store.js';
import { mappingOf } from '../testing/gate-fixtures.js';
import { baseSource } from '../testing/mapping.js';
import { documentsOf, expectNoSecret, HIDDEN_ID, mappingFor, relabelled, saved, started, VOCABULARIES, type Options, type Words } from '../testing/reopen-rig.js';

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
    expect(after.executor.calls).toEqual([]);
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
    const whole = await started(words, {}, store);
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

const idsOf = (draft: { readonly layout: { readonly nodes: readonly { readonly id: string }[]; readonly edges: readonly { readonly id?: string | undefined; readonly ruleId?: string | undefined }[]; readonly groups: readonly { readonly id: string }[] } }) => ({
  nodes: draft.layout.nodes.map((node) => node.id),
  edges: draft.layout.edges.map((edge) => edge.id ?? edge.ruleId),
  groups: draft.layout.groups.map((group) => group.id),
});

describe.each(VOCABULARIES)('what is stored is read again for a person who may not see $hidden', (words) => {
  async function restrictedAfter(options: Options) {
    const work = await saved(words);
    const restricted = await started(words, { entityTypes: [words.hidden] }, work.store, options);
    const path = `/v1/investigations/${work.id}`;
    const restore = () => restricted.app.inject({ method: 'POST', url: `${path}/views/${work.viewId}/restore`, headers: { 'if-match': `"${String(work.draftVersion)}"` } });
    const rename = (title: string) => restricted.app.inject({ method: 'PUT', url: path, payload: { title, expectedVersion: work.store.investigations[0]?.version } });
    const status = () => restricted.app.inject({ method: 'POST', url: `${path}/status`, payload: { status: 'closed', expectedVersion: work.store.investigations[0]?.version } });
    return { ...work, ...restricted, path, restore, rename, status };
  }

  it('restores no deleted investigation when the event of its read cannot be stored', async () => {
    const work = await restrictedAfter({});
    const { app, path, store } = work;
    const deleted = await app.inject({ method: 'DELETE', url: path, headers: { 'if-match': '"1"' } });
    expect(deleted.statusCode).toBe(200);
    await app.close();
    const failing = await started(words, { entityTypes: [words.hidden] }, work.store, { auditFails: true });
    const before = structuredClone(store.investigations);
    const answer = await failing.app.inject({ method: 'POST', url: `${path}/restore`, payload: { expectedVersion: deleted.json<{ version: number }>().version } });
    expect(answer.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(answer.body).not.toContain('P-1');
    expect(store.investigations).toEqual(before);
    await failing.app.close();
  });

  it('leaves out a node that has gained the label since it was stored, with everything that stood on it', async () => {
    const { app, read, restore, id } = await restrictedAfter({ graph: relabelled(words, 'P-2') });
    for (const answer of [await read(id), await restore()]) {
      expect(answer.statusCode).toBe(200);
      expect(answer.body).not.toContain('P-2');
      const { draft } = answer.json<{ draft: Parameters<typeof idsOf>[0] }>();
      expect(idsOf(draft)).toEqual({ nodes: ['P-1', 'I-1'], edges: ['o1'], groups: ['component:1'] });
    }
    await app.close();
  });

  it('leaves out a derived edge whose support the person no longer sees, and keeps its ends', async () => {
    const { app, read, id } = await restrictedAfter({ graph: relabelled(words, 'I-1') });
    const { draft } = investigationResponseSchema.parse((await read(id)).json());
    expect(idsOf(draft)).toMatchObject({ nodes: ['P-1', 'P-2'], edges: ['k1'] });
    await app.close();
  });

  it('sends no starting entity and a plain title, in every answer, once the starting entity has gained the label', async () => {
    const { app, read, rename, status, restore, open, id } = await restrictedAfter({ graph: relabelled(words, 'P-1') });
    const hiddenStart = { title: 'Investigation', startingEntity: null };
    for (const answer of [await read(id), await restore()]) {
      expect(answer.statusCode).toBe(200);
      expect(answer.body).not.toContain('P-1');
    }
    expect((await read(id)).json()).toMatchObject({ investigation: hiddenStart });
    expect((await rename('My case')).json()).toMatchObject({ investigation: { title: 'My case', startingEntity: null } });
    expect((await status()).json()).toMatchObject({ investigation: { title: 'My case', startingEntity: null } });
    const reused = await open(words.plain, 'P-1', 'CASE-1');
    expect(reused.statusCode).toBe(404);
    await app.close();
  });

  it('sends nothing stored about the source when it gives no answer, and keeps what the person typed', async () => {
    const { app, read, id } = await restrictedAfter({ outcome: { status: 'unavailable', reason: 'unreachable' } });
    const answer = await read(id);
    expect(answer.statusCode).toBe(200);
    for (const stored of ['P-1', 'P-2', 'I-1', 'k1', 'o1', 'tier']) expect(answer.body).not.toContain(stored);
    expect(investigationResponseSchema.parse(answer.json())).toMatchObject({
      investigation: { title: 'Investigation', startingEntity: null, caseRef: 'CASE-1' },
      draft: { layout: { nodes: [], edges: [], groups: [] }, queryContext: { loaded: { nodes: [], edges: [] }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } } },
    });
    await app.close();
  });

  it('sends nothing and writes nothing when a read cannot be recorded', async () => {
    const { app, store, read, rename, status, restore, id } = await restrictedAfter({ auditFails: true });
    const before = structuredClone(store.investigations);
    for (const answer of [await read(id), await rename('Changed'), await status(), await restore()]) {
      expect(answer.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
      expect(answer.body).not.toContain('P-1');
    }
    expect(store.investigations).toEqual(before);
    await app.close();
    const after = await started(words, {}, store);
    expect(investigationResponseSchema.parse((await after.read(id)).json()).draft.layout.nodes).toHaveLength(4);
    await after.app.close();
  });

  it('reads nothing for the answers that carry nothing stored about the source', async () => {
    const { app, executor, path, draftVersion, viewId } = await restrictedAfter({});
    const view = await app.inject({ method: 'POST', url: `${path}/views`, headers: { 'if-match': `"${String(draftVersion)}"` }, payload: { name: 'Again', notes: null } });
    const deleted = await app.inject({ method: 'POST', url: `${path}/views/${viewId}/delete`, headers: { 'if-match': '"1"' }, payload: {} });
    expect([view.statusCode, deleted.statusCode]).toEqual([201, 200]);
    expect(executor.calls).toEqual([]);
    await app.close();
  });
});

/** The rig's mapping after its operator has taken the item type, and everything that named it, out of the file. */
const withoutItems = (words: Words) =>
  mappingOf(
    baseSource({
      id: 'demo',
      synthetic: true,
      entities: [
        { type: words.plain, label: words.Plain, stable_id: 'id', search: ['id'], filterable: ['tier'] },
        { type: words.hidden, label: words.Hidden, stable_id: 'id', search: ['id'], filterable: [words.hiddenKey] },
      ],
      relationships: [
        { type: words.knows, from: words.plain, to: words.plain, stable_id: 'linkId' },
        { type: words.opens, from: words.plain, to: words.hidden, filterable: [words.linkKey] },
      ],
    }),
  );

describe.each(VOCABULARIES)('what a restricted person is shown of $plain work beside a hidden type', (words) => {
  it('holds no node, edge or filter of a type the mapping no longer names, which cannot be told from a hidden one', async () => {
    const work = await saved(words);
    const [draft] = work.store.drafts;
    if (draft === undefined) throw new Error('a draft was saved');
    const context = draft.queryContext as typeof work.before.draft.queryContext;
    const typed = { on: 'entity' as const, type: words.item, key: 'id', kind: 'text' as const, op: 'in' as const, values: ['a'] };
    Object.assign(draft, { queryContext: { ...context, filters: { ...context.filters, properties: [...context.filters.properties, typed] } } });

    const restricted = await started(words, { entityTypes: [words.hidden] }, work.store, { mapping: withoutItems(words) });
    const answer = await restricted.read(work.id);
    expect(answer.statusCode, answer.body).toBe(200);
    const shown = investigationResponseSchema.parse(answer.json());
    expect(shown.draft.layout.nodes.map((node) => node.id)).toEqual(['P-1', 'P-2']);
    expect(shown.draft.layout.edges.map((edge) => edge.id ?? edge.ruleId)).toEqual(['k1']);
    expect(shown.draft.queryContext.loaded.nodes.map((node) => node.id)).toEqual(['P-1', 'P-2']);
    expect(shown.draft.queryContext.loaded.edges.map((edge) => edge.id ?? edge.ruleId)).toEqual(['k1']);
    expect(shown.draft.queryContext.filters).toMatchObject({ entityTypes: [words.plain], relTypes: [words.knows] });
    expect(shown.draft.queryContext.filters.properties.map((filter) => filter.type)).toEqual([words.plain]);
    expect(shown.unmapped).toEqual({ nodes: [], edges: [] });
    for (const gone of ['I-1', `"${words.item}"`, words.Item]) expect(answer.body).not.toContain(gone);
    await restricted.app.close();
  });

  it('holds nothing of the hidden type when the investigation is reused by opening the entity', async () => {
    const work = await saved(words);
    const restricted = await started(words, { entityTypes: [words.hidden] }, work.store);
    const reused = await restricted.open(words.plain, 'P-1', 'CASE-1');
    expect(reused.statusCode, reused.body).toBe(200);
    expect(reused.json()).toMatchObject({ created: false, investigation: { id: work.id } });
    expectNoSecret(words, reused.body);
    // of the stored draft a reuse answers its revision, its note and the view it came from, and nothing of its documents
    expect(reused.json<{ draft: unknown }>().draft).toEqual({ version: work.store.drafts[0]?.version, notes: null, basedOnViewId: work.viewId });
    expect(work.store.investigations).toHaveLength(1);
    await restricted.app.close();
  });
});
