import { createHash } from 'node:crypto';
import { createRolePolicy } from '@neburyx/ee-policy';
import { masksByPolicy } from '../seams/seams.js';
import { isAuditDetailOf, MAX_STABLE_ID_BYTES, type AskFolder, type AskIntent, type GraphNode } from '@neburyx/contracts';
import { rmSync } from 'node:fs';
import { afterAll, describe, expect, it } from 'vitest';
import { createFileQueryRunner } from '../ask/file-query-run.js';
import { AppError } from '../errors.js';
import { parseMapping } from '../mapping/load.js';
import type { AuditEvent, PolicyProvider, Principal } from '../seams/seams.js';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import { memoryStoreWith } from '../testing/app-store.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { auditing, mappingOf, sourceWith } from '../testing/gate-fixtures.js';
import { fakeSourceTester } from '../testing/source-tester.js';
import { testSourceGate } from '../testing/source-gate.js';
import { makeWebRoot } from '../testing/web-root.js';
import { gateRequest, harness, LOCAL_PRINCIPAL, TestExecutor } from '../testing/gate.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { RELATED_ENTITIES } from '../testing/search-app.js';
import { facetRowOf, onlineIndexesOf, withOnlineIndexes } from '../testing/search-fixtures.js';
import { allowlistFromMapping } from './allowlist.js';
import { DEFAULT_BUDGETS } from './budgets.js';
import { createTemplateCatalog } from './catalog.js';
import { fileQueryDepsOf } from './file-query.js';
import { isNormalizedItem } from './normalize/index.js';
import { normalizeModelOf } from './normalize/model.js';
import { FULL_MASK, maskValue } from './redact/mask.js';
import { connectivityTemplate } from './templates/connectivity.js';
import { ENTITY_LOAD_ID, entityLoadTemplate } from './templates/entity-load.js';
import { SEARCH_EXACT_ID, searchExactTemplate } from './templates/search-exact.js';
import { SEARCH_FACETS_ID, searchFacetsTemplate } from './templates/search-facets.js';

const SOURCE = 'demo';
const webRoot = makeWebRoot();
afterAll(() => rmSync(webRoot, { recursive: true, force: true }));
const PACKS = [
  { type: 'widget', label: 'Widget', key: 'widgetId', secret: 'gadgetName', plain: 'code' },
  { type: 'parcel', label: 'Parcel', key: 'parcelId', secret: 'holder', plain: 'tag' },
] as const;
type Pack = (typeof PACKS)[number];

const personOf = (role: 'administrator' | 'investigator' | 'viewer' | null, extra: { readonly grants?: boolean; readonly sensitive?: boolean; readonly unread?: boolean } = {}): Principal => ({
  ...LOCAL_PRINCIPAL,
  role,
  ...(extra.unread === true ? {} : { grantsVersion: 1, grants: extra.grants === false ? [] : [{ sourceId: SOURCE, viewSensitive: extra.sensitive === true }] }),
});

interface RigOptions {
  readonly properties?: Record<string, unknown>;
  readonly maxValueBytes?: number;
}

function rig(pack: Pack, policy: PolicyProvider, options: RigOptions = {}) {
  const entity = { type: pack.type, label: pack.label, stable_id: pack.key, title: `{${pack.secret}} {${pack.plain}}`, pii: [{ property: pack.secret, class: 'name' }] };
  const mapping = parseMapping(fileOf(baseSource({ id: SOURCE, entities: [entity], relationships: [] })), 'neburyx.yaml');
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('no source');
  const node = plainNode([pack.label], { [pack.key]: 'W-1', ...(options.properties ?? { [pack.secret]: 'Ana Bea', [pack.plain]: 'one' }) });
  const events: AuditEvent[] = [];
  const executor = new TestExecutor(() => Promise.resolve(entityRows(node)));
  const parts = harness({
    catalog: createTemplateCatalog({ templates: [entityLoadTemplate] }),
    executor,
    modelFor: () => normalizeModelOf(source),
    allowlistFor: () => allowlistFromMapping(source),
    budgetsFor: () => ({ ...DEFAULT_BUDGETS, maxValueBytes: options.maxValueBytes ?? DEFAULT_BUDGETS.maxValueBytes }),
    seams: { policy, audit: { record: (event) => Promise.resolve(void events.push(event)) } },
  });
  const indexes = { sourceId: SOURCE, entries: onlineIndexesOf(source).map((row) => ({ ...row })) };
  const request = (principal: Principal, mask?: boolean) => gateRequest({ principal, sourceId: SOURCE, templateId: ENTITY_LOAD_ID, params: { entityType: pack.type, stableId: 'W-1' }, limit: 1, indexes, ...(mask === undefined ? {} : { mask }) });
  return { ...parts, executor, events, request };
}

