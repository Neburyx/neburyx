import { rmSync } from 'node:fs';
import { createRolePolicy } from '@neburyx/ee-policy';
import { oversightOpenResponseSchema, type LayoutDocument, type QueryContextDocument } from '@neburyx/contracts';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { identityHashOf } from '../registry/identity-hash.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, PolicyProvider, Principal, Seams } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryStoreWith } from '../testing/app-store.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { makeWebRoot } from '../testing/web-root.js';

const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));

const entities = [
  { type: 'widget', label: 'Widget', stable_id: 'widgetId', pii: [{ property: 'holder', class: 'name' }], filterable: ['grade'] },
  { type: 'gadget', label: 'Gadget', stable_id: 'gadgetId' },
];
const relationships = [{ type: 'LINKS', from: 'widget', to: 'gadget' }];
const sources = ['open', 'secret'].map((id) => baseSource({ id, uri: `neo4j+s://${id}.example.test:7687`, entities, relationships }));
const mapping = parseMapping(fileOf(...sources), 'neburyx.yaml');

const ADMIN = LOCAL_IDENTITY.principal.id;
const OTHER = '0192f000-0000-7000-8000-000000000002';
const ID = '0192f000-0000-7000-8000-000000000a01';
const administrator: Principal = { ...LOCAL_IDENTITY.principal, role: 'administrator', grantsVersion: 1, grants: ['open', 'retired'].map((sourceId) => ({ sourceId, viewSensitive: true })) };

const node = (t: string, id: string) => ({ t, id, pinned: false, hidden: false, groupId: null });
const layoutOf = (...nodes: ReturnType<typeof node>[]): LayoutDocument => ({ schemaVersion: 1, layout: 'force', nodes, edges: [], groups: [] });
const contextOf = (nodes: readonly { t: string; id: string }[], properties: QueryContextDocument['filters']['properties'] = []): QueryContextDocument => ({
  schemaVersion: 1,
  loaded: { nodes: nodes.map(({ t, id }) => ({ t, id })), edges: [] },
  expansions: [],
  filters: { entityTypes: [], relTypes: [], time: null, properties },
});

interface Saved {
  readonly ownerId?: string;
  readonly sourceId?: string;
  readonly properties?: QueryContextDocument['filters']['properties'];
  readonly typedTitle?: string;
  readonly nodes?: ReturnType<typeof node>[];
}

interface Options {
  readonly person?: Principal;
  readonly signedIn?: boolean;
  readonly policy?: PolicyProvider;
  readonly failAudit?: boolean;
  readonly failRefusalAudit?: boolean;
  readonly declares?: boolean;
  /** What the source answers for every node read. */
  readonly found?: ReturnType<typeof plainNode>;
  /** Sees every read of the source, and answers it in place of the rows where it returns an answer. */
  readonly read?: (call: ExecuteCall) => Promise<ExecuteOutcome> | undefined;
}

