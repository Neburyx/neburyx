import { rmSync } from 'node:fs';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { investigationResponseSchema, type ProfileExtension } from '@neburyx/contracts';
import { expect } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import type { MappingModel } from '../mapping/model.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditSink, Principal, Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryAppStore, type MemoryAppStore } from './app-store.js';
import { plainNode } from './entity-fixtures.js';
import { mappingOf } from './gate-fixtures.js';
import { TEST_REFERENCE_KEYS, TestExecutor } from './gate.js';
import { plainRelationship } from './normalize-fixtures.js';
import { restrictingPolicy, type Hidden } from './hidden-types-fixtures.js';
import { baseSource, firstSource } from './mapping.js';
import { withOnlineIndexes } from './search-fixtures.js';
import { testSourceGate } from './source-gate.js';
import { makeWebRoot } from './web-root.js';

const webRoot = makeWebRoot();
process.once('exit', () => rmSync(webRoot, { recursive: true, force: true }));

const ME = LOCAL_IDENTITY.principal.id;

/** One source in two vocabularies: the type a test hides, the relationship types and rules that reach it, and the properties only it and they have. */
export const VOCABULARIES = [
  { plain: 'person', Plain: 'Person', item: 'item', Item: 'Item', hidden: 'vault', Hidden: 'Vault', knows: 'KNOWS', owns: 'OWNS', keptIn: 'KEPT_IN', opens: 'OPENS', viaItem: 'through-item', viaHidden: 'through-vault', hiddenKey: 'vaultCode', linkKey: 'keyNo' },
  { plain: 'pilot', Plain: 'Pilot', item: 'crate', Item: 'Crate', hidden: 'hangar', Hidden: 'Hangar', knows: 'FLIES_WITH', owns: 'HOLDS', keptIn: 'STORED_AT', opens: 'ENTERS', viaItem: 'shared-crate', viaHidden: 'shared-hangar', hiddenKey: 'bayCode', linkKey: 'badgeNo' },
] as const;
export type Words = (typeof VOCABULARIES)[number];

export const HIDDEN_ID = 'S-900';

