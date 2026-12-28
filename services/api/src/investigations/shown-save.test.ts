import {
  deleteViewResponseSchema,
  draftWriteResponseSchema,
  investigationListResponseSchema,
  investigationResponseSchema,
  investigationSaveSchema,
  layoutDocumentSchema,
  oversightListResponseSchema,
  queryContextDocumentSchema,
  type ExtensionRequest,
  type LayoutDocument,
  type ProfileExtension,
  type QueryContextDocument,
} from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY, type MemoryAppStore } from '../testing/app-store.js';
import type { Hidden } from '../testing/hidden-types-fixtures.js';
import { documentsOf, graphOf, HIDDEN_ID, mappingFor, saved, signedIn, started, VOCABULARIES, type Words } from '../testing/reopen-rig.js';
import { contentHashOf } from './draft.js';
import { restrictedViewFor } from './restricted-view.js';

interface Work {
  layout: LayoutDocument;
  queryContext: QueryContextDocument;
  notes: string | null;
  aiNotes: unknown;
}
type Change = (work: Work) => void;

interface Case {
  /** A difference the person is shown, or none for a field that holds one value only. */
  readonly seen?: Change;
  /** A difference of the draft that the person is not shown; `before` is made to the view and the draft alike. None where the field cannot hold one. */
  readonly unseen?: { readonly before?: Change; readonly draft: Change };
}

interface SchemaNode {
  readonly properties?: Readonly<Record<string, SchemaNode>>;
  readonly items?: SchemaNode;
  readonly anyOf?: readonly SchemaNode[];
  readonly oneOf?: readonly SchemaNode[];
  readonly allOf?: readonly SchemaNode[];
}

function fieldsOf(node: SchemaNode, at: string): string[] {
  const own = Object.entries(node.properties ?? {}).flatMap(([key, child]) => fieldsOf(child, `${at}.${key}`));
  // a list of plain values is one field
  const items = node.items === undefined ? [] : fieldsOf(node.items, `${at}[]`).map((field) => (field === `${at}[]` ? at : field));
  const branches = [...(node.anyOf ?? []), ...(node.oneOf ?? []), ...(node.allOf ?? [])].flatMap((child) => fieldsOf(child, at));
  const under = [...own, ...items, ...branches];
  return under.length === 0 ? [at] : under;
}

/** Every field of the two stored documents, as their own schemas list them, without the parents a longer one stands for. */
function documentFields(): string[] {
  const fields = Object.entries({ layout: layoutDocumentSchema, queryContext: queryContextDocumentSchema }).flatMap(([name, schema]) => fieldsOf(z.toJSONSchema(schema, { io: 'input', unrepresentable: 'any' }) as SchemaNode, name));
  return [...new Set(fields)].filter((field) => !fields.some((other) => other.startsWith(`${field}.`) || other.startsWith(`${field}[]`))).sort();
}

function found<T>(item: T | undefined): T {
  if (item === undefined) throw new Error('the fixture does not hold the item');
  return item;
}