async function started(options: Options = {}) {
  const store = memoryStoreWith({ userNames: { [ADMIN]: 'Avery Quinn', [OTHER]: 'Maya Chen' } });
  const events: AuditEvent[] = [];
  const refusals: AuditEvent[] = [];
  let person = options.person ?? administrator;
  const seams: Seams = {
    ...communitySeams(),
    ...(options.signedIn === false ? {} : { policy: options.policy ?? createRolePolicy(), principals: { resolve: () => Promise.resolve(person) } }),
    audit: { record: async (event) => (options.failRefusalAudit === true ? Promise.reject(new Error('the queue is full')) : void refusals.push(event)) },
    readAudit: { record: async (event) => (options.failAudit === true ? Promise.reject(new Error('the store is down')) : void events.push(event)) },
  };
  const found = options.found ?? plainNode(['Widget'], { widgetId: 'W-1', holder: 'Sam Rivera' });
  const executor = new TestExecutor(
    withOnlineIndexes(mapping.sources[0] ?? (() => { throw new Error('the mapping has no source'); })(), (call) =>
      // a batched read answers a row for each reference it holds
      options.read?.(call) ?? Promise.resolve(Array.isArray(call.parameters['refs']) ? { status: 'rows', rows: call.parameters['refs'].map((_ref, i) => ({ i, dup: false, n: found })) } : entityRows(found)),
    ),
  );
  const declared = options.declares === true ? { declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['LINKS']), ruleDigestOf: () => '0123456789abcdef' }) } : {};
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store, mapping, seams, ...declared, gate: testSourceGate(mapping, { executor, seams, ...declared }).gate });
  async function save({ ownerId = OTHER, sourceId = 'open', properties = [], typedTitle, nodes = [node('widget', 'W-1')] }: Saved = {}): Promise<void> {
    const source = mapping.sources.find((candidate) => candidate.id === sourceId);
    await store.createInvestigation({ id: ID, sourceId, sourceIdentityHash: source === undefined ? 'retired' : identityHashOf(source), ownerId, title: 'Widget W-1', caseRef: 'REF-1', startingEntityType: 'widget', startingStableId: 'W-1', draft: { id: '0192f000-0000-7000-8000-000000000d01', layout: layoutOf(...nodes), queryContext: contextOf(nodes, properties), mappingHash: source?.configHash ?? 'm', contentHash: 'c1', nodeCount: nodes.length, edgeCount: 0, countsPolicyVersion: 'none' } });
    const row = store.investigations[0];
    if (row !== undefined && typedTitle !== undefined) store.investigations[0] = { ...row, title: typedTitle, titleSource: 'typed' };
  }
  const view = (id: string, createdAt: string, nodes: ReturnType<typeof node>[], extra: { deletedAt?: string } = {}) =>
    store.namedViews.push({ id, investigationId: ID, name: 'A name nobody else sees', notes: 'a note nobody else sees', layout: layoutOf(...nodes), queryContext: contextOf(nodes), contentHash: 'c2', mappingHash: mapping.sources[0]?.configHash ?? 'm', createdAt, version: 1, ...extra });
  const get = async (id = ID) => {
    const response = await app.inject({ method: 'GET', url: `/v1/investigations/${id}/oversight` });
    return { status: response.statusCode, text: response.body, body: response.json() as { error?: { code: string; message: string } } };
  };
  const open = async () => {
    const answer = await get();
    expect(answer.status, answer.text).toBe(200);
    return oversightOpenResponseSchema.parse(answer.body);
  };
  const asked: string[] = [];
  for (const name of Object.keys(store) as (keyof typeof store)[]) {
    const held = store[name];
    if (typeof held === 'function') Object.assign(store, { [name]: (...args: unknown[]) => (asked.push(name), (held as (...passed: unknown[]) => unknown)(...args)) });
  }
  return { app, store, events, refusals, executor, asked, save, view, get, open, signIn: (next: Principal) => void (person = next) };
}