function nodeOf(items: readonly Parameters<typeof isNormalizedItem>[0][]): GraphNode {
  const [item] = items;
  if (item === undefined || !isNormalizedItem(item)) throw new Error('the read returned no result');
  const [node] = item.nodes;
  if (node === undefined) throw new Error('no node');
  return node;
}

async function codeOf(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
    return 'ok';
  } catch (error) {
    return error instanceof AppError ? error.code : 'not an AppError';
  }
}

const PEOPLE = [
  ['an administrator', personOf('administrator')],
  ['an investigator without the sensitive-properties grant', personOf('investigator')],
  ['an investigator with the sensitive-properties grant', personOf('investigator', { sensitive: true })],
  ['a viewer', personOf('viewer')],
] as const;

describe.each(PACKS)('the policy masking floor of the gate on $type', (pack) => {
  describe.each(PEOPLE)('for %s', (_name, principal) => {
    it.each([['no mask', undefined], ['mask false', false], ['mask true', true]])('masks by policy whatever a request with %s asks', async (_case, mask) => {
      const { gate, request } = rig(pack, createRolePolicy());
      const node = nodeOf((await gate.run(request(principal, mask))).items);
      expect(node.properties.find((property) => property.key === pack.secret)).toMatchObject({ value: maskValue('Ana Bea', 'name'), masked: true, maskedBy: 'policy' });
      expect(node.display).toMatchObject({ masked: true, title: `${maskValue('Ana Bea', 'name')} one` });
      expect(JSON.stringify(node)).not.toContain('Ana');
    });
  });

  it('masks every page of a read of several pages by policy', async () => {
    const { gate, request } = rig(pack, createRolePolicy());
    const pages = await gate.runMany([request(personOf('viewer')), request(personOf('viewer'))]);
    expect(pages.map((page) => nodeOf(page.items).properties.find((property) => property.key === pack.secret)?.maskedBy)).toEqual(['policy', 'policy']);
  });
});

describe.each(PACKS)('values the policy floor meets on $type', (pack) => {
  const viewer = personOf('viewer');

  it('gives a value left out for the size bound the full mask and the policy marker', async () => {
    const { gate, request } = rig(pack, createRolePolicy(), { properties: { [pack.secret]: 'Ana '.repeat(100), [pack.plain]: 'one' }, maxValueBytes: 64 });
    const node = nodeOf((await gate.run(request(viewer))).items);
    expect(node.properties.find((property) => property.key === pack.secret)).toMatchObject({ value: FULL_MASK, masked: true, maskedBy: 'policy' });
    expect(JSON.stringify(node)).not.toContain('Ana');
  });

  it('masks by policy a hit that no reference could be made for, with its title', async () => {
    const entity = { type: pack.type, label: pack.label, stable_id: pack.key, title: `{${pack.secret}} {${pack.plain}}`, search: [pack.key], pii: [{ property: pack.secret, class: 'name' }] };
    const [source] = parseMapping(fileOf(baseSource({ id: SOURCE, entities: [entity], relationships: [] })), 'neburyx.yaml').sources;
    if (source === undefined) throw new Error('no source');
    const found = plainNode([pack.label], { [pack.key]: 'x'.repeat(MAX_STABLE_ID_BYTES + 1), [pack.secret]: 'Ana Bea', [pack.plain]: 'one' });
    const { gate } = harness({
      catalog: createTemplateCatalog({ templates: [searchExactTemplate] }),
      executor: new TestExecutor(() => Promise.resolve(entityRows(found))),
      modelFor: () => normalizeModelOf(source),
      allowlistFor: () => allowlistFromMapping(source),
      seams: { policy: createRolePolicy() },
    });
    const indexes = { sourceId: SOURCE, entries: onlineIndexesOf(source).map((row) => ({ ...row })) };
    const params = { text: 'A-1', targets: [{ entityType: pack.type, property: pack.key, match: 'value' }] };
    const [item] = (await gate.run(gateRequest({ principal: viewer, sourceId: SOURCE, templateId: SEARCH_EXACT_ID, params, limit: 25, indexes, mask: false }))).items;
    if (item === undefined || !isNormalizedItem(item)) throw new Error('the read returned no result');
    const [hit] = item.unreferenced;
    expect(hit).toMatchObject({ reason: 'stable-id-over-bound', masked: true, title: `${maskValue('Ana Bea', 'name')} one` });
    expect(hit?.properties.find((property) => property.key === pack.secret)).toMatchObject({ value: maskValue('Ana Bea', 'name'), masked: true, maskedBy: 'policy' });
    expect(JSON.stringify(item)).not.toContain('Ana');
  });

  it('leaves a missing property missing', async () => {
    const { gate, request } = rig(pack, createRolePolicy(), { properties: { [pack.plain]: 'one' } });
    const node = nodeOf((await gate.run(request(viewer))).items);
    const missing = node.properties.find((property) => property.key === pack.secret);
    expect(missing?.masked ?? false).toBe(false);
    expect(missing?.value).toBeUndefined();
  });
});

