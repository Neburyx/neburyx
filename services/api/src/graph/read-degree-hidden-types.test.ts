import { edgeRefSegmentOf } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { account, device } from '../testing/derived-fixtures.js';
import { entityRows } from '../testing/entity-fixtures.js';
import { restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { linkedMappingOf, linkedRow } from '../testing/linked-entities-fixtures.js';
import { plainRelationship } from '../testing/normalize-fixtures.js';
import { makerNodes } from '../testing/paths-fixtures.js';
import { oneStepRow } from '../testing/pattern-fixtures.js';
import { startSearchApp } from '../testing/search-app.js';
import { sharedRow } from '../testing/shared-attribute-fixtures.js';

/** `owned` is a number the customer keeps of what a maker links to, hidden items included: the maker type is titled by it and filtered on it too. */
const mapping = linkedMappingOf({
  entities: [
    { type: 'maker', label: 'Maker', stable_id: 'makerId', title: '{makerId} ({owned})', search: ['makerId'], filterable: ['owned', 'ownedAt'], degree: [{ type: 'LINKS', direction: 'out', property: 'owned', observed_at: 'ownedAt' }] },
    { type: 'tool', label: 'Tool', stable_id: 'toolId' },
    { type: 'shop', label: 'Shop', stable_id: 'shopId' },
  ],
  relationships: [
    { type: 'LINKS', from: 'maker', to: 'maker', stable_id: 'linkId', observed_at: 'seenAt' },
    { type: 'USES_TOOL', from: 'maker', to: 'tool', stable_id: 'useId' },
    { type: 'STOCKED_AT', from: 'tool', to: 'shop' },
    // no stable ID, so its relationships between two ends are read as one aggregate
    { type: 'MET', from: 'maker', to: 'maker' },
  ],
  patterns: [],
});
const declaredTypesOf = () => ({ entityTypes: new Set(['maker', 'tool', 'shop']), relationshipTypes: new Set(['LINKS', 'USES_TOOL', 'STOCKED_AT', 'MET']) });

const COUNT = 4182;
const fields = z.record(z.string(), z.unknown());

/** The value as the source would hold it: every node of the answer holds the number and its date too. */
function counted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(counted);
  if (typeof value !== 'object' || value === null) return value;
  const entries = Object.fromEntries(Object.entries(value).map(([key, part]) => [key, counted(part)]));
  return entries['$type'] === 'node' ? { ...entries, properties: { ...fields.parse(entries['properties']), owned: COUNT, ownedAt: '2026-01-02' } } : entries;
}

/** A row or a node with the number and its date on every node it holds. */
const record = (value: unknown) => fields.parse(counted(value));
const withDegree = (outcome: ExecuteOutcome): ExecuteOutcome => (outcome.status === 'rows' ? { ...outcome, rows: outcome.rows.map(record) } : outcome);

const person = (stableId: string) => ({ entityType: 'maker', stableId });
const [first, second] = [account('A-1'), account('A-2')];
const link = plainRelationship('LINKS', first, second, { linkId: 'L-1' });

function rowsOf(call: ExecuteCall): readonly Record<string, unknown>[] {
  const paths = makerNodes();
  switch (call.templateId) {
    case 'expand-neighbors':
      return [{ a: first, m: second, rel: link, phase: 2, ts: null, id: 'L-1', rtype: 'LINKS', dir: 'out', ntype: null, flag: null, members: null, first: null }];
    case 'expand-count':
      return [{ total: 1 }];
    case 'shortest-paths-count':
      return [{ toFound: true, fromDegree: 0, toDegree: 0 }];
    case 'shortest-paths':
      return paths.rows('A-1', 'A-2', [['A-1', 'A-2']]);
    case 'pattern-count':
      return [{ matches: 1, bounded: false, stopListed: false, supernodes: 0 }];
    case 'pattern':
      return [oneStepRow('A-1', 'A-2')];
    case 'linked-entities-count':
      return [{ matches: 1, frontierBounded: false, supernodeSkipped: false }];
    case 'linked-entities':
      return [linkedRow({ match: 'A-2' })];
    case 'shared-attribute-count':
      return [{ matches: 1, anchorBounded: false, skipped: false }];
    case 'shared-attribute':
      return [sharedRow({ match: 'A-2' })];
    case 'edge-load-many':
      return [{ i: 0, dup: false, r: link, a: first, b: second }];
    case 'edge-load':
      return [{ r: link, a: first, b: second }];
    case 'aggregate-sample':
      return [{ a: first, b: second, sample: [{}] }];
    case 'aggregate-summary':
      return [{ members: 1, first: null, last: null }];
    default:
      return [];
  }
}

