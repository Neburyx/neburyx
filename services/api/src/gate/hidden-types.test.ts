import { describe, expect, it } from 'vitest';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Principal } from '../seams/seams.js';
import { LOCAL_PRINCIPAL, TestExecutor, testCatalog, testTemplate } from '../testing/gate.js';
import { DECLARED, hiddenMapping, hiddenSource, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { mappingOf } from '../testing/gate-fixtures.js';
import { restrictionKeyOf } from '../mapping/narrow.js';
import { firstSource } from '../testing/mapping.js';
import { onlineIndexesOf } from '../testing/search-fixtures.js';
import { testSourceGate } from '../testing/source-gate.js';
import type { ExecuteCall, ExecuteOutcome } from './executor.js';
import { createReadLog } from './read-log.js';
import { entityLoadTemplate, ENTITY_LOAD_ID } from './templates/entity-load.js';
import { SCHEMA_INDEXES_ID } from './templates/schema-indexes.js';
import { SCHEMA_TOKENS_ID } from './templates/schema-tokens.js';

const person = (id: string): Principal => ({ ...LOCAL_PRINCIPAL, id });
const node = (elementId: string, labels: readonly string[], properties: Record<string, unknown> = { id: 'p1' }) => ({ $type: 'node', elementId, labels, properties });

function rig(hidden: Readonly<Record<string, Hidden>>, rows: (call: ExecuteCall) => ExecuteOutcome = () => ({ status: 'rows', rows: [{ n: node('n1', ['Person']) }] })) {
  const executor = new TestExecutor((call) => Promise.resolve(call.templateId === SCHEMA_INDEXES_ID ? { status: 'rows', rows: [{ indexes: [], truncated: false }] } : rows(call)));
  return testSourceGate(hiddenMapping(), { seams: { ...communitySeams(), policy: restrictingPolicy(hidden) }, declaredTypesOf: DECLARED, executor });
}

const read = (entityType: string, principal = person('a'), indexes: { indexes: 'unverified' } | object = { indexes: 'unverified' as const }) => ({ traceId: 'tr-test', principal, sourceId: 'demo', templateId: ENTITY_LOAD_ID, params: { entityType, stableId: 'p1' }, limit: 1, ...indexes });
const statements = (parts: ReturnType<typeof rig>) => parts.executor.calls.filter((call) => call.templateId === ENTITY_LOAD_ID).map((call) => call.cypher);

const PLAIN = 'MATCH (n:`Person`) USING INDEX SEEK n:`Person`(`id`) WHERE n.`id` IN [$stableId, $stableInteger] RETURN n ORDER BY elementId(n) LIMIT $limit + 1';

describe('the entity read of a person a type is hidden from', () => {
  it('refuses the hidden labels in the statement, before the record with the stable ID is chosen', async () => {
    const parts = rig({ a: { entityTypes: ['vault'] } });
    await parts.gate.run(read('person'));
    expect(statements(parts)).toEqual([PLAIN.replace(' RETURN n', ' AND NOT n:`Vault` RETURN n')]);
  });

  it('is the statement of today for a person nothing is hidden from, and each person reads their own', async () => {
    const parts = rig({ a: { entityTypes: ['vault'] } });
    await Promise.all([parts.gate.run(read('person')), parts.gate.run(read('person', person('b')))]);
    expect(statements(parts).filter((cypher) => cypher === PLAIN)).toHaveLength(1);
    expect(statements(parts).filter((cypher) => cypher.includes('NOT n:`Vault`'))).toHaveLength(1);
    expect(entityLoadTemplate.cypher).toContain('@visible(n)');
  });

  it.each([
    ['a restricted type', 'vault', { entityTypes: ['vault'] }],
    ['a type that shares a label with a restricted one', 'person', { entityTypes: ['member'] }],
  ])('answers NOT_FOUND for %s and reads nothing', async (_name, entityType, hidden) => {
    const parts = rig({ a: hidden });
    await expect(parts.gate.run(read(entityType))).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(parts.executor.calls).toEqual([]);
  });

  it.each([
    ['in the row it answers', [{ n: node('n1', ['Person', 'Vault']) }]],
    ['in the row that only says there are more', [{ n: node('n1', ['Person']) }, { n: node('n2', ['Vault', 'Person']) }]],
    ['inside a list', [{ n: node('n1', ['Person']), more: [{ deeper: node('n2', ['Vault']) }] }]],
    ['as a relationship of a restricted type', [{ n: node('n1', ['Person']), r: { $type: 'relationship', elementId: 'r1', type: 'OPENS', startElementId: 'n1', endElementId: 'n2', properties: {} } }]],
  ])('fails the whole read, with nothing made from its rows, when a hidden record comes back %s', async (_name, returned) => {
    const parts = rig({ a: { entityTypes: ['vault'], relationshipTypes: ['OPENS'] } }, () => ({ status: 'rows', rows: returned }));
    const readLog = createReadLog();
    await expect(parts.gate.run({ ...read('person'), readLog })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
    expect(readLog.entries()).toEqual([]);
    expect(parts.logs.map((entry) => entry.message)).toContain('gate read returned a record its statement should have left out');
  });

  it.each([
    ['a hidden label', [{ n: node('n1', ['Person', 'Vault']) }]],
    ['a relationship of a hidden type', [{ n: node('n1', ['Person']), r: { $type: 'relationship', elementId: 'r1', type: 'OPENS', startElementId: 'n1', endElementId: 'n2', properties: {} } }]],
  ])('answers nothing from a row that holds %s', async (_name, returned) => {
    const parts = rig({ a: { entityTypes: ['vault'], relationshipTypes: ['OPENS'] } }, () => ({ status: 'rows', rows: returned }));
    expect(await parts.gate.run(read('person')).then(() => 'answered', () => 'refused')).toBe('refused');
  });

  it('asks the schema for the indexes of what the person may see, and apart from the listing of another restriction', async () => {
    const parts = rig({ a: { entityTypes: ['vault'] } });
    await parts.gate.run(read('person', person('a'), {})).catch(() => undefined);
    await parts.gate.run(read('person', person('b'), {})).catch(() => undefined);
    const listed = parts.executor.calls.filter((call) => call.templateId === SCHEMA_INDEXES_ID).map((call) => call.parameters['mappedLabels']);
    expect(listed).toEqual([['Item', 'Person'], ['Item', 'Person', 'Vault']]);
  });

  it('serves a listing a caller holds only to a read under the restriction it was made under', async () => {
    const parts = rig({ a: { entityTypes: ['vault'] } });
    const held = { sourceId: 'demo', entries: onlineIndexesOf(firstSource(hiddenMapping())) };
    const listings = () => parts.executor.calls.filter((call) => call.templateId === SCHEMA_INDEXES_ID).length;
    await parts.gate.run(read('person', person('b'), { indexes: held }));
    expect(listings()).toBe(0);
    await parts.gate.run(read('person', person('a'), { indexes: held })).catch(() => undefined);
    expect(listings()).toBe(1);
    await parts.gate.run(read('person', person('b'), { indexes: { ...held, view: restrictionKeyOf({ entityTypes: ['vault'], relationshipTypes: [] }) } })).catch(() => undefined);
    expect(listings()).toBe(2);
  });

  it('is not refused by a listing cut short only when the indexes of a hidden type are asked for too', async () => {
    const entries = onlineIndexesOf(firstSource(hiddenMapping()));
    const executor = new TestExecutor((call) => {
      if (call.templateId !== SCHEMA_INDEXES_ID) return Promise.resolve({ status: 'rows', rows: [{ n: node('n1', ['Person']) }] });
      const asked = call.parameters['mappedLabels'];
      return Promise.resolve({ status: 'rows', rows: [{ indexes: entries, truncated: Array.isArray(asked) && asked.includes('Vault') }] });
    });
    const parts = testSourceGate(hiddenMapping(), { seams: { ...communitySeams(), policy: restrictingPolicy({ a: { entityTypes: ['vault'] } }) }, declaredTypesOf: DECLARED, executor });
    await expect(parts.gate.run(read('person', person('a'), {}))).resolves.toMatchObject({ hasMore: false });
    await expect(parts.gate.run(read('person', person('b'), {}))).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
  });

  it('does not fail a read with the failure of a listing made under another restriction, when the decision changes in between', async () => {
    const entries = onlineIndexesOf(firstSource(hiddenMapping()));
    const executor = new TestExecutor((call) => {
      if (call.templateId !== SCHEMA_INDEXES_ID) return Promise.resolve({ status: 'rows', rows: [{ n: node('n1', ['Person']) }] });
      const asked = call.parameters['mappedLabels'];
      return Promise.resolve({ status: 'rows', rows: [{ indexes: entries, truncated: Array.isArray(asked) && asked.includes('Vault') }] });
    });
    const hidden: Record<string, Hidden> = {};
    const parts = testSourceGate(hiddenMapping(), { seams: { ...communitySeams(), policy: restrictingPolicy(hidden) }, declaredTypesOf: DECLARED, executor });
    const listing = await parts.indexes.read({ traceId: 'tr-test', principal: person('a'), sourceId: 'demo' });
    expect(listing).toMatchObject({ failure: { code: 'SOURCE_UNAVAILABLE' }, sourceId: 'demo' });
    await expect(parts.gate.run(read('person', person('a'), { indexes: listing }))).rejects.toMatchObject({ code: 'SOURCE_UNAVAILABLE' });
    hidden['a'] = { entityTypes: ['vault'] };
    await expect(parts.gate.run(read('person', person('a'), { indexes: listing }))).resolves.toMatchObject({ hasMore: false });
  });

  it('reads each source with its own view', async () => {
    const vault = { type: 'vault', label: 'Strongbox', stable_id: 'id' };
    const [first] = hiddenMapping().sources;
    const other = hiddenSource({ id: 'other', uri: 'neo4j+s://other.example.test:7687', entities: [{ type: 'person', label: 'Person', stable_id: 'id' }, { type: 'item', label: 'Item', stable_id: 'id' }, vault], derived: [], patterns: [], style_rules: [], relationships: [{ type: 'OPENS', from: 'person', to: 'vault' }] });
    const executor = new TestExecutor(() => Promise.resolve({ status: 'rows', rows: [{ n: node('n1', ['Person']) }] }));
    const parts = testSourceGate(mappingOf(hiddenSource({ id: first?.id }), other), { seams: { ...communitySeams(), policy: restrictingPolicy({ a: { entityTypes: ['vault'] } }) }, declaredTypesOf: DECLARED, executor });
    await Promise.all([parts.gate.run(read('person')), parts.gate.run({ ...read('person'), sourceId: 'other' })]);
    expect(executor.calls.map((call) => call.cypher.match(/AND NOT n:`(\w+)`/)?.[1]).sort()).toEqual(['Strongbox', 'Vault']);
  });

  it('fails a batched read whose second read returns a hidden record, with no page of the first', async () => {
    let asked = 0;
    const parts = rig({ a: { entityTypes: ['vault'] } }, () => ({ status: 'rows', rows: [{ n: node(`n${(asked += 1)}`, asked === 1 ? ['Person'] : ['Vault']) }] }));
    await expect(parts.gate.runMany([read('person'), read('person')])).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('fails a read that timed out with rows it kept, when one of them is hidden', async () => {
    const executor = new TestExecutor(() => Promise.resolve({ status: 'timeout', rows: [{ title: 'kept', n: node('n1', ['Vault']) }] }));
    const parts = testSourceGate(hiddenMapping(), { seams: { ...communitySeams(), policy: restrictingPolicy({ a: { entityTypes: ['vault'] } }) }, declaredTypesOf: DECLARED, executor, catalog: testCatalog([testTemplate({ partialOnTimeout: true })]) });
    await expect(parts.gate.run({ traceId: 'tr-test', principal: person('a'), sourceId: 'demo', templateId: 'test-read', params: { key: 'k1' }, limit: 10 })).rejects.toMatchObject({ code: 'INTERNAL_ERROR' });
  });

  it('reads the whole mapping for a source diagnostic a person runs', async () => {
    const parts = rig({ a: { entityTypes: ['vault'] } });
    await parts.gate.run({ traceId: 'tr-test', principal: person('a'), sourceId: 'demo', templateId: SCHEMA_TOKENS_ID, params: {}, limit: 1 }).catch(() => undefined);
    expect(parts.executor.calls.map((call) => call.parameters['mappedLabels'])).toEqual([['Item', 'Person', 'Vault']]);
  });

  it('refuses a restriction there are no declared types to check against, as today', async () => {
    const executor = new TestExecutor();
    const parts = testSourceGate(hiddenMapping(), { seams: { ...communitySeams(), policy: restrictingPolicy({ a: { entityTypes: ['vault'] } }) }, executor });
    await expect(parts.gate.run(read('person'))).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(executor.calls).toEqual([]);
  });
});

describe('a read made for a view the person no longer has', () => {
  const planned = { plannedFrom: {} };
  const app = () => {
    const events: AuditEvent[] = [];
    const executor = new TestExecutor(() => Promise.resolve({ status: 'rows', rows: [] }));
    const record = (event: AuditEvent) => Promise.resolve(void events.push(event));
    const parts = testSourceGate(hiddenMapping(), { seams: { ...communitySeams(), audit: { record }, readAudit: { record }, policy: restrictingPolicy({ a: { entityTypes: ['vault'] } }) }, declaredTypesOf: DECLARED, executor });
    return { ...parts, executor, events };
  };

  it.each([
    ['one read', (gate: ReturnType<typeof app>['gate']) => gate.run({ ...read('person'), ...planned })],
    ['several reads under one lease', (gate: ReturnType<typeof app>['gate']) => gate.runMany([{ ...read('person'), ...planned }])],
  ])('refuses %s as a change of access, records it and reads nothing', async (_name, run) => {
    const parts = app();
    await expect(run(parts.gate)).rejects.toMatchObject({ code: 'CONFLICT', details: { reason: 'read-access-changed' } });
    expect(parts.executor.calls).toEqual([]);
    expect(parts.events).toEqual([expect.objectContaining({ result: 'refused', sourceId: 'demo' })]);
  });

  it('answers no read made for a view the person no longer has', async () => {
    const parts = app();
    expect(await parts.gate.run({ ...read('person'), ...planned }).then(() => 'answered', () => 'refused')).toBe('refused');
    expect(parts.executor.calls).toEqual([]);
  });

  it('reads for the view it was planned from', async () => {
    const parts = app();
    await parts.gate.run({ ...read('person'), plannedFrom: { restriction: { entityTypes: ['vault'], relationshipTypes: [] } } });
    expect(parts.executor.calls).toHaveLength(1);
  });
});
