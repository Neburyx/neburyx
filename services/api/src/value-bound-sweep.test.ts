import {
  degreePreviewSchema,
  derivedNeighborsResponseSchema,
  edgeDetailSchema,
  edgeRefSegmentOf,
  expandResponseSchema,
  nodeSchema,
  openInvestigationResponseSchema,
  pathsResponseSchema,
  patternRunResponseSchema,
  readRefsResponseSchema,
  searchResultSchema,
  templateRunResponseSchema,
} from '@neburyx/contracts';
import type { ZodType } from 'zod';
import { describe, expect, it } from 'vitest';
import { defaultCatalogTemplates } from './gate/default-catalog.js';
import type { ExecuteCall, ExecuteOutcome } from './gate/executor.js';
import { VALUE_BYTES_DEFAULT } from './mapping/budgets.js';
import { tokensOf } from './testing/fuzz-closed-set.js';
import { communitySeams } from './seams/community-seams.js';
import { FUZZ_SOURCE, respond, startFuzzRig } from './testing/fuzz-rig.js';
import { plainNode, plainRelationship } from './testing/normalize-fixtures.js';

/**
 * Every read of the data role answers no property value and no title longer than the source's `max_value_bytes`, over a source whose every mapped value that is not an identifier is longer than it. Each route
 * that reads the source is asked once the way the inspector asks it; every template of the catalog a route reads is recorded, so a template no route reads and no other case names fails the catalog test below.
 */
const BOUND = VALUE_BYTES_DEFAULT;
const LONG_TEXT = 'é'.repeat(BOUND);
const LONG_NUMBER = { $type: 'integer', value: '9'.repeat(BOUND + 1) };
const LONG_ID = `W-${'9'.repeat(BOUND)}`;
const LONG_POSITION = 'W-LONG-POSITION';
/** The values the source adds to each node and relationship it answers with, by label and by type: none of them is a stable ID, an evidence property or a time. */
const LONG_VALUES: Readonly<Record<string, Readonly<Record<string, unknown>>>> = { Widget: { nickname: LONG_TEXT, batchRef: LONG_TEXT }, Gadget: { region: LONG_TEXT, weight: LONG_NUMBER }, MADE_FROM: { grade: LONG_TEXT } };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function longValuesOf(record: Record<string, unknown>): Readonly<Record<string, unknown>> {
  if (record['$type'] === 'node' && Array.isArray(record['labels'])) return Object.assign({}, ...record['labels'].map((label: unknown) => LONG_VALUES[String(label)] ?? {})) as Record<string, unknown>;
  if (record['$type'] === 'relationship') return LONG_VALUES[String(record['type'])] ?? {};
  return {};
}

/** A row as the source answers it with every node and relationship in it carrying the long values; a widget `W-10` answers a stable ID over the bound. */
function lengthened(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(lengthened);
  if (!isRecord(value)) return value;
  const out = Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, lengthened(entry)]));
  const extra = longValuesOf(value);
  if (Object.keys(extra).length === 0 || !isRecord(out['properties'])) return out;
  const properties: Record<string, unknown> = { ...out['properties'], ...extra };
  if (properties['widgetId'] === 'W-10') properties['widgetId'] = LONG_ID;
  return { ...out, properties };
}

const storedWidget = plainNode(['Widget'], { widgetId: 'W-1' }, '4:bound:w1');
const storedGadget = plainNode(['Gadget'], { gadgetId: 'GD-1' }, '4:bound:g1');
const storedRow = { r: plainRelationship('MADE_FROM', storedWidget, storedGadget, { linkId: 'L-1', recordId: 'R-1', seenAt: { $type: 'dateTime', value: '2026-03-01T10:00:00Z' } }, '5:bound:l1'), a: storedWidget, b: storedGadget };