function casesOf(words: Words): Record<string, Case> {
  const p2 = { t: words.plain, id: 'P-2' };
  const i1 = { t: words.item, id: 'I-1' };
  const secret = { t: words.hidden, id: HIDDEN_ID };
  const gone = 'Gone';
  // a type changes with its ID, to one the source holds nothing under: the source answers a node by its own labels only
  const otherType = { t: words.item, id: 'X-1' };

  const node = ({ layout }: Work, id: string) => found(layout.nodes.find((each) => each.id === id));
  const edge = ({ layout }: Work, key: string) => found(layout.edges.find((each) => each.id === key || each.ruleId === key));
  const unnamedEdge = ({ layout }: Work) => found(layout.edges.find((each) => each.id === undefined && each.ruleId === undefined));
  const group = ({ layout }: Work, id: string) => found(layout.groups.find((each) => each.id === id));
  const loadedNode = ({ queryContext }: Work, id: string) => found(queryContext.loaded.nodes.find((each) => each.id === id));
  const loadedEdge = ({ queryContext }: Work, key: string) => found(queryContext.loaded.edges.find((each) => each.id === key || each.ruleId === key));
  const loadedUnnamed = ({ queryContext }: Work) => found(queryContext.loaded.edges.find((each) => each.id === undefined && each.ruleId === undefined));
  const expansion = ({ queryContext }: Work, at: number) => found(queryContext.expansions[at]);
  /** A filter of the stored fixture: of the hidden type, of the plain one, or the older shape that names the hidden type's property. */
  const filter = ({ queryContext }: Work, of: 'hidden' | 'plain' | 'older') =>
    found(queryContext.filters.properties.find((each) => (of === 'older' ? each.type === undefined && each.key === words.hiddenKey : each.type === (of === 'plain' ? words.plain : words.hidden))));
  const [shownExpansion, hiddenStart, opensExpansion, hiddenNeighbor, hiddenWindow] = [0, 1, 2, 3, 4];
  const componentGroup = 'component:1';
  const plainGroup = `type:${words.plain}`;
  const hiddenGroup = `type:${words.hidden}`;
  const propertyGroup = `property:${words.hiddenKey}:a`;

  /** A plain filter the person is shown, given as the stored shape allows. */
  const ranged = (work: Work): void => {
    Object.assign(filter(work, 'plain'), { kind: 'number', op: 'between', values: [], from: '1', to: '5' });
  };
  const hiddenRange = (work: Work): void => {
    Object.assign(filter(work, 'hidden'), { kind: 'number', op: 'between', values: [], from: '1', to: '5' });
  };

  return {
    'layout.schemaVersion': {},
    'layout.viewport.zoom': { seen: (w) => void (w.layout.viewport = { zoom: 2, x: 0, y: 0 }) },
    'layout.viewport.x': { seen: (w) => void (w.layout.viewport = { zoom: 1, x: 5, y: 0 }) },
    'layout.viewport.y': { seen: (w) => void (w.layout.viewport = { zoom: 1, x: 0, y: 5 }) },
    'layout.viewport.canvas.width': { seen: (w) => void (w.layout.viewport = { zoom: 1, x: 0, y: 0, canvas: { width: 10, height: 20 } }) },
    'layout.viewport.canvas.height': { seen: (w) => void (w.layout.viewport = { zoom: 1, x: 0, y: 0, canvas: { width: 20, height: 10 } }) },
    'layout.layout': { seen: (w) => void (w.layout.layout = 'tree') },

    'layout.nodes[].t': { seen: (w) => void Object.assign(node(w, 'P-2'), otherType), unseen: { draft: (w) => void (node(w, HIDDEN_ID).t = gone) } },
    'layout.nodes[].id': { seen: (w) => void (node(w, 'P-2').id = 'P-3'), unseen: { draft: (w) => void (node(w, HIDDEN_ID).id = 'S-901') } },
    'layout.nodes[].x': { seen: (w) => void (node(w, 'P-2').x = 4), unseen: { draft: (w) => void (node(w, HIDDEN_ID).x = 4) } },
    'layout.nodes[].y': { seen: (w) => void (node(w, 'P-2').y = 4), unseen: { draft: (w) => void (node(w, HIDDEN_ID).y = 4) } },
    'layout.nodes[].pinned': { seen: (w) => void (node(w, 'P-2').pinned = true), unseen: { draft: (w) => void (node(w, HIDDEN_ID).pinned = true) } },
    'layout.nodes[].hidden': { seen: (w) => void (node(w, 'P-2').hidden = true), unseen: { draft: (w) => void (node(w, HIDDEN_ID).hidden = true) } },
    // a group of a property they may not see is not shown, so neither is which of their nodes it holds
    'layout.nodes[].groupId': { seen: (w) => void (node(w, 'P-2').groupId = null), unseen: { draft: (w) => void (node(w, 'I-1').groupId = null) } },

    'layout.edges[].t': { seen: (w) => void (edge(w, 'k1').t = words.owns), unseen: { draft: (w) => void (unnamedEdge(w).t = words.opens) } },
    'layout.edges[].from.t': { seen: (w) => void (edge(w, 'k1').from = otherType), unseen: { draft: (w) => void (unnamedEdge(w).from = i1) } },
    'layout.edges[].from.id': { seen: (w) => void (edge(w, 'k1').from = p2), unseen: { draft: (w) => void (unnamedEdge(w).from = p2) } },
    'layout.edges[].to.t': { seen: (w) => void (edge(w, 'k1').to = otherType), unseen: { draft: (w) => void (unnamedEdge(w).to = { t: gone, id: HIDDEN_ID }) } },
    'layout.edges[].to.id': { seen: (w) => void (edge(w, 'k1').to = { t: words.plain, id: 'P-3' }), unseen: { draft: (w) => void (unnamedEdge(w).to = { ...secret, id: 'S-901' }) } },
    'layout.edges[].id': { seen: (w) => void (edge(w, 'k1').id = 'k2'), unseen: { draft: (w) => void (edge(w, 'o-secret').id = 'o-secret-2') } },
    'layout.edges[].ruleId': { seen: (w) => void (edge(w, words.viaItem).ruleId = words.viaHidden), unseen: { draft: (w) => void (edge(w, words.viaHidden).ruleId = gone) } },
    'layout.edges[].hidden': { seen: (w) => void (edge(w, 'k1').hidden = true), unseen: { draft: (w) => void (edge(w, 'o-secret').hidden = true) } },

    'layout.groups[].id': { seen: (w) => void (group(w, componentGroup).id = 'component:2'), unseen: { draft: (w) => void (group(w, hiddenGroup).id = 'type:other') } },
    'layout.groups[].label': { seen: (w) => void (group(w, plainGroup).label = words.item), unseen: { draft: (w) => void (group(w, propertyGroup).label = 'other') } },
    'layout.groups[].by': { seen: (w) => void (group(w, componentGroup).by = 'entityType'), unseen: { draft: (w) => void (group(w, propertyGroup).by = 'property:other') } },
    'layout.groups[].collapsed': { seen: (w) => void (group(w, plainGroup).collapsed = true), unseen: { draft: (w) => void (group(w, propertyGroup).collapsed = true) } },
    'layout.groups[].members[].t': { seen: (w) => void (group(w, plainGroup).members = [otherType]), unseen: { draft: (w) => void (group(w, hiddenGroup).members = [{ t: gone, id: HIDDEN_ID }]) } },
    'layout.groups[].members[].id': { seen: (w) => void (group(w, plainGroup).members = [{ t: words.plain, id: 'P-3' }]), unseen: { draft: (w) => void (group(w, componentGroup).members = [{ t: words.plain, id: 'P-1' }, { ...secret, id: 'S-901' }]) } },

    'queryContext.schemaVersion': {},
    'queryContext.loaded.nodes[].t': { seen: (w) => void Object.assign(loadedNode(w, 'P-2'), otherType), unseen: { draft: (w) => void (loadedNode(w, HIDDEN_ID).t = gone) } },
    'queryContext.loaded.nodes[].id': { seen: (w) => void (loadedNode(w, 'P-2').id = 'P-3'), unseen: { draft: (w) => void (loadedNode(w, HIDDEN_ID).id = 'S-901') } },
    'queryContext.loaded.edges[].t': { seen: (w) => void (loadedEdge(w, 'k1').t = words.owns), unseen: { draft: (w) => void (loadedUnnamed(w).t = words.opens) } },
    'queryContext.loaded.edges[].from.t': { seen: (w) => void (loadedEdge(w, 'k1').from = otherType), unseen: { draft: (w) => void (loadedUnnamed(w).from = i1) } },
    'queryContext.loaded.edges[].from.id': { seen: (w) => void (loadedEdge(w, 'k1').from = p2), unseen: { draft: (w) => void (loadedUnnamed(w).from = p2) } },
    'queryContext.loaded.edges[].to.t': { seen: (w) => void (loadedEdge(w, 'k1').to = otherType), unseen: { draft: (w) => void (loadedUnnamed(w).to = { t: gone, id: HIDDEN_ID }) } },
    'queryContext.loaded.edges[].to.id': { seen: (w) => void (loadedEdge(w, 'k1').to = { t: words.plain, id: 'P-3' }), unseen: { draft: (w) => void (loadedUnnamed(w).to = { ...secret, id: 'S-901' }) } },
    'queryContext.loaded.edges[].id': { seen: (w) => void (loadedEdge(w, 'k1').id = 'k2'), unseen: { draft: (w) => void (loadedEdge(w, 'o-secret').id = 'o-secret-2') } },
    'queryContext.loaded.edges[].ruleId': { seen: (w) => void (loadedEdge(w, words.viaItem).ruleId = words.viaHidden), unseen: { draft: (w) => void (loadedEdge(w, words.viaHidden).ruleId = gone) } },

    'queryContext.expansions[].from.t': { seen: (w) => void (expansion(w, shownExpansion).from = otherType), unseen: { draft: (w) => void (expansion(w, hiddenStart).from = { t: gone, id: HIDDEN_ID }) } },
    'queryContext.expansions[].from.id': { seen: (w) => void (expansion(w, shownExpansion).from = p2), unseen: { draft: (w) => void (expansion(w, hiddenStart).from = { ...secret, id: 'S-901' }) } },
    'queryContext.expansions[].relTypes': { seen: (w) => void (expansion(w, shownExpansion).relTypes = [words.knows]), unseen: { draft: (w) => void (expansion(w, opensExpansion).relTypes = [words.opens, words.keptIn]) } },
    'queryContext.expansions[].neighborTypes': { seen: (w) => void (expansion(w, shownExpansion).neighborTypes = [words.plain]), unseen: { draft: (w) => void (expansion(w, hiddenNeighbor).neighborTypes = [words.hidden, words.item]) } },
    'queryContext.expansions[].window': { seen: (w) => void (expansion(w, shownExpansion).window = { days: 7 }), unseen: { draft: (w) => void (expansion(w, hiddenWindow).window = { only: [words.opens] }) } },
    'queryContext.expansions[].sort': { seen: (w) => void (expansion(w, shownExpansion).sort = 'newest'), unseen: { draft: (w) => void (expansion(w, hiddenStart).sort = 'newest') } },
    'queryContext.expansions[].pages': { seen: (w) => void (expansion(w, shownExpansion).pages = 2), unseen: { draft: (w) => void (expansion(w, hiddenStart).pages = 2) } },

    'queryContext.filters.entityTypes': { seen: (w) => void (w.queryContext.filters.entityTypes = [words.plain]), unseen: { draft: (w) => void (w.queryContext.filters.entityTypes = [words.plain, words.item]) } },
    'queryContext.filters.relTypes': { seen: (w) => void (w.queryContext.filters.relTypes = [words.knows]), unseen: { draft: (w) => void (w.queryContext.filters.relTypes = [words.knows, words.owns]) } },
    'queryContext.filters.time': {
      seen: (w) => void (w.queryContext.filters.time = { days: 7 }),
      unseen: { before: (w) => void (w.queryContext.filters.time = { only: words.opens }), draft: (w) => void (w.queryContext.filters.time = null) },
    },
    'queryContext.filters.properties[].key': { seen: (w) => void (filter(w, 'plain').key = 'other'), unseen: { draft: (w) => void (filter(w, 'older').key = 'other') } },
    'queryContext.filters.properties[].op': { seen: ranged, unseen: { draft: hiddenRange } },
    'queryContext.filters.properties[].values': { seen: (w) => void (filter(w, 'plain').values = ['b']), unseen: { draft: (w) => void (filter(w, 'hidden').values = ['b']) } },
    'queryContext.filters.properties[].on': { seen: (w) => void (filter(w, 'plain').on = 'relationship'), unseen: { draft: (w) => void (filter(w, 'hidden').on = 'relationship') } },
    'queryContext.filters.properties[].type': { seen: (w) => void (filter(w, 'plain').type = words.item), unseen: { draft: (w) => void (filter(w, 'hidden').type = gone) } },
    'queryContext.filters.properties[].kind': { seen: (w) => void Object.assign(filter(w, 'plain'), { kind: 'number', values: ['1'] }), unseen: { draft: (w) => void Object.assign(filter(w, 'hidden'), { kind: 'number', values: ['1'] }) } },
    'queryContext.filters.properties[].from': {
      seen: ranged,
      unseen: { before: hiddenRange, draft: (w) => void (filter(w, 'hidden').from = '2') },
    },
    'queryContext.filters.properties[].to': {
      seen: ranged,
      unseen: { before: hiddenRange, draft: (w) => void (filter(w, 'hidden').to = '6') },
    },

    notes: { seen: (w) => void (w.notes = 'a note') },
    aiNotes: { seen: (w) => void (w.aiNotes = { entries: [] }) },
  };
}