function source(call: ExecuteCall): Promise<ExecuteOutcome> {
  if (call.templateId === 'entity-load') return Promise.resolve(withDegree(entityRows(account('A-1'))));
  // the second record has no stable ID, so its hit carries no reference
  if (call.templateId === 'entity-search' || call.templateId === 'entity-search-prefix') return Promise.resolve(withDegree(entityRows(account('A-1'), { $type: 'node', elementId: 'n9', labels: ['Maker'], properties: { toolId: 'D-9' } })));
  return Promise.resolve(withDegree({ status: 'rows', rows: [...rowsOf(call)] }));
}

interface Read {
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly payload?: Record<string, unknown>;
}

const run = (url: string, params: Record<string, unknown>): Read => ({ method: 'POST', url, payload: { sourceId: 'demo', params: { ref: person('A-1'), ...params } } });
const graph = (url: string, payload: Record<string, unknown>): Read => ({ method: 'POST', url, payload: { sourceId: 'demo', ...payload } });

const stored = { sourceId: 'demo', type: 'LINKS', from: 'maker', to: 'maker', stableId: 'L-1' };
const aggregate = { sourceId: 'demo', aggregate: { type: 'MET', from: { sourceId: 'demo', ...person('A-1') }, to: { sourceId: 'demo', ...person('A-2') } } };

const READS: readonly (readonly [string, Read])[] = [
  ['a search', graph('/v1/search/entities', { text: 'A-1' })],
  ['an expansion', graph('/v1/graph/expand', { ref: person('A-1'), neighborTypes: ['maker'] })],
  ['a path search', graph('/v1/graph/paths', { from: person('A-1'), to: person('A-2'), relTypes: ['LINKS'], maxHops: 2, limit: 5 })],
  ['a pattern run', graph('/v1/patterns/run', { definition: { anchorType: 'maker', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'maker' }] }, anchor: person('A-1') })],
  ['linked entities', run('/v1/templates/linked-entities/run', { targetType: 'maker', via: ['LINKS'], direction: 'out', maxHops: 1 })],
  ['shared attributes', run('/v1/templates/shared-attribute/run', { attributeType: 'tool', via: 'USES_TOOL' })],
  ['a batched read', graph('/v1/graph/read-refs', { entities: [{ sourceId: 'demo', ...person('A-1') }], edges: [stored] })],
  ["a stored edge's details", { method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(stored))}` }],
  ["an aggregate edge's details", { method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf(aggregate))}` }],
];

const TITLES_ONLY: ReadonlySet<string> = new Set(["a stored edge's details", "an aggregate edge's details"]);

let keys = 0;

async function answerTo(hidden: Hidden, read: Read) {
  const app = await startSearchApp({ mapping, declaredTypesOf, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), respond: source, element: (_type, stableId) => record(account(stableId)) });
  const response = await app.app.inject({ ...read, headers: { accept: 'application/json', 'idempotency-key': `a-key-of-a-read-of-a-degree-${String((keys += 1))}` } });
  await app.app.close();
  expect(response.statusCode, response.body).toBe(200);
  return response.body;
}

const endSchema = z.object({ title: z.string() });
const aggregateSchema = z.object({ semantics: z.string(), from: endSchema, to: endSchema });
const foundSchema = z.object({ exact: z.array(z.unknown()), exactUnreferenced: z.array(z.unknown()) });

describe('a read by a person a type is hidden from, of records that hold a precomputed degree', () => {
  it.each(READS)('answers %s with nothing of it, where a person nothing is hidden from gets it', async (name, read) => {
    const restricted = await answerTo({ entityTypes: ['shop'] }, read);
    expect(restricted).not.toContain(String(COUNT));
    expect(restricted).not.toContain('2026-01-02');
    expect(restricted).not.toContain('owned');
    expect(restricted).toContain('A-1');
    const free = await answerTo({}, read);
    expect(free).toContain(String(COUNT));
    // an edge's details hold the titles of its ends and none of their properties
    expect(free.includes('2026-01-02')).toBe(!TITLES_ONLY.has(name));
  });

  it('titles the ends of an aggregate relationship by their stable IDs', async () => {
    const [, read] = READS.find(([name]) => name === "an aggregate edge's details") ?? ['', graph('', {})];
    const detail = aggregateSchema.parse(JSON.parse(await answerTo({ entityTypes: ['shop'] }, read)));
    expect(detail.semantics).toBe('aggregate');
    expect([detail.from.title, detail.to.title]).toEqual(['A-1', 'A-2']);
  });

  it('keeps a hit that has no reference free of it too', async () => {
    const answer = await answerTo({ entityTypes: ['shop'] }, graph('/v1/search/entities', { text: 'A-1' }));
    const found = foundSchema.parse(JSON.parse(answer));
    expect([found.exact.length, found.exactUnreferenced.length]).toEqual([1, 1]);
    expect(answer).not.toContain(String(COUNT));
  });
});