/** An expansion row of the anchor whose next-page position holds a sort value over the bound. */
const longPositionRow = (index: number) => {
  const gadget = plainNode(['Gadget'], { gadgetId: `GL-${index}` }, `4:bound:gl${index}`);
  return { a: storedWidget, m: gadget, rel: plainRelationship('MADE_FROM', storedWidget, gadget, { linkId: `rl${index}` }, `5:bound:rl${index}`), phase: 2, ts: LONG_TEXT, id: `rl${index}`, rtype: 'MADE_FROM', dir: 'out', ntype: null, flag: null, members: null, first: null };
};

/** A pattern row of the anchor whose match, an end of an unkeyed type, has a stable ID over the bound: the cursor would hold it. */
const longEndRow = (index: number) => {
  const end = plainNode(['Gadget'], { gadgetId: `${LONG_ID}-${index}` }, `4:bound:pe${index}`);
  const anchor = plainNode(['Widget'], { widgetId: LONG_POSITION }, '4:bound:pa');
  return { a: anchor, bounded: false, stopListed: false, heavy: [], x: end, endKey: `${LONG_ID}-${index}`, endElement: end['elementId'], endType: 'gadget', mid: [], hops: 1, r1: plainRelationship('MADE_FROM', anchor, end, { linkId: `rp${index}` }, `5:bound:rp${index}`) };
};

const called = new Set<string>();
async function answer(call: ExecuteCall): Promise<ExecuteOutcome> {
  called.add(call.templateId);
  if (call.templateId === 'expand-neighbors' && call.parameters['stableId'] === LONG_POSITION) return { status: 'rows', rows: Array.from({ length: call.rowLimit }, (_, index) => longPositionRow(index)) };
  if (call.templateId === 'pattern' && call.parameters['stableId'] === LONG_POSITION) return { status: 'rows', rows: Array.from({ length: call.rowLimit }, (_, index) => longEndRow(index)) };
  const outcome = call.templateId === 'edge-load-many' ? { status: 'rows' as const, rows: (call.parameters['refs'] as readonly unknown[]).map((_ref, i) => ({ i, dup: false, ...storedRow })) } : call.templateId === 'edge-load' ? { status: 'rows' as const, rows: [storedRow] } : await respond(call);
  return outcome.status === 'rows' ? { ...outcome, rows: outcome.rows.map((row) => lengthened(row) as Record<string, unknown>) } : outcome;
}