/** An entry of AI notes, with no more than a copy of it is asked for. */
const NOTE = { tokenId: 'note-1', sentences: [], inputRefs: [] };

/** The routes of an extension that stores and reads AI notes, which are the only way to those two answers. */
const notesRoutes = (investigationId: string): ProfileExtension => {
  const read = async (request: ExtensionRequest): Promise<unknown> => (await request.aiNotes?.read(investigationId))?.save;
  const append = async (request: ExtensionRequest): Promise<unknown> => (await request.aiNotes?.append({ investigationId, expectedVersion: 2, entry: NOTE, maxRefs: 10 }))?.save;
  const route = { url: '/v1/probe', permission: 'principal', responseSchema: z.unknown() } as const;
  return { name: 'probe', routeGroups: [{ routes: [{ ...route, method: 'GET', handler: read }, { ...route, method: 'POST', handler: append }] }] };
};

/** The roles' own policy with a type hidden from the reader: the decisions a person a sign-in resolved can be given. */
function restrictingRoles(hidden: string): PolicyProvider {
  const roles = createRolePolicy();
  return {
    ...roles,
    decideSource: async (request) => {
      const decision = found(await roles.decideSource?.(request));
      return decision.allowed ? { ...decision, restrictedEntityTypes: [hidden] } : decision;
    },
  };
}