describe('a style rule on a personal-data property', () => {
  it('cannot be configured, so no rule can tell a masked value', () => {
    const entity = { type: 'widget', label: 'Widget', stable_id: 'widgetId', pii: [{ property: 'holder', class: 'name' }] };
    const rule = { id: 'holder-is', label: 'holder-is', applies_to: 'widget', when: { property: 'holder', op: 'eq', value: 'Ana Bea' }, effect: { badge: 'amber' } };
    expect(() => parseMapping(fileOf(baseSource({ id: SOURCE, entities: [entity], relationships: [], style_rules: [rule] })), 'neburyx.yaml')).toThrow(/a style rule cannot read/);
  });
});

describe('a file query under the policy floor', () => {
  const sha = (text: string): string => createHash('sha256').update(text, 'utf8').digest('hex');
  const mapping = mappingOf(sourceWith('alpha', { entities: [{ type: 'person', label: 'Person', stable_id: 'id', title: '{name}', pii: [{ property: 'name', class: 'name' }] }, { type: 'contact', label: 'Contact', stable_id: 'email', title: '{nickname}', pii: [{ property: 'email', class: 'email' }] }, { type: 'order_line', label: 'Order Line', stable_id: 'id' }] }));
  const intent = (name: string, text: string): AskIntent => ({ name, parameters: [], kind: 'query', query: { text, sha256: sha(text) } });
  const NAMED = intent('by-name', "MATCH (p:Person) WHERE p.name = 'x' RETURN p");
  const PLAIN = intent('all', 'MATCH (p:Person) RETURN p');
  const intents = [NAMED, PLAIN];
  const folder: AskFolder = {
    sourceIds: ['alpha'],
    source: (id) => (id === 'alpha' ? { classification: { text: '', sha256: '' }, intents } : undefined),
    intent: (id, name) => (id === 'alpha' ? intents.find((each) => each.name === name) : undefined),
  };

  function files(returned: readonly Record<string, unknown>[] = [], policy: PolicyProvider = createRolePolicy()) {
    const executor = new TestExecutor(() => Promise.resolve({ status: 'rows', rows: returned.map((node) => ({ p: node })) }));
    const record = auditing();
    const { gate } = testSourceGate(mapping, { executor, seams: { ...record.seams, policy }, fileQueries: fileQueryDepsOf(() => folder) });
    const runner = createFileQueryRunner({ gate });
    const run = (chosen: AskIntent) => runner.run({ traceId: 'tr-file', principal: { ...personOf('viewer'), grants: [{ sourceId: 'alpha', viewSensitive: false }] }, sourceId: 'alpha', intent: chosen.name, values: {}, mask: false });
    return { run, executor, record };
  }

  it('refuses one that may use a masked property, with no read and one event', async () => {
    const { run, executor, record } = files();
    await expect(run(NAMED)).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'file-query-masked' } });
    expect(executor.calls).toEqual([]);
    expect(record.events).toHaveLength(1);
  });

  it('says in the event of its run that the policy could not decide', async () => {
    const { run, record } = files([], { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'policy-unavailable' }) });
    await expect(run(PLAIN)).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    const [event] = record.events;
    expect(event?.detail).toEqual({ fileQuery: { intent: 'all', queryHash: sha('MATCH (p:Person) RETURN p') }, reason: 'policy-unavailable' });
    expect(isAuditDetailOf(event?.action ?? '', event?.detail)).toBe(true);
  });

  it('runs one that uses none, and masks by policy every result form it returns, though the request asked for no mask', async () => {
    const { run, executor } = files([
      plainNode(['Person'], { id: 'p-1', name: 'Ana Bea' }, '4:fixture:1'),
      plainNode(['Contact'], { email: 'ana.bea@example.test' }, '4:fixture:3'),
    ]);
    const answer = await run(PLAIN);
    expect(executor.calls).toHaveLength(1);
    const [person, contact] = answer.nodes;
    const byPolicy = (value: string, piiClass: 'name' | 'email') => ({ value: maskValue(value, piiClass), masked: true, maskedBy: 'policy' });
    expect(person?.properties.find((property) => property.key === 'name')).toMatchObject(byPolicy('Ana Bea', 'name'));
    // a keyed node with no title of its own falls back to its type and its ID, which is the personal value itself
    expect(contact?.display.masked).toBe(true);
    expect(JSON.stringify(answer)).not.toMatch(/Ana Bea|ana\.bea@/);
  });
});