describe("who may open another person's investigation", () => {
  it.each(['investigator', 'viewer'] as const)('refuses a person of the role %s, with a denied event and nothing of it', async (role) => {
    const { save, get, refusals, events } = await started({ person: { ...administrator, role } });
    await save();
    const answer = await get();
    expect([answer.status, answer.body.error?.code]).toEqual([403, 'ACCESS_DENIED']);
    expect(refusals).toEqual([expect.objectContaining({ action: 'investigation.open.oversight', result: 'denied', actorRole: role })]);
    expect(refusals[0]).not.toHaveProperty('sourceId');
    expect(events).toEqual([]);
  });

  it('refuses a person who is not an Administrator though the queue does not take the event', async () => {
    const { save, get } = await started({ person: { ...administrator, role: 'investigator' }, failRefusalAudit: true });
    await save();
    expect((await get()).body.error?.code).toBe('ACCESS_DENIED');
  });

  it('is not a request where no one signs in', async () => {
    const { save, get } = await started({ signedIn: false });
    await save();
    expect((await get()).body.error?.code).toBe('INVALID_REQUEST');
  });

  type Rig = Awaited<ReturnType<typeof started>>;
  /** Each way an ID names nothing the Administrator may open; the last is on a source without their grant. */
  const NOTHING_TO_OPEN: readonly (readonly [(rig: Rig) => Promise<unknown>, string])[] = [
    [() => Promise.resolve(), '0192f000-0000-7000-8000-00000000ffff'],
    [() => Promise.resolve(), 'not-an-id'],
    [(rig) => rig.save({ ownerId: ADMIN }), ID],
    [async (rig) => { await rig.save(); await rig.store.deleteInvestigation({ investigationId: ID, ownerId: OTHER, expectedVersion: 1, retentionDays: async () => 30, beforeCommit: () => Promise.resolve() }); }, ID],
    [(rig) => rig.save({ sourceId: 'secret' }), ID],
  ];

  async function answersTo(options: Parameters<typeof started>[0] = {}) {
    const answers: unknown[] = [];
    const rigs: Rig[] = [];
    for (const [arrange, asked] of NOTHING_TO_OPEN) {
      const rig = await started(options);
      await arrange(rig);
      const answer = await rig.get(asked);
      answers.push([answer.status, answer.body.error?.code, answer.body.error?.message]);
      rigs.push(rig);
    }
    // the answers are compared as they are, so a failure shows the one that differs
    for (const answer of answers) expect(answer).toEqual(answers[0]);
    return { first: answers[0], rigs };
  }

  it('answers an unknown, a malformed, an own, a deleted and an ungranted one alike, each with one stored event, and names the source only for the last', async () => {
    const { first, rigs } = await answersTo();
    expect(first).toEqual([404, 'NOT_FOUND', expect.any(String)]);
    const refused = { actorId: ADMIN, actorRole: 'administrator', action: 'investigation.open.oversight', result: 'refused', traceId: expect.any(String) };
    expect(rigs.map((rig) => rig.events)).toEqual([[refused], [refused], [refused], [refused], [{ ...refused, result: 'denied', sourceId: 'secret' }]]);
    expect(rigs.flatMap((rig) => rig.refusals)).toEqual([]);
  });

  it('answers none of them NOT_FOUND when the event cannot be stored, and all of them alike', async () => {
    const { first } = await answersTo({ failAudit: true });
    expect(first).toEqual([503, 'AUDIT_UNAVAILABLE', expect.any(String)]);
  });

  it('answers nothing of it when decidePerson of the policy fails', async () => {
    const { save, get, events } = await started({ policy: { ...createRolePolicy(), decidePerson: () => Promise.reject(new Error('the policy could not answer')) } });
    await save();
    const answer = await get();
    expect([answer.status, answer.body.error?.code, Object.keys(answer.body)]).toEqual([500, 'INTERNAL_ERROR', ['error']]);
    expect(events).toEqual([]);
  });

  it('answers every one of them as a fault when decideSource of the policy fails, as it answers one that is there', async () => {
    const policy: PolicyProvider = { ...createRolePolicy(), decideSource: () => Promise.reject(new Error('the policy could not answer')) };
    const { first, rigs } = await answersTo({ policy });
    expect(first).toEqual([500, 'INTERNAL_ERROR', expect.any(String)]);
    const there = await started({ policy });
    await there.save();
    const answer = await there.get();
    expect([answer.status, answer.body.error?.code, answer.body.error?.message]).toEqual(first);
    expect([...rigs, there].flatMap((rig) => rig.events)).toEqual([]);
  });
});