const workOf = (words: Words): Work => structuredClone(documentsOf(words)) as Work;

const changed = (work: Work, change: Change | undefined): Work => {
  const next = structuredClone(work);
  change?.(next);
  return next;
};

const hashOf = ({ layout, queryContext, notes, aiNotes }: Work): string => contentHashOf({ layout, queryContext }, notes, aiNotes);

/** The work without what a person who may not see the hidden type is shown, so that a run over it has nothing hidden at all. */
function withoutHidden(words: Words, work: Work): Work {
  const restricted = found(restrictedViewFor(mappingFor(words), 'demo', { entityTypes: [words.hidden], relationshipTypes: [] }));
  return { ...work, layout: restricted.layout(work.layout), queryContext: restricted.queryContext(work.queryContext) };
}

/** Puts the named view and the draft based on it into the store, each with the hash a write of it would have stored. */
function put(store: MemoryAppStore, view: Work, draft: Work): void {
  const [named] = store.namedViews;
  const [held] = store.drafts;
  store.namedViews[0] = { ...found(named), layout: view.layout, queryContext: view.queryContext, notes: view.notes, aiNotes: view.aiNotes, contentHash: hashOf(view) };
  store.drafts[0] = { ...found(held), layout: draft.layout, queryContext: draft.queryContext, notes: draft.notes, aiNotes: draft.aiNotes, contentHash: hashOf(draft) };
}

