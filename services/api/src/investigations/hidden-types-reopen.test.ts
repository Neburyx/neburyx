import { rmSync } from 'node:fs';
import { investigationResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import type { MappingModel } from '../mapping/model.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditSink } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { mappingOf } from '../testing/gate-fixtures.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from '../testing/gate.js';
import { plainRelationship } from '../testing/normalize-fixtures.js';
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
        { type: words.knows, from: words.plain, to: words.plain, stable_id: 'linkId' },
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

/** What the source holds behind a draft: a test changes a node's labels, or takes it away, between two requests. */
function graphOf(words: Words) {
  return new Map<string, readonly string[]>([['P-1', [words.Plain]], ['P-2', [words.Plain]], ['I-1', [words.Item]], [HIDDEN_ID, [words.Hidden]]]);
}

/** Answers as the source would: a node or a relationship comes back only while the statement refuses none of the labels of the nodes it holds. */
function answering(words: Words, graph: ReadonlyMap<string, readonly string[]>) {
  const node = (id: string) => ({ ...plainNode(graph.get(id) ?? [], { id }), elementId: `4:s:${id}` });
  const relationship = (type: string, from: string, to: string, id: string, property: string) => plainRelationship(type, node(from), node(to), { [property]: id }, `5:s:${id}`);
  const stored: Readonly<Record<string, readonly [string, string, string, string]>> = { k1: [words.knows, 'P-1', 'P-2', 'linkId'], o1: [words.owns, 'P-1', 'I-1', 'ownId'] };
  return (call: ExecuteCall): Promise<ExecuteOutcome> => {
    const passes = (id: string) => graph.has(id) && (graph.get(id) ?? []).every((label) => !new RegExp(`NOT \\w+:\`${label}\``).test(call.cypher));
    const rows = (): Record<string, unknown>[] => {
      const refs = (call.parameters['refs'] ?? []) as readonly { readonly stableId: string }[];
      if (call.templateId === 'entity-load') return passes(String(call.parameters['stableId'])) ? [{ n: node(String(call.parameters['stableId'])) }] : [];
      if (call.templateId === 'entity-load-many') return refs.flatMap(({ stableId }, i) => (passes(stableId) ? [{ i, dup: false, n: node(stableId) }] : []));
      if (call.templateId === 'edge-load-many') {
        return refs.flatMap(({ stableId }, i) => {
          const [type, from, to, property] = stored[stableId] ?? [];
          return type !== undefined && from !== undefined && to !== undefined && property !== undefined && passes(from) && passes(to)
            ? [{ i, dup: false, r: relationship(type, from, to, stableId, property), a: node(from), b: node(to) }]
            : [];
        });
      }
      if (call.templateId !== 'derived-edge-support' || !passes('P-1') || !passes('P-2') || !passes('I-1')) return [];
      return [{ p: { $type: 'path', start: node('P-1'), segments: [{ relationship: relationship(words.owns, 'P-1', 'I-1', 'o1', 'ownId'), end: node('I-1') }, { relationship: relationship(words.owns, 'P-2', 'I-1', 'o2', 'ownId'), end: node('P-2') }] } }];
    };
    return Promise.resolve({ status: 'rows', rows: rows() });
  };
}

interface Options {
  readonly graph?: ReadonlyMap<string, readonly string[]>;
  readonly mapping?: MappingModel;
  /** The source answers this in place of every read by reference. */
  readonly outcome?: ExecuteOutcome;
  /** No delivery of a read by reference can be recorded. */
  readonly auditFails?: boolean;
}

async function started(words: Words, hidden: Hidden, store: MemoryAppStore, options: Options = {}) {
  const mapping = options.mapping ?? mappingFor(words);
  const source = answering(words, options.graph ?? graphOf(words));
  const executor = new TestExecutor(withOnlineIndexes(firstSource(mapping), (call) => (options.outcome !== undefined && call.templateId.endsWith('-load-many') ? Promise.resolve(options.outcome) : source(call))));
  const declaredTypesOf = () => ({ entityTypes: new Set([words.plain, words.item, words.hidden]), relationshipTypes: new Set([words.knows, words.owns, words.keptIn, words.opens]) });
  const community = communitySeams();
  const refusingReads: AuditSink = { record: (event, recording) => (event.action === 'graph.read_refs' ? Promise.reject(new Error('the audit store is down')) : community.audit.record(event, recording)) };
  const seams = { ...community, policy: restrictingPolicy({ [ME]: hidden }), ...(options.auditFails === true ? { audit: refusingReads, readAudit: refusingReads } : {}) };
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

/** The source as it is once a node has gained the hidden label since the draft was stored. */
const relabelled = (words: Words, id: string) => new Map([...graphOf(words), [id, [...(graphOf(words).get(id) ?? []), words.Hidden]]]);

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