describe('an open under oversight', () => {
  it('is recorded with the investigation, its source and its owner before it is answered, once each time', async () => {
    const { save, open, events } = await started();
    await save();
    await open();
    await open();
    const event = { actorId: ADMIN, actorRole: 'administrator', action: 'investigation.open.oversight', result: 'success', sourceId: 'open', investigationId: ID, resourceType: 'user', resourceRef: OTHER, traceId: expect.any(String) };
    expect(events).toEqual([event, event]);
  });

  it('answers nothing of the investigation when the open cannot be recorded', async () => {
    const { save, get } = await started({ failAudit: true });
    await save({ typedTitle: 'Held back' });
    const answer = await get();
    expect([answer.status, answer.body.error?.code, Object.keys(answer.body)]).toEqual([503, 'AUDIT_UNAVAILABLE', ['error']]);
    expect(answer.text).not.toContain('Held back');
  });

  it('says the access it was made under, as the read of its elements says its own', async () => {
    const { app, save, open } = await started();
    await save();
    const answer = await open();
    const read = await app.inject({ method: 'POST', url: '/v1/graph/read-refs', payload: { sourceId: 'open', entities: [{ sourceId: 'open', entityType: 'widget', stableId: 'W-1' }] } });
    expect(read.statusCode, read.body).toBe(200);
    expect(answer.access).toBeDefined();
    expect(answer.access).toBe(read.json<{ access?: string }>().access);
    expect(answer.reusable).toBe(true);
  });

  it('shows the newest named view that is not deleted, and the draft where there is none', async () => {
    const { save, view, open } = await started();
    await save();
    expect((await open()).layout.nodes.map((entry) => entry.id)).toEqual(['W-1']);
    view('0192f000-0000-7000-8000-000000000e01', '2026-11-06T10:00:00.000Z', [node('widget', 'older')]);
    view('0192f000-0000-7000-8000-000000000e02', '2026-11-07T10:00:00.000Z', [node('widget', 'newer')]);
    view('0192f000-0000-7000-8000-000000000e03', '2026-11-08T10:00:00.000Z', [node('widget', 'deleted')], { deletedAt: '2026-11-09T10:00:00.000Z' });
    expect((await open()).queryContext.loaded.nodes.map((entry) => entry.id)).toEqual(['newer']);
  });

  it("holds the owner's name and no version, save, note, view name or count, and changes nothing stored", async () => {
    const { save, view, get, open, store } = await started();
    await save();
    view('0192f000-0000-7000-8000-000000000e01', '2026-11-06T10:00:00.000Z', [node('widget', 'W-1')]);
    const stored = JSON.stringify([store.investigations, store.drafts, store.namedViews]);
    expect((await open()).investigation).toMatchObject({ access: 'oversight', owner: { name: 'Maya Chen' }, caseRef: 'REF-1' });
    const { text } = await get();
    expect(text).not.toMatch(/nobody else sees/);
    for (const key of ['"version"', '"save"', '"notes"', '"basedOnViewId"', '"savedCheckedList"', '"nodeCount"', '"basis"', '"accessChanged"']) expect(text).not.toContain(key);
    expect(JSON.stringify([store.investigations, store.drafts, store.namedViews])).toBe(stored);
  });

  it('leaves out a filter on personal data without listing it as dropped, and keeps the others', async () => {
    const properties = [
      { key: 'holder', op: 'in', values: ['Sam Rivera'], on: 'entity' as const, type: 'widget', kind: 'text' as const },
      { key: 'grade', op: 'in', values: ['a'], on: 'entity' as const, type: 'widget', kind: 'text' as const },
    ];
    const { save, get, open } = await started();
    await save({ properties });
    expect((await open()).queryContext.filters.properties.map((entry) => entry.key)).toEqual(['grade']);
    expect((await get()).text).not.toMatch(/holder|Sam Rivera/);
  });

  it('leaves out, unlisted, a filter that names a type the mapping no longer has and a key that is personal data on another', async () => {
    const properties = [{ key: 'holder', op: 'in', values: ['Sam Rivera'], on: 'entity' as const, type: 'retired', kind: 'text' as const }];
    const { save, get, open, store } = await started();
    await save({ properties });
    // saved under an earlier mapping, so what no longer fits is listed
    const draft = store.drafts[0];
    if (draft !== undefined) store.drafts[0] = { ...draft, mappingHash: 'earlier' };
    const answer = await open();
    expect(answer.queryContext.filters.properties).toEqual([]);
    expect(answer.mappingChange?.droppedFilters ?? []).toEqual([]);
    expect((await get()).text).not.toMatch(/holder|Sam Rivera/);
  });

  it('holds nothing of a type restricted for the reader, and no sign that anything was left out', async () => {
    const roles = createRolePolicy();
    const policy: PolicyProvider = { ...roles, decideSource: async (request) => { const decision = await roles.decideSource?.(request); if (decision === undefined) throw new Error('the role policy decides sources'); return decision.allowed ? { ...decision, restrictedEntityTypes: ['widget'] } : decision; } };
    const { save, get, open } = await started({ policy, declares: true, found: plainNode(['Gadget'], { gadgetId: 'gadget-one' }) });
    await save({ nodes: [node('widget', 'W-1'), node('gadget', 'gadget-one')], properties: [{ key: 'grade', op: 'in', values: ['a'], on: 'entity', type: 'widget', kind: 'text' }] });
    const answer = await open();
    expect(answer.investigation).toMatchObject({ title: 'Investigation', startingEntity: null });
    expect(answer.layout.nodes.map((entry) => entry.id)).toEqual(['gadget-one']);
    expect((await get()).text).not.toMatch(/widget|W-1|grade/);
  });

  it('cancels the check of a restricted reader where the request goes away', async () => {
    const roles = createRolePolicy();
    const policy: PolicyProvider = { ...roles, decideSource: async (request) => { const decision = await roles.decideSource?.(request); if (decision === undefined) throw new Error('the role policy decides sources'); return decision.allowed ? { ...decision, restrictedEntityTypes: ['widget'] } : decision; } };
    const reads: ExecuteCall[] = [];
    let release = (): void => undefined;
    const held = (call: ExecuteCall) => {
      reads.push(call);
      return new Promise<ExecuteOutcome>((resolve) => (release = () => resolve({ status: 'rows', rows: [] })));
    };
    const { app, save } = await started({ policy, declares: true, read: held });
    await save({ nodes: [node('gadget', 'gadget-one')] });
    const base = await app.listen({ port: 0, host: '127.0.0.1' });
    const client = new AbortController();
    const sent = fetch(`${base}/v1/investigations/${ID}/oversight`, { signal: client.signal }).catch(() => undefined);
    await vi.waitFor(() => expect(reads.length).toBeGreaterThan(0));
    client.abort();
    await sent;
    await vi.waitFor(() => expect(reads[0]?.signal?.aborted).toBe(true));
    release();
    await app.close();
    expect(reads).toHaveLength(1);
  });

  it('judges each open by the access of that moment: none without the grant, and nothing of a type hidden since', async () => {
    let hidden: string[] = [];
    const roles = createRolePolicy();
    const policy: PolicyProvider = { ...roles, decideSource: async (request) => { const decision = await roles.decideSource?.(request); if (decision === undefined) throw new Error('the role policy decides sources'); return decision.allowed ? { ...decision, restrictedEntityTypes: hidden } : decision; } };
    const { save, get, open, signIn } = await started({ policy, declares: true, found: plainNode(['Gadget'], { gadgetId: 'gadget-one' }) });
    await save({ nodes: [node('widget', 'W-1'), node('gadget', 'gadget-one')] });
    expect((await open()).layout.nodes.map((entry) => entry.id)).toEqual(['W-1', 'gadget-one']);
    signIn({ ...administrator, grantsVersion: 2, grants: [] });
    const [lost, unknown] = [await get(), await get('0192f000-0000-7000-8000-000000000fff')];
    expect([lost.status, lost.body.error?.code, lost.body.error?.message]).toEqual([404, unknown.body.error?.code, unknown.body.error?.message]);
    signIn({ ...administrator, grantsVersion: 3 });
    hidden = ['widget'];
    expect((await open()).layout.nodes.map((entry) => entry.id)).toEqual(['gadget-one']);
    expect((await get()).text).not.toMatch(/widget|W-1/);
  });

  it('answers only the source state, the case reference and a plain title for a source taken out of the configuration, reading nothing', async () => {
    const { save, open, executor } = await started();
    await save({ sourceId: 'retired' });
    const answer = await open();
    expect(answer.investigation).toMatchObject({ sourceState: 'removed', title: 'Investigation', caseRef: 'REF-1', startingEntity: null });
    expect([answer.layout.nodes, answer.queryContext.loaded.nodes, answer.queryContext.filters.properties]).toEqual([[], [], []]);
    expect(executor.calls).toEqual([]);
  });
});