describe.each(VOCABULARIES)('what "saved" says to a person who may not see $hidden', (words) => {
  const restriction: Hidden = { entityTypes: [words.hidden] };
  const cases = casesOf(words);

  async function stand() {
    const work = await saved(words);
    const app = await started(words, restriction, work.store);
    /** Puts the two sides into the store and answers what the open and the list say of them. */
    const answers = async (view: Work, draft: Work) => {
      put(work.store, view, draft);
      const open = investigationResponseSchema.parse((await app.read(work.id)).json());
      const list = investigationListResponseSchema.parse((await app.app.inject({ method: 'GET', url: '/v1/investigations' })).json());
      return { open: open.save.state, list: found(list.items.find((item) => item.id === work.id)).save.state };
    };
    return { answers, close: () => app.app.close() };
  }

  it('has a case for every field of the stored documents and of the notes', () => {
    expect(Object.keys(cases).sort()).toEqual([...documentFields(), 'aiNotes', 'notes'].sort());
  });

  it.each(Object.entries(cases).flatMap(([field, { unseen }]) => (unseen === undefined ? [] : [[field, unseen] as const])))('says saved where only what they are not shown differs in %s, as it does with nothing hidden', async (_field, { before, draft }) => {
    const { answers, close } = await stand();
    const view = changed(workOf(words), before);
    const differing = changed(view, draft);
    expect(hashOf(differing)).not.toBe(hashOf(view));
    const without = withoutHidden(words, view);
    expect(await answers(without, without)).toEqual({ open: 'saved', list: 'saved' });
    expect(await answers(view, differing)).toEqual({ open: 'saved', list: 'saved' });
    await close();
  });

  it.each(Object.entries(cases).flatMap(([field, { seen }]) => (seen === undefined ? [] : [[field, seen] as const])))('says unsaved where what they are shown differs in %s, as it does with nothing hidden', async (_field, seen) => {
    const { answers, close } = await stand();
    const view = workOf(words);
    expect(await answers(view, changed(view, seen))).toEqual({ open: 'unsaved', list: 'unsaved' });
    const without = withoutHidden(words, view);
    expect(await answers(without, changed(without, seen))).toEqual({ open: 'unsaved', list: 'unsaved' });
    await close();
  });
});