export function mappingFor(words: Words, plainFilterable: readonly string[] = ['tier'], personal: readonly string[] = []): MappingModel {
  return mappingOf(
    baseSource({
      id: 'demo',
      synthetic: true,
      entities: [
        { type: words.plain, label: words.Plain, stable_id: 'id', search: ['id'], filterable: [...plainFilterable] },
        { type: words.item, label: words.Item, stable_id: 'id', search: ['id'] },
        { type: words.hidden, label: words.Hidden, stable_id: 'id', search: ['id'], filterable: [words.hiddenKey], pii: [...personal] },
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
export function graphOf(words: Words) {
  return new Map<string, readonly string[]>([['P-1', [words.Plain]], ['P-2', [words.Plain]], ['I-1', [words.Item]], [HIDDEN_ID, [words.Hidden]]]);
}

/** Answers as the source would: a node or a relationship comes back only while the statement refuses none of the labels of the nodes it holds. */
function answering(words: Words, graph: ReadonlyMap<string, readonly string[]>, { properties = {}, aggregates = false }: Options) {
  const node = (id: string) => ({ ...plainNode(graph.get(id) ?? [], { id, ...properties[id] }), elementId: `4:s:${id}` });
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
      if (call.templateId === 'aggregate-presence' && aggregates) return [{ present: true }];
      if (call.templateId !== 'derived-edge-support' || !passes('P-1') || !passes('P-2') || !passes('I-1')) return [];
      return [{ p: { $type: 'path', start: node('P-1'), segments: [{ relationship: relationship(words.owns, 'P-1', 'I-1', 'o1', 'ownId'), end: node('I-1') }, { relationship: relationship(words.owns, 'P-2', 'I-1', 'o2', 'ownId'), end: node('P-2') }] } }];
    };
    return Promise.resolve({ status: 'rows', rows: rows() });
  };
}

export interface Options {
  /** Routes of an extension, for an answer only an extension asks for. */
  readonly extension?: ProfileExtension;
  readonly graph?: ReadonlyMap<string, readonly string[]>;
  /** More properties of a node, by its ID. */
  readonly properties?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly mapping?: MappingModel;
  /** The source holds every aggregated relationship it is asked after. */
  readonly aggregates?: boolean;
  /** The source answers this in place of every read by reference. */
  readonly outcome?: ExecuteOutcome;
  /** Asked first about every read by reference: what it answers stands for the source's answer. */
  readonly readBy?: (call: ExecuteCall, answer: () => Promise<ExecuteOutcome>) => Promise<ExecuteOutcome> | undefined;
  /** No delivery of a read by reference can be recorded. */
  readonly auditFails?: boolean;
  /** The policy the restriction is wrapped in. */
  readonly policy?: (restricting: Seams['policy']) => Seams['policy'];
  /** Who is signed in; the local workspace's person where none is given. */
  readonly person?: Principal;
  /** Every audit event the application records is put here too. */
  readonly events?: object[];
}

export async function started(words: Words, hidden: Hidden, store: MemoryAppStore, options: Options = {}) {
  const mapping = options.mapping ?? mappingFor(words);
  const source = answering(words, options.graph ?? graphOf(words), options);
  const executor = new TestExecutor(withOnlineIndexes(firstSource(mapping), (call) => (call.templateId.endsWith('-load-many') ? (options.readBy?.(call, () => source(call)) ?? (options.outcome === undefined ? source(call) : Promise.resolve(options.outcome))) : source(call))));
  const declaredTypesOf = () => ({ entityTypes: new Set([words.plain, words.item, words.hidden]), relationshipTypes: new Set([words.knows, words.owns, words.keptIn, words.opens]) });
  const community = communitySeams();
  const checked = checkedAuditSink(community.audit);
  const refusingReads: AuditSink = { record: (event, recording) => (event.action === 'graph.read_refs' ? Promise.reject(new Error('the audit store is down')) : checked.record(event, recording)) };
  const { person } = options;
  const restricting = restrictingPolicy({ [ME]: hidden });
  const { events } = options;
  const collecting = (sink: AuditSink): AuditSink => (events === undefined ? sink : { record: (event, recording) => (events.push(event), sink.record(event, recording)) });
  const seams = {
    ...community,
    audit: collecting(checked),
    ...(community.readAudit === undefined ? {} : { readAudit: collecting(checkedAuditSink(community.readAudit)) }),
    policy: options.policy?.(restricting) ?? restricting,
    ...(person === undefined ? {} : { principals: { resolve: () => Promise.resolve(person) } }),
    ...(options.auditFails === true ? { audit: refusingReads, readAudit: refusingReads } : {}),
  };
  const app = await buildApp({ ...(options.extension === undefined ? {} : { extension: options.extension }), webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, declaredTypesOf, referenceKeys: TEST_REFERENCE_KEYS, gate: testSourceGate(mapping, { executor, seams, declaredTypesOf, referenceKeys: TEST_REFERENCE_KEYS }).gate });
  const open = (entityType: string, stableId: string, caseRef: string) => app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', caseRef, entity: { sourceId: 'demo', entityType, stableId } } });
  const read = (id: string) => app.inject({ method: 'GET', url: `/v1/investigations/${id}` });
  return { app, store, executor, open, read };
}

/** A stored draft that holds the hidden type in every place a draft can name it, beside what stays. */
export function documentsOf(words: Words) {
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

export function expectNoSecret(words: Words, body: string): void {
  expect(secretsOf(words).filter((secret) => body.includes(secret))).toEqual([]);
}

/** An investigation of a plain starting entity with the whole draft stored and saved as a view, by a person with no restriction. */
export async function saved(words: Words) {
  const store = memoryAppStore();
  const whole = await started(words, {}, store);
  const opened = await whole.open(words.plain, 'P-1', 'CASE-1');
  expect(opened.body).toContain('"created":true');
  const { investigation: { id }, basis } = opened.json<{ investigation: { id: string }; basis: string }>();
  expect((await whole.app.inject({ method: 'PUT', url: `/v1/investigations/${id}/draft`, headers: { 'if-match': '"1"' }, payload: { ...documentsOf(words), basis } })).statusCode).toBe(200);
  const view = await whole.app.inject({ method: 'POST', url: `/v1/investigations/${id}/views`, headers: { 'if-match': '"2"' }, payload: { name: 'Whole', notes: null } });
  expect(view.statusCode).toBe(201);
  const before = await whole.read(id);
  await whole.app.close();
  const { view: named, draft } = view.json<{ view: { id: string }; draft: { version: number } }>();
  return { store, id, viewId: named.id, draftVersion: draft.version, before: investigationResponseSchema.parse(before.json()) };
}

/** The source as it is once a node has gained the hidden label since the draft was stored. */
export const relabelled = (words: Words, id: string) => new Map([...graphOf(words), [id, [...(graphOf(words).get(id) ?? []), words.Hidden]]]);

/** The policy under test with its answers versioned by the person's grants, as a signed-in person's are, so that a read carries a basis. */
export const signedIn = (grants: () => number = () => 1) => (restricting: Seams['policy']): Seams['policy'] => {
  const personVersion = () => `investigator.g${String(grants())}`;
  const { decidePerson, decideSource } = restricting;
  if (decidePerson === undefined || decideSource === undefined) throw new Error('the policy under test decides the person and the source');
  return {
    ...restricting,
    decidePerson: async (asked) => ({ ...(await decidePerson(asked)), policyVersion: personVersion() }),
    decideSource: async (asked) => {
      const decision = await decideSource(asked);
      return decision.allowed ? { ...decision, policyVersion: `${personVersion()}.s${decision.sensitiveGrant ? '1' : '0'}.m${decision.maskSensitive ? '1' : '0'}` } : decision;
    },
  };
};