describe('the reads of the system under a policy', () => {
  it('asks no policy and reads as before', async () => {
    const down: PolicyProvider = { authorizeSource: () => Promise.reject(new Error('down')), decidePerson: () => Promise.reject(new Error('down')) };
    const executor = new TestExecutor(() => Promise.resolve({ status: 'rows', rows: [] }));
    const { system } = harness({ catalog: createTemplateCatalog({ templates: [connectivityTemplate] }), executor, seams: { policy: down } });
    await system.run({ traceId: 'tr-system', sourceId: 'alpha', templateId: 'connectivity', params: {}, limit: 1 });
    expect(executor.calls).toHaveLength(1);
  });
});

describe('the policy masking floor when the policy does not allow', () => {
  const [pack] = PACKS;

  it.each([
    ['no grant for the source', personOf('administrator', { grants: false })],
    ['no role', personOf(null)],
    ['grants that could not be read', personOf('investigator', { unread: true })],
  ])('refuses a person with %s without reading the source', async (_name, principal) => {
    const { gate, request, executor, events } = rig(pack, createRolePolicy());
    await expect(gate.run(request(principal))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(executor.calls).toEqual([]);
    expect(events.map((event) => event.result)).toEqual(['denied']);
  });

  it('reads nothing when the policy cannot answer', async () => {
    const policy: PolicyProvider = { authorizeSource: () => Promise.resolve({ allowed: true }), decidePerson: () => Promise.reject(new Error('the policy store is down')) };
    const { gate, request, executor } = rig(pack, policy);
    await expect(gate.run(request(personOf('viewer')))).rejects.toBeInstanceOf(AppError);
    expect(executor.calls).toEqual([]);
  });

  it('refuses a read when the policy answers that it is unavailable', async () => {
    const policy: PolicyProvider = { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'policy-unavailable' }), decidePerson: () => Promise.resolve({ allowed: false, reason: 'policy-unavailable' }) };
    const { gate, request, executor } = rig(pack, policy);
    await expect(gate.run(request(personOf('viewer')))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(executor.calls).toEqual([]);
  });

  it('says in the denied event that the policy could not decide, and gives a lost right no reason', async () => {
    const unable = rig(pack, { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'policy-unavailable' }) });
    await expect(unable.gate.run(unable.request(personOf('viewer')))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    await expect(unable.gate.runMany([unable.request(personOf('viewer'))])).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(unable.events.map((event) => [event.result, event.detail])).toEqual([['denied', { reason: 'policy-unavailable' }], ['denied', { reason: 'policy-unavailable' }]]);
    expect(unable.events.every((event) => isAuditDetailOf(event.action, event.detail))).toBe(true);
    const lost = rig(pack, createRolePolicy());
    await expect(lost.gate.run(lost.request(personOf('viewer', { grants: false })))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(lost.events.map((event) => [event.result, event.detail])).toEqual([['denied', undefined]]);
  });

  it('reads nothing when the decision of the person is refused, though the source is allowed', async () => {
    const policy: PolicyProvider = { authorizeSource: () => Promise.resolve({ allowed: true }), decidePerson: () => Promise.resolve({ allowed: false, reason: 'policy-unavailable' }) };
    const { gate, request, executor, events } = rig(pack, policy);
    await expect(gate.run(request(personOf('viewer'), false))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    await expect(gate.runMany([request(personOf('viewer'))])).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(executor.calls).toEqual([]);
    expect(events.map((event) => event.result)).toEqual(['denied', 'denied']);
  });
});

describe('a configured policy that says nothing of the person', () => {
  const [pack] = PACKS;

  it('masks, whatever the request asked, as it cannot be read as the Community policy', async () => {
    const silent: PolicyProvider = { authorizeSource: () => Promise.resolve({ allowed: true }) };
    const { gate, request } = rig(pack, silent);
    const node = nodeOf((await gate.run(request(LOCAL_PRINCIPAL, false))).items);
    expect(node.properties.find((property) => property.key === pack.secret)).toMatchObject({ masked: true, maskedBy: 'policy' });
    expect(JSON.stringify(node)).not.toContain('Ana');
    expect(await masksByPolicy(silent, LOCAL_PRINCIPAL)).toBe(true);
  });
});

describe('a gate with no policy', () => {
  const [pack] = PACKS;

  it('returns values to an unmasked request and marks a masked one as asked by the request', async () => {
    const { gate, request } = rig(pack, communitySeams().policy);
    const plain = nodeOf((await gate.run(request(LOCAL_PRINCIPAL))).items);
    expect(plain.properties.find((property) => property.key === pack.secret)).toMatchObject({ value: 'Ana Bea', masked: false });
    const masked = nodeOf((await gate.run(request(LOCAL_PRINCIPAL, true))).items);
    expect(masked.properties.find((property) => property.key === pack.secret)).toMatchObject({ masked: true, maskedBy: 'request' });
  });
});

describe('the policy masking floor before a read', () => {
  const [pack] = PACKS;
  const mapping = parseMapping(fileOf(baseSource({ id: SOURCE, entities: RELATED_ENTITIES, relationships: [] })), 'neburyx.yaml');
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('no source');
  const probe = { kind: 'search' as const, entityType: 'widget', property: 'ownerName', match: 'value' as const };
  const indexes = { sourceId: SOURCE, entries: onlineIndexesOf(source).map((row) => ({ ...row })) };

  it.each(PEOPLE)('refuses a count over a personal-data property for %s with no read', async (_name, principal) => {
    const events: AuditEvent[] = [];
    const executor = new TestExecutor((call) => Promise.resolve(facetRowOf(call, 1)));
    const { gate } = harness({ catalog: createTemplateCatalog({ templates: [searchFacetsTemplate] }), executor, modelFor: () => normalizeModelOf(source), allowlistFor: () => allowlistFromMapping(source), seams: { policy: createRolePolicy(), audit: { record: (event) => Promise.resolve(void events.push(event)) } } });
    const request = gateRequest({ principal, sourceId: SOURCE, templateId: SEARCH_FACETS_ID, params: { text: 'T-1', probes: [{ targets: [probe] }] }, limit: 25, indexes, mask: false });
    await expect(gate.run(request)).rejects.toMatchObject({ code: 'INVALID_REQUEST' });
    expect(executor.calls).toEqual([]);
    expect(events).toHaveLength(1);
  });

  it('serves the entity of the same source through the application with the values masked', async () => {
    const entity = { type: pack.type, label: pack.label, stable_id: pack.key, title: `{${pack.secret}} {${pack.plain}}`, pii: [{ property: pack.secret, class: 'name' }] };
    const appMapping = parseMapping(fileOf(baseSource({ id: SOURCE, entities: [entity], relationships: [] })), 'neburyx.yaml');
    const [appSource] = appMapping.sources;
    if (appSource === undefined) throw new Error('no source');
    const rows = entityRows(plainNode([pack.label], { [pack.key]: 'W-1', [pack.secret]: 'Ana Bea', [pack.plain]: 'one' }));
    const executor = new TestExecutor(withOnlineIndexes(appSource, () => Promise.resolve(rows)));
    const seams = { ...communitySeams(), policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(personOf('viewer')) } };
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryStoreWith({ sources: [] }), mapping: appMapping, seams, sourceTester: fakeSourceTester(appMapping).tester, gate: testSourceGate(appMapping, { executor, seams }).gate });
    const response = await app.inject({ url: `/v1/entities/${SOURCE}/${pack.type}/W-1?mask=false` });
    await app.close();
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('Ana');
    expect(response.body).toContain('"maskedBy":"policy"');
  });
});