describe.each(VOCABULARIES)('every other answer that says whether work is saved, to a person who may not see $hidden', (words) => {
  const restriction: Hidden = { entityTypes: [words.hidden] };
  const cases = casesOf(words);
  const administrator: Principal = { ...LOCAL_IDENTITY.principal, role: 'administrator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: true }] };
  const differences = [
    ['only what they are not shown differs', 'saved', found(cases['layout.groups[].collapsed']?.unseen).draft],
    ['what they are shown differs', 'unsaved', found(cases['layout.nodes[].pinned']?.seen)],
  ] as const;

  async function stand(change: Change) {
    const work = await saved(words);
    const running = await started(words, restriction, work.store, { extension: notesRoutes(work.id) });
    put(work.store, workOf(words), changed(workOf(words), change));
    const path = `/v1/investigations/${work.id}`;
    const get = async (url: string) => (await running.app.inject({ method: 'GET', url })).json<unknown>();
    const versionOf = () => String(found(work.store.drafts[0]).version);
    return { ...running, work, path, get, versionOf };
  }

  it.each(differences)('says the same in each where %s: %s', async (_name, state, change) => {
    const { app, work, path, get, read, versionOf } = await stand(change);
    expect(investigationSaveSchema.parse(await get('/v1/probe')).state).toBe(state);
    const overseeing = await started(words, restriction, work.store, { person: administrator, policy: () => restrictingRoles(words.hidden) });
    const listed = oversightListResponseSchema.parse((await overseeing.app.inject({ method: 'GET', url: '/v1/investigations?oversight=true' })).json());
    expect(listed.items.map((item) => (item.access === 'owner' ? item.save.state : item.access))).toEqual([state]);
    await overseeing.app.close();

    work.store.namedViews.push({ ...found(work.store.namedViews[0]), id: '00000000-0000-4000-8000-0000000000aa', name: 'Other' });
    const other = found(work.store.namedViews[1]);
    const dropped = await app.inject({ method: 'POST', url: `${path}/views/${other.id}/delete`, headers: { 'if-match': `"${String(other.version)}"` }, payload: { note: null } });
    expect(dropped.statusCode, dropped.body).toBe(200);
    expect(deleteViewResponseSchema.parse(dropped.json()).save.state).toBe(state);

    const opened = investigationResponseSchema.parse((await read(work.id)).json());
    const written = await app.inject({ method: 'PUT', url: `${path}/draft`, headers: { 'if-match': `"${versionOf()}"` }, payload: { layout: opened.draft.layout, queryContext: opened.draft.queryContext, notes: opened.draft.notes, basis: opened.basis } });
    expect(written.statusCode, written.body).toBe(200);
    expect(draftWriteResponseSchema.parse(written.json()).save.state).toBe(state);

    const gone = await app.inject({ method: 'DELETE', url: path, headers: { 'if-match': `"${String(opened.investigation.version)}"` } });
    expect(gone.statusCode, gone.body).toBe(200);
    expect(investigationListResponseSchema.parse(await get('/v1/investigations?deleted=true')).items.map((item) => item.save.state)).toEqual([state]);
    await app.close();
  });

  it.each(differences)('says it in the answer to adding AI notes that are there already where %s: %s', async (_name, state, change) => {
    const { app, work } = await stand(change);
    const [view, draft] = [workOf(words), changed(workOf(words), change)];
    const kept = { aiNotes: { entries: [NOTE] } };
    put(work.store, { ...view, ...kept }, { ...draft, ...kept });
    const added = await app.inject({ method: 'POST', url: '/v1/probe' });
    expect(added.statusCode, added.body).toBe(200);
    expect(investigationSaveSchema.parse(added.json()).state).toBe(state);
    await app.close();
  });

  it.each(differences)('reads it with the open or the write it answers, never by a read of its own afterwards, which could fail after the write is stored: %s, %s', async (_name, state, change) => {
    const work = await saved(words);
    work.store.readSaveBasis = () => Promise.reject(new Error('a read of its own'));
    const { app, read } = await started(words, restriction, work.store, { extension: notesRoutes(work.id) });
    const [view, draft] = [workOf(words), changed(workOf(words), change)];
    const kept = { aiNotes: { entries: [NOTE] } };
    put(work.store, { ...view, ...kept }, { ...draft, ...kept });
    work.store.namedViews.push({ ...found(work.store.namedViews[0]), id: '00000000-0000-4000-8000-0000000000aa', name: 'Other' });
    const path = `/v1/investigations/${work.id}`;
    const states = [investigationSaveSchema.parse((await app.inject({ method: 'GET', url: '/v1/probe' })).json()).state];
    states.push(investigationSaveSchema.parse((await app.inject({ method: 'POST', url: '/v1/probe' })).json()).state);
    const other = found(work.store.namedViews[1]);
    const dropped = await app.inject({ method: 'POST', url: `${path}/views/${other.id}/delete`, headers: { 'if-match': `"${String(other.version)}"` }, payload: { note: null } });
    expect(dropped.statusCode, dropped.body).toBe(200);
    states.push(deleteViewResponseSchema.parse(dropped.json()).save.state);
    const opened = investigationResponseSchema.parse((await read(work.id)).json());
    states.push(opened.save.state);
    const written = await app.inject({ method: 'PUT', url: `${path}/draft`, headers: { 'if-match': `"${String(opened.draft.version)}"` }, payload: { layout: opened.draft.layout, queryContext: opened.draft.queryContext, notes: opened.draft.notes, basis: opened.basis } });
    expect(written.statusCode, written.body).toBe(200);
    states.push(draftWriteResponseSchema.parse(written.json()).save.state);
    expect(states).toEqual([state, state, state, state, state]);
    await app.close();
  });

  it.each(differences)('a restore of the view is an edit of the investigation only where the person is shown a change: %s, %s', async (_name, state, change) => {
    const { app, work, path, versionOf } = await stand(change);
    const editedAt = () => found(work.store.investigations[0]).lastEditedAt;
    const before = editedAt();
    const answer = await app.inject({ method: 'POST', url: `${path}/views/${found(work.store.namedViews[0]).id}/restore`, headers: { 'if-match': `"${versionOf()}"` } });
    expect(answer.statusCode, answer.body).toBe(200);
    expect(editedAt() === before).toBe(state === 'saved');
    await app.close();
  });
});

/** The answers with every ID and time made alike, so that two runs of the same work can be compared. */
const comparable = (answers: unknown): unknown =>
  JSON.parse(
    JSON.stringify(answers)
      .replace(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, 'ID')
      .replace(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, 'TIME')
      .replace(/"traceId":"[^"]*"/g, '"traceId":""')
      .replace(/"basis":"[^"]*"/g, '"basis":""'),
  ) as unknown;

describe.each(VOCABULARIES)('the last edit, where a person who may not see $hidden saves their draft as they are shown it', (words) => {
  const restriction: Hidden = { entityTypes: [words.hidden] };
  const cases = casesOf(words);
  const mapping = mappingFor(words);
  const mappings = [
    ['the mapping it was written under', mapping],
    ['another mapping', { ...mapping, sources: mapping.sources.map((source) => ({ ...source, configHash: 'changed' })) }],
    ["a mapping that makes the hidden type's property personal data", mappingFor(words, ['tier'], [words.hiddenKey])],
  ] as const;

  const policies = [
    ['with a basis', signedIn()],
    ['without a basis', undefined],
  ] as const;
  const ways = mappings.flatMap(([name, under]) => policies.map(([how, policy]) => [name, how, under, policy] as const));

  /** Saves the draft the person is shown, with what `change` does to it: everything the write answers and records, and what the next open reads. */
  async function written(under: (typeof mappings)[number][1], policy: (typeof policies)[number][1], view: Work, draft: Work, change: (layout: LayoutDocument) => LayoutDocument = (layout) => layout) {
    const work = await saved(words);
    const events: object[] = [];
    const { app, read } = await started(words, restriction, work.store, { ...(policy === undefined ? {} : { policy }), mapping: under, events });
    put(work.store, view, draft);
    const before = found(work.store.investigations[0]).lastEditedAt;
    const { draft: shown, basis } = investigationResponseSchema.parse((await read(work.id)).json());
    const stores = vi.spyOn(work.store, 'saveDraft');
    const opening = events.length;
    const answer = await app.inject({
      method: 'PUT',
      url: `/v1/investigations/${work.id}/draft`,
      headers: { 'if-match': `"${String(shown.version)}"` },
      payload: { layout: change(shown.layout), queryContext: shown.queryContext, notes: shown.notes, ...(basis === undefined ? {} : { basis }) },
    });
    expect(answer.statusCode, answer.body).toBe(200);
    const recorded = events.slice(opening);
    const body = draftWriteResponseSchema.parse(answer.json());
    const next = investigationResponseSchema.parse((await read(work.id)).json());
    await app.close();
    // the keys for the basis are not the property `comparable` blanks
    return comparable({
      outcomes: await Promise.all(stores.mock.results.map(async (result) => (await (result.value as ReturnType<typeof work.store.saveDraft>)).outcome)),
      moved: found(work.store.investigations[0]).lastEditedAt !== before,
      version: body.version - shown.version,
      tag: answer.headers['etag'] === `"${String(body.version)}"`,
      save: body.save,
      basisAnswered: body.basis === undefined ? 'none' : body.basis === basis ? 'kept' : 'new',
      recorded,
      next: { version: next.draft.version - shown.version, save: next.save, basisRead: next.basis === basis ? 'kept' : 'new' },
    }) as Record<string, unknown>;
  }

  const differences = Object.entries(cases).flatMap(([field, { seen, unseen }]) => [
    ...(seen === undefined ? [] : [[field, 'what they are shown', undefined, seen] as const]),
    ...(unseen === undefined ? [] : [[field, 'what they are not shown', unseen.before, unseen.draft] as const]),
  ]);

  it.each(ways)('answers and records as it does with nothing hidden, for a difference in every field, under %s, %s', async (_name, _how, under, policy) => {
    for (const [field, side, before, change] of differences) {
      const view = changed(workOf(words), before);
      const draft = changed(view, change);
      expect(await written(under, policy, view, draft), `${field}, ${side}`).toEqual(await written(under, policy, withoutHidden(words, view), withoutHidden(words, draft)));
    }
  }, 120_000);

  it.each(ways)('moves the last edit where they changed what they are shown, under %s, %s', async (_name, _how, under, policy) => {
    const work = workOf(words);
    const answer = await written(under, policy, work, work, (layout) => ({ ...layout, layout: 'tree' }));
    expect(answer).toMatchObject({ outcomes: ['saved'], moved: true, version: 1, tag: true, basisAnswered: policy === undefined ? 'none' : 'new' });
    // so that what is compared above holds the events of a save that records them
    expect((answer['recorded'] as object[]).length > 0).toBe(policy !== undefined);
  });
});

/** The work with the node `P-2` taken out: its relationships, its place in a group and the expansions from it. */
const withoutSecondPlain = (work: Work): void => {
  const gone = (ref: { readonly t: string; readonly id: string }): boolean => ref.id === 'P-2';
  work.layout.nodes = work.layout.nodes.filter((node) => !gone(node));
  work.layout.edges = work.layout.edges.filter((edge) => !gone(edge.from) && !gone(edge.to));
  work.layout.groups = work.layout.groups.map((group) => ({ ...group, members: group.members.filter((member) => !gone(member)) })).filter((group) => group.members.length > 0);
  work.queryContext.loaded.nodes = work.queryContext.loaded.nodes.filter((node) => !gone(node));
  work.queryContext.loaded.edges = work.queryContext.loaded.edges.filter((edge) => !gone(edge.from) && !gone(edge.to));
  work.queryContext.expansions = work.queryContext.expansions.filter((expansion) => !gone(expansion.from));
};

const moved =
  (...ids: readonly string[]): Change =>
  (work) => {
    for (const node of work.layout.nodes.filter((each) => ids.includes(each.id))) node.x = 40;
  };

describe.each(VOCABULARIES)('a node the source has given a $hidden label, beside one it no longer holds, to a person who may not see it', (words) => {
  const restriction: Hidden = { entityTypes: [words.hidden] };
  const labelled = () => new Map(graphOf(words)).set('P-2', [words.Plain, words.Hidden]);
  const deleted = () => {
    const graph = new Map(graphOf(words));
    graph.delete('P-2');
    return graph;
  };

  /** Everything the person is answered about one draft and its view, over one graph. */
  async function answersOver(graph: ReadonlyMap<string, readonly string[]>, view: Change | undefined, draft: Change | undefined) {
    const work = await saved(words);
    const { app, read } = await started(words, restriction, work.store, { graph, policy: signedIn(), extension: notesRoutes(work.id) });
    put(work.store, changed(workOf(words), view), changed(workOf(words), draft));
    const path = `/v1/investigations/${work.id}`;
    const ask = async (method: 'GET' | 'POST', url: string) => (await app.inject({ method, url })).json<unknown>();
    const answers: Record<string, unknown> = {};
    answers['list'] = await ask('GET', '/v1/investigations');
    const opened = investigationResponseSchema.parse((await read(work.id)).json());
    answers['open'] = opened;
    answers['notes read'] = await ask('GET', '/v1/probe');
    answers['notes added'] = await ask('POST', '/v1/probe');
    work.store.namedViews.push({ ...found(work.store.namedViews[0]), id: '00000000-0000-4000-8000-0000000000aa', name: 'Other' });
    const other = found(work.store.namedViews[1]);
    const dropped = await app.inject({ method: 'POST', url: `${path}/views/${other.id}/delete`, headers: { 'if-match': `"${String(other.version)}"` }, payload: { note: null } });
    answers['view deleted'] = [dropped.statusCode, dropped.json()];
    const reopened = investigationResponseSchema.parse((await read(work.id)).json());
    const written = await app.inject({ method: 'PUT', url: `${path}/draft`, headers: { 'if-match': `"${String(reopened.draft.version)}"` }, payload: { layout: reopened.draft.layout, queryContext: reopened.draft.queryContext, notes: reopened.draft.notes, basis: reopened.basis } });
    answers['saved'] = [written.statusCode, written.json()];
    const stored = structuredClone(work.store.drafts);
    answers['opened after'] = (await read(work.id)).json();
    answers['list after'] = await ask('GET', '/v1/investigations');
    await app.close();
    return { opened, stored, answers: comparable(answers) };
  }

  it.each([
    ['the draft differs from its view only in that node', undefined, moved('P-2'), 'unsaved'],
    ['the draft holds it and its view does not', withoutSecondPlain, undefined, 'unsaved'],
    ['its view holds it and the draft does not', undefined, withoutSecondPlain, 'unsaved'],
    ['the draft and its view are alike', undefined, undefined, 'saved'],
    ['another node differs as well', undefined, moved('P-1', 'P-2'), 'unsaved'],
  ] as const)('answers the same for both where %s', async (_name, view, draft, word) => {
    const hidden = await answersOver(labelled(), view, draft);
    const gone = await answersOver(deleted(), view, draft);
    expect(hidden.opened.draft.layout.nodes.map((node) => node.id)).not.toContain('P-2');
    expect(hidden.opened.save.state).toBe(word);
    expect(hidden.answers).toMatchObject({ saved: [200, {}], 'view deleted': [200, {}] });
    expect(hidden.opened.basis).toBeDefined();
    expect(JSON.stringify(hidden.stored).includes('"P-2"')).toBe(draft !== withoutSecondPlain);
    expect(hidden.answers).toEqual(gone.answers);
  });
});