// a person with no sign-in, whose answers carry no access: the default rig policy is a signed-in person's
const rig = await startFuzzRig({ respond: answer, seams: { policy: communitySeams().policy } });
const entity = { sourceId: FUZZ_SOURCE, entityType: 'widget', stableId: 'W-1' };
const stored = { sourceId: FUZZ_SOURCE, type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId: 'L-1' };
const post = (url: string, payload: unknown) => rig.post(url, payload);
const handle = tokensOf(JSON.parse((await post('/v1/graph/expand', { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' }, neighborTypes: ['phone'], direction: 'out' })).body))[0];
if (handle === undefined) throw new Error('the source answered no handle');
const aggregate = { sourceId: FUZZ_SOURCE, aggregate: { type: 'USES', from: entity, to: { sourceId: FUZZ_SOURCE, ...handle } } };
const derived = { sourceId: FUZZ_SOURCE, derived: { ruleId: 'shared-gadget', from: entity, to: { ...entity, stableId: 'W-2' } } };
const TWO_HOPS = { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }, { relationshipTypes: ['MADE_FROM'], direction: 'in', arrivesAt: 'widget' }] };

interface Scenario {
  readonly name: string;
  readonly method: 'GET' | 'POST';
  readonly url: string;
  readonly payload?: unknown;
  readonly schema: ZodType;
  /** False for a read whose answer holds no mapped value that is not an identifier (an aggregate of `USES`, which maps none; a count). */
  readonly cuts: boolean;
}

const SCENARIOS: readonly Scenario[] = [
  { name: 'entity read', method: 'GET', url: `/v1/entities/${FUZZ_SOURCE}/widget/W-1`, schema: nodeSchema, cuts: true },
  { name: 'stored relationship', method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(stored)}`, schema: edgeDetailSchema, cuts: true },
  { name: 'aggregate relationship and its sample', method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(aggregate)}`, schema: edgeDetailSchema, cuts: false },
  { name: 'derived relationship', method: 'GET', url: `/v1/edges/${edgeRefSegmentOf(derived)}`, schema: edgeDetailSchema, cuts: false },
  { name: 'read by references', method: 'POST', url: '/v1/graph/read-refs', payload: { sourceId: FUZZ_SOURCE, entities: [entity], edges: [stored] }, schema: readRefsResponseSchema, cuts: true },
  { name: 'shortest paths', method: 'POST', url: '/v1/graph/paths', payload: { sourceId: FUZZ_SOURCE, from: { entityType: 'widget', stableId: 'W-1' }, to: { entityType: 'gadget', stableId: 'GD-P' }, relTypes: ['MADE_FROM'], maxHops: 2, limit: 5 }, schema: pathsResponseSchema, cuts: true },
  { name: 'derived neighbors', method: 'POST', url: '/v1/graph/derived-neighbors', payload: { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' } }, schema: derivedNeighborsResponseSchema, cuts: true },
  { name: 'shared attribute', method: 'POST', url: '/v1/templates/shared-gadgets/run', payload: { sourceId: FUZZ_SOURCE, params: { ref: { entityType: 'widget', stableId: 'W-1' } } }, schema: templateRunResponseSchema, cuts: true },
  { name: 'linked entities', method: 'POST', url: '/v1/templates/linked-widgets/run', payload: { sourceId: FUZZ_SOURCE, params: { ref: { entityType: 'widget', stableId: 'W-1' }, maxHops: 2, direction: 'both' } }, schema: templateRunResponseSchema, cuts: true },
  { name: 'degree preview', method: 'POST', url: '/v1/graph/preview-expansion', payload: { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' } }, schema: degreePreviewSchema, cuts: false },
  { name: 'expand', method: 'POST', url: '/v1/graph/expand', payload: { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' }, neighborTypes: ['gadget'], direction: 'out' }, schema: expandResponseSchema, cuts: true },
  { name: 'expand with a filter', method: 'POST', url: '/v1/graph/expand', payload: { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' }, neighborTypes: ['gadget'], direction: 'out', filters: [{ on: 'neighbor', property: 'tier', op: 'eq', value: { kind: 'text', value: 'gold' } }] }, schema: expandResponseSchema, cuts: true },
  { name: 'search', method: 'POST', url: '/v1/search/entities', payload: { sourceId: FUZZ_SOURCE, text: 'needle' }, schema: searchResultSchema, cuts: true },
  { name: 'search as you type', method: 'POST', url: '/v1/search/entities', payload: { sourceId: FUZZ_SOURCE, text: 'needle', typeahead: true }, schema: searchResultSchema, cuts: true },
  { name: 'pattern run', method: 'POST', url: '/v1/patterns/run', payload: { sourceId: FUZZ_SOURCE, definition: TWO_HOPS, anchor: { entityType: 'widget', stableId: 'W-1' } }, schema: patternRunResponseSchema, cuts: true },
  { name: 'open investigation', method: 'POST', url: '/v1/investigations', payload: { sourceId: FUZZ_SOURCE, entity }, schema: openInvestigationResponseSchema, cuts: true },
];

const send = (scenario: Scenario) => (scenario.method === 'GET' ? rig.app.inject({ url: scenario.url }) : post(scenario.url, scenario.payload));

const utf8 = (text: string): number => Buffer.byteLength(text, 'utf8');

/** Each property value and title in a response longer than the bound, with where it is: a text or a mask by its UTF-8 length, any other value by its compact JSON. */
function overTheBound(value: unknown, limit: number, path = '$'): string[] {
  if (Array.isArray(value)) return value.flatMap((entry, index) => overTheBound(entry, limit, `${path}[${index}]`));
  if (!isRecord(value)) return [];
  const found: string[] = [];
  if (typeof value['title'] === 'string' && utf8(value['title']) > limit) found.push(`${path}.title`);
  if (typeof value['key'] === 'string' && 'value' in value && 'dataClass' in value) {
    const shown = value['value'];
    const size = typeof shown === 'string' && (value['masked'] === true || value['dataClass'] === 'text') ? utf8(shown) : utf8(JSON.stringify(shown));
    if (size > limit) found.push(`${path}.value`);
  }
  for (const [key, entry] of Object.entries(value)) found.push(...overTheBound(entry, limit, `${path}.${key}`));
  return found;
}

describe('the response of every read of the data role, over a source whose values are longer than the bound', () => {
  it.each(SCENARIOS.map((scenario) => [scenario.name, scenario] as const))('%s holds no property value or title over the bound, and labels what it cut', async (_name, scenario) => {
    const response = await send(scenario);
    expect(response.statusCode, response.body.slice(0, 300)).toBeLessThan(scenario.name === 'degree preview' ? 500 : 400);
    if (response.statusCode < 400) expect(scenario.schema.safeParse(response.json()).success, 'the answer is as its strict contract').toBe(true);
    expect(overTheBound(response.json(), BOUND)).toEqual([]);
    expect(response.body).not.toContain(LONG_TEXT);
    if (scenario.cuts) expect(response.body).toContain(`"truncated":{"limit":${BOUND}}`);
  });

  it('lists a found record whose stable ID is over the identifier cap as unreferenced, with its own reason, and counts nothing for it as cut', async () => {
    const response = await post('/v1/search/entities', { sourceId: FUZZ_SOURCE, text: 'needle' });
    const answer = searchResultSchema.parse(response.json());
    expect(answer.exactUnreferenced?.map((hit) => hit.reason)).toContain('stable-id-over-bound');
    expect(answer.dropped['stable-id-over-bound']).toBeGreaterThanOrEqual(1);
    expect(answer.warnings.join(' ')).toContain('longer than the product limit');
    expect(response.body).not.toContain(LONG_ID);
  });

  it('withholds the cursor of a ranked expansion whose sort value is over the bound: more is said, no INTERNAL_ERROR, the count is not drawn from the page', async () => {
    const response = await post('/v1/graph/expand', { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: LONG_POSITION }, neighborTypes: ['gadget'], direction: 'out' });
    expect(response.statusCode, response.body.slice(0, 300)).toBe(200);
    const answer = expandResponseSchema.parse(response.json());
    expect(answer.pages).toEqual([expect.objectContaining({ neighborType: 'gadget', hasMore: true, nextPageWithheld: true, matchingTotal: { quality: 'unknown', scope: expect.any(String) } })]);
    expect(answer.pages[0]).not.toHaveProperty('nextCursor');
    expect(response.body).not.toContain(LONG_TEXT);
    const control = expandResponseSchema.parse((await post('/v1/graph/expand', { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: 'W-1' }, neighborTypes: ['gadget'], direction: 'out' })).json());
    expect(control.pages[0]?.nextCursor, 'the same read with a short position has its cursor').toBeDefined();
    expect(control.pages[0]).not.toHaveProperty('nextPageWithheld');
  });

  it('withholds the cursor of a pattern run whose next position is a stable ID over the identifier cap, and says the read was bounded', async () => {
    const response = await post('/v1/patterns/run', { sourceId: FUZZ_SOURCE, definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] }, anchor: { entityType: 'widget', stableId: LONG_POSITION }, limit: 1 });
    expect(response.statusCode, response.body.slice(0, 300)).toBe(200);
    const answer = patternRunResponseSchema.parse(response.json());
    expect(answer).not.toHaveProperty('nextCursor');
    expect(JSON.stringify(answer)).toContain('"readBounded"');
    expect(response.body).not.toContain(LONG_ID);
    const control = patternRunResponseSchema.parse((await post('/v1/patterns/run', { sourceId: FUZZ_SOURCE, definition: { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] }, anchor: { entityType: 'widget', stableId: 'W-1' }, limit: 1 })).json());
    expect(control, 'the same run with a short position has its cursor').toHaveProperty('nextCursor');
    expect(JSON.stringify(control)).not.toContain('"readBounded"');
  });

  it('keeps the search cursor as it was: it holds no value of the source, so it is signed whatever the values', async () => {
    const answer = searchResultSchema.parse((await post('/v1/search/entities', { sourceId: FUZZ_SOURCE, text: 'needle' })).json());
    expect(answer.exactNextCursor).toMatch(/^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  });
});

describe('a stored answer replayed for a repeated request', () => {
  it('is not read again and keeps the bound it was read under, cut and labelled as it was', async () => {
    const ask = () => rig.app.inject({ method: 'POST', url: '/v1/patterns/run', payload: JSON.stringify({ sourceId: FUZZ_SOURCE, definition: TWO_HOPS, anchor: { entityType: 'widget', stableId: 'W-1' } }), headers: { 'content-type': 'application/json', 'idempotency-key': 'bound-replay-key-of-sixteen' } });
    const first = await ask();
    expect(first.statusCode).toBe(200);
    expect(first.body).toContain(`"truncated":{"limit":${BOUND}}`);
    const reads = rig.executor.calls.length;
    const again = await ask();
    expect(again.statusCode).toBe(200);
    expect(rig.executor.calls.length, 'the replay made no read').toBe(reads);
    expect(again.body).toBe(first.body);
  });
});

/** The templates of the catalog that no route above reads, each with where its case over a value longer than the bound is. */
const CASES_ELSEWHERE: Readonly<Record<string, string>> = {
  'file-query': 'read through the runner of Ask, unit and mounted, in ask/file-query-bound.test.ts',
  'degree-preview-cheap': 'the degree preview a source whose probe found the count cheap reads, by the normalizer of the bounded preview read above; it answers counts, never a value',
  'aggregate-presence': 'asked by the check of stored items only; it answers whether a member is there, never a value (gate/aggregate-evidence.test.ts)',
  'entity-related-context': 'answers the places of a hit and an exact match and a relationship type name, never a value; its normalizer refuses any other column (gate/related-context.test.ts)',
};

/** The templates of a catalog with no case: not read by a route of this file, not a system template (exempt, see the system catalog test of the gate) and not named above. */
const withoutCase = (templates: readonly { readonly id: string; readonly scope: string }[], read: ReadonlySet<string>): string[] =>
  templates.filter((template) => template.scope !== 'system' && !read.has(template.id) && !(template.id in CASES_ELSEWHERE)).map((template) => template.id);

describe('every template of the catalog has a case with a value over the bound', () => {
  it('is read by a route of this file or named with its case, so a template added later without one fails here', () => {
    const templates = defaultCatalogTemplates();
    expect(templates.length).toBeGreaterThan(30);
    expect(withoutCase(templates, called)).toEqual([]);
    expect(withoutCase([...templates, { id: 'new-read', scope: 'user' }], called)).toEqual(['new-read']);
    for (const id of Object.keys(CASES_ELSEWHERE)) expect(templates.map((template) => template.id)).toContain(id);
  });
});

describe('the scan fails for what it is for', () => {
  it('finds a value and a title over the bound, at any depth, and passes one at the bound', () => {
    const at = 'a'.repeat(8);
    expect(overTheBound({ nodes: [{ display: { title: `${at}b` }, properties: [{ key: 'k', value: at, dataClass: 'text', masked: false }] }] }, 8)).toEqual(['$.nodes[0].display.title']);
    expect(overTheBound({ a: [{ b: { key: 'k', value: [at], dataClass: 'list', masked: false } }] }, 8)).toEqual(['$.a[0].b.value']);
    expect(overTheBound({ key: 'k', value: 'é'.repeat(5), dataClass: 'text', masked: false }, 8)).toEqual(['$.value']);
    expect(overTheBound({ key: 'k', value: at, dataClass: 'text', masked: false, title: at }, 8)).toEqual([]);
  });
});