describe('what an oversight open reaches', () => {
  it('asks the store whose the one stored investigation is, then for it, and for nothing made from it', async () => {
    const { save, open, asked } = await started();
    await save();
    asked.length = 0;
    await open();
    expect(asked).toEqual(['readOversightTarget', 'readForOversight']);
  });

  it('answers one deleted between the two reads as nothing to open, and names no source', async () => {
    const { save, get, store, events } = await started();
    await save();
    store.readForOversight = () => Promise.resolve(undefined);
    expect((await get()).body.error?.code).toBe('NOT_FOUND');
    expect(events).toEqual([expect.objectContaining({ action: 'investigation.open.oversight', result: 'refused' })]);
    expect(events[0]).not.toHaveProperty('sourceId');
  });

  it('does not read the documents of an investigation on a source without a grant', async () => {
    const { save, get, asked } = await started();
    await save({ sourceId: 'secret' });
    asked.length = 0;
    await get();
    expect(asked).toEqual(['readOversightTarget']);
  });

  it("leaves the reads of its elements to be the reader's own reads, masked and audited as theirs", async () => {
    const { app, save, open, events, refusals } = await started({ person: { ...administrator, grants: [{ sourceId: 'open', viewSensitive: true }] } });
    await save();
    await open();
    const before = events.length + refusals.length;
    const read = await app.inject({ method: 'GET', url: '/v1/entities/open/widget/W-1' });
    expect(read.statusCode, read.body).toBe(200);
    expect(read.body).not.toContain('Sam Rivera');
    const recorded = [...events, ...refusals].slice(before);
    expect(recorded.filter((event) => event.action === 'entity.load')).toEqual([expect.objectContaining({ actorId: ADMIN, actorRole: 'administrator', result: 'success', sourceId: 'open' })]);
    expect((await app.inject({ method: 'GET', url: '/v1/entities/secret/widget/W-1' })).statusCode).toBe(404);
  });
});
