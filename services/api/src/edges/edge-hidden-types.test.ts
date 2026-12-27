import { edgeRefSegmentOf, sourceLinkSegmentOf, type AggregateEdgeRef, type StoredEdgeRef } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';

const mapping = hiddenMapping({
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id' },
    { type: 'member', label: 'Person', stable_id: 'memberId' },
    { type: 'item', label: 'Item', stable_id: 'id', link: 'https://records.invalid/item/{id}' },
    { type: 'vault', label: 'Vault', stable_id: 'id' },
  ],
  relationships: [
    { type: 'KNOWS', from: 'person', to: 'person' },
    { type: 'OWNS', from: 'person', to: 'item', stable_id: 'ownId', evidence: ['recordId'], evidence_link: 'https://records.invalid/own/{recordId}' },
    { type: 'OWNS', from: 'person', to: 'vault' },
    { type: 'KEPT_IN', from: 'item', to: 'vault' },
    { type: 'OPENS', from: 'person', to: 'vault' },
  ],
  demo_case: undefined,
});

/** Nothing is found: a statement that refuses a label carried by the record finds as little as one whose record is not there. */
const nothing = (_call: ExecuteCall): Promise<ExecuteOutcome> => Promise.resolve({ status: 'rows', rows: [] });

const item = (labels: readonly string[]) => (call: ExecuteCall): Promise<ExecuteOutcome> => {
  if (labels.some((label) => call.cypher.includes(`NOT n:\`${label}\``))) return nothing(call);
  return Promise.resolve({ status: 'rows', rows: [{ n: { $type: 'node', elementId: 'n1', labels, properties: { id: 'i1' } } }] });
};

async function rig(hidden: Hidden, respond: (call: ExecuteCall) => Promise<ExecuteOutcome> = nothing) {
  const app = await startSearchApp({ mapping, declaredTypesOf: DECLARED, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond });
  const get = (url: string) => app.app.inject({ method: 'GET', url, headers: { accept: 'application/json' } });
  const edge = (ref: StoredEdgeRef | AggregateEdgeRef) => get(`/v1/edges/${encodeURIComponent(edgeRefSegmentOf(ref))}`);
  const statements = (prefix: string) => app.executor.calls.filter((call) => call.templateId.startsWith(prefix)).map((call) => call.cypher);
  return { ...app, get, edge, statements };
}

const answerOf = (response: { statusCode: number; json: () => { error?: { code: string } } }): unknown => [response.statusCode, response.json().error?.code];
const count = (cypher: string, pattern: RegExp): number => cypher.match(pattern)?.length ?? 0;

const owned: StoredEdgeRef = { sourceId: 'demo', type: 'OWNS', from: 'person', to: 'item', stableId: 'o1' };
const person = { sourceId: 'demo', entityType: 'person', stableId: 'p1' };
const known: AggregateEdgeRef = { sourceId: 'demo', aggregate: { type: 'KNOWS', from: person, to: { ...person, stableId: 'p2' } } };
const opened: AggregateEdgeRef = { sourceId: 'demo', aggregate: { type: 'OPENS', from: person, to: { sourceId: 'demo', entityType: 'vault', stableId: 'v1' } } };

describe('edges, evidence and source links for a person a type is hidden from', () => {
  it.each([
    ['an end of a hidden type', { entityTypes: ['item'] }, owned],
    ['a hidden relationship type', { relationshipTypes: ['OWNS'] }, owned],
    ['an aggregate to a hidden type', { entityTypes: ['vault'] }, opened],
    ['an aggregate of a hidden relationship type', { relationshipTypes: ['KNOWS'] }, known],
  ])('answers %s with NOT_FOUND, records the refusal and reads nothing', async (_name, hidden, ref) => {
    const restricted = await rig(hidden);
    expect(answerOf(await restricted.edge(ref))).toEqual([404, 'NOT_FOUND']);
    expect(restricted.statements('')).toEqual([]);
    expect(restricted.events.map((event) => event.result)).toContain('denied');
    await restricted.app.close();
  });

  it('refuses a hidden label on both ends of a stored edge before the choice among edges of one ID', async () => {
    const restricted = await rig({ entityTypes: ['vault'] });
    expect(answerOf(await restricted.edge(owned))).toEqual([404, 'NOT_FOUND']);
    expect(restricted.statements('edge-load')).toEqual([expect.stringContaining('AND NOT a:`Vault` AND NOT b:`Vault` RETURN r, a, b ORDER BY elementId(r)')]);
    await restricted.app.close();
  });

  it('refuses a hidden label on both ends of an aggregate before its sample and its count', async () => {
    const restricted = await rig({ entityTypes: ['vault'] });
    expect(answerOf(await restricted.edge(known))).toEqual([404, 'NOT_FOUND']);
    const [sample] = restricted.statements('aggregate-');
    expect(count(String(sample), /AND NOT a:`Vault` WITH a ORDER BY/g), 'the condition on the first end').toBe(1);
    expect(count(String(sample), /AND NOT b:`Vault` WITH a, b ORDER BY/g), 'the condition on the other end').toBe(1);
    expect(String(sample).indexOf('NOT b:`Vault`')).toBeLessThan(String(sample).indexOf('CALL {'));
    await restricted.app.close();
  });

  it('writes no condition for a person nothing is hidden from', async () => {
    const free = await rig({});
    await free.edge(owned);
    await free.edge(known);
    expect(free.statements('').length).toBeGreaterThan(1);
    expect(free.statements('').join('\n')).not.toMatch(/NOT [ab]:`/);
    await free.app.close();
  });

  it.each([
    ['of a hidden type', { entityTypes: ['item'] }, ['Item']],
    ['whose node has a hidden label', { entityTypes: ['vault'] }, ['Item', 'Vault']],
  ])('redirects nowhere for the source link of an entity %s', async (_name, hidden, labels) => {
    const restricted = await rig(hidden, item(labels));
    const response = await restricted.get(`/v1/source-links/${encodeURIComponent(sourceLinkSegmentOf({ form: 'entity', ref: { sourceId: 'demo', entityType: 'item', stableId: 'i1' } }))}`);
    expect(answerOf(response)).toEqual([404, 'NOT_FOUND']);
    expect(response.headers['location']).toBeUndefined();
    await restricted.app.close();
  });

  it('redirects for the same entity when nothing of it is hidden', async () => {
    const restricted = await rig({ entityTypes: ['vault'] }, item(['Item']));
    const response = await restricted.get(`/v1/source-links/${encodeURIComponent(sourceLinkSegmentOf({ form: 'entity', ref: { sourceId: 'demo', entityType: 'item', stableId: 'i1' } }))}`);
    expect([response.statusCode, response.headers['location']]).toEqual([302, 'https://records.invalid/item/i1']);
    await restricted.app.close();
  });

  it('redirects nowhere for the record of an edge to a hidden type', async () => {
    const restricted = await rig({ entityTypes: ['item'] });
    const response = await restricted.get(`/v1/source-links/${encodeURIComponent(edgeRefSegmentOf(owned))}?record=R-1`);
    expect(answerOf(response)).toEqual([404, 'NOT_FOUND']);
    expect(restricted.statements('')).toEqual([]);
    await restricted.app.close();
  });
});
