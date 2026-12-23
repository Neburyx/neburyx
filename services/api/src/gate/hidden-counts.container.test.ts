import { rmSync } from 'node:fs';
import {
  aggregateEdgeDetailSchema,
  degreePreviewSchema,
  errorResponseSchema,
  expandResponseSchema,
  pathsResponseSchema,
  patternRunResponseSchema,
  readRefsResponseSchema,
  searchMoreResultSchema,
  searchResultSchema,
  templateRunResponseSchema,
} from '@neburyx/contracts';
import type { FastifyReply } from 'fastify';
import neo4j, { type Session } from 'neo4j-driver';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import type { AuditEvent, Seams } from '../seams/seams.js';
import { createNeo4jExecutor } from '../sources/executor.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { startNeo4jContainer, type Neo4jContainer } from '../testing/neo4j-container.js';
import { makeWebRoot } from '../testing/web-root.js';
import { assembleGate } from './assemble.js';
import type { ExecuteCall, ExecuteOutcome, ReadExecutor } from './executor.js';

// The counts the application answers over two graphs that differ only in records a restriction hides: for the restricted person every number is the same, and for a person nothing is hidden
// from it is not. It starts one Community container from a local image, as `hidden-types.container.test.ts` does, and is skipped unless NBX_PLAN_IMAGE names one.
const IMAGE = process.env['NBX_PLAN_IMAGE'];
const START_LIMIT_MS = 240_000;
const LOGIN = { user: 'HIDDEN_USER', password: 'HIDDEN_PASSWORD' };
/** The threshold, and so the cap of every count: small, so that a few records are capped ones. */
const CAP = 6;
/** The most hits or relationships of a page, so that every paged read has a second page. */
const PAGE = 2;

const BY_ENTITY_TYPE: Hidden = { entityTypes: ['vault'] };
const BY_RELATIONSHIP_TYPE: Hidden = { relationshipTypes: ['NOTES'] };
const declaredTypesOf = () => ({ entityTypes: new Set(['person', 'item', 'vault']), relationshipTypes: new Set(['KNOWS', 'OWNS', 'OPENS', 'NOTES']) });

const overrides = {
  database: 'neo4j',
  auth: { kind: 'basic', username_env: LOGIN.user, password_env: LOGIN.password },
  entities: ['person', 'item', 'vault'].map((type) => ({ type, label: `${type[0]?.toUpperCase()}${type.slice(1)}`, stable_id: 'id', search: ['id', 'code'], reference: ['batchRef'] })),
  relationships: [
    { type: 'KNOWS', from: 'person', to: 'person', observed_at: 'seenAt', evidence: ['caseRef'], filterable: ['weight'] },
    { type: 'OWNS', from: 'person', to: 'item', stable_id: 'ownId', observed_at: 'seenAt', evidence: ['caseRef'], filterable: ['weight'] },
    { type: 'OPENS', from: 'person', to: 'vault', evidence: ['caseRef'] },
    { type: 'NOTES', from: 'person', to: 'item', stable_id: 'noteId', observed_at: 'seenAt', evidence: ['caseRef'], filterable: ['weight'] },
  ],
  derived: [],
  patterns: [],
  style_rules: [],
  demo_case: undefined,
  budgets: { heavy_op_threshold: CAP, max_page: PAGE },
};

const INDEXES = [
  ...['Person', 'Item', 'Vault'].flatMap((label) => ['id', 'code', 'batchRef'].flatMap((property) => [`CREATE RANGE INDEX FOR (n:\`${label}\`) ON (n.\`${property}\`)`, `CREATE TEXT INDEX FOR (n:\`${label}\`) ON (n.\`${property}\`)`])),
  ...['KNOWS', 'OWNS', 'OPENS', 'NOTES'].flatMap((type) => [`CREATE RANGE INDEX FOR ()-[r:\`${type}\`]-() ON (r.caseRef)`, `CREATE TEXT INDEX FOR ()-[r:\`${type}\`]-() ON (r.caseRef)`]),
  ...['OWNS', 'NOTES'].map((type) => `CREATE RANGE INDEX FOR ()-[r:\`${type}\`]-() ON (r.${type === 'OWNS' ? 'ownId' : 'noteId'})`),
];

/** `key` names the node here; `id` is its stable ID, which a hidden shadow may share. */
type Made = readonly [key: string, labels: string, id: string, properties?: Readonly<Record<string, string>>];
type Edge = readonly [from: string, type: string, to: string, minute: number, extra?: Readonly<Record<string, string>>];

const NODES: readonly Made[] = [
  ['p1', 'Person', 'p1', { code: 'needle' }],
  ['p2', 'Person', 'p2', { batchRef: 'needle' }],
  ['p3', 'Person', 'p3', { code: 'needle3', batchRef: 'needle' }],
  ['needle', 'Person', 'needle'],
  ['needle1', 'Person', 'needle1', { code: 'needle' }],
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((index): Made => [`i${index}`, 'Item', `i${index}`, index === 3 ? { batchRef: 'needle' } : {}]),
];

const EDGES: readonly Edge[] = [
  ['p1', 'KNOWS', 'p2', 0, { caseRef: 'needle' }],
  ['p1', 'KNOWS', 'p2', 10],
  ['p1', 'KNOWS', 'p2', 11],
  ['p1', 'KNOWS', 'p3', 20],
  ['p1', 'KNOWS', 'needle1', 30],
  ['p2', 'KNOWS', 'p3', 40, { caseRef: 'needle' }],
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((index): Edge => ['p1', 'OWNS', `i${index}`, 50 + index, { ownId: `o${index}`, ...(index === 1 ? { caseRef: 'needle' } : {}) }]),
  ['p2', 'OWNS', 'i1', 70, { ownId: 'o21' }],
  ['p2', 'OWNS', 'i2', 71, { ownId: 'o22' }],
  ['p3', 'OWNS', 'i1', 72, { ownId: 'o31' }],
];

/** Records of a type a restriction on entity types hides: shadows that carry that label too, some with the stable ID of a visible node, and relationships to, from and among them. */
const HIDDEN_NODES: readonly Made[] = [
  ['h1', 'Person:Vault', 'p1', { code: 'needle' }],
  ['h2', 'Person:Vault', 'p2', { batchRef: 'needle' }],
  ['h9', 'Person:Vault', 'needle9', { code: 'needle' }],
  ['hi', 'Item:Vault', 'hidden-item', { batchRef: 'needle' }],
  ['v1', 'Vault', 'v1', { code: 'needle' }],
];

const HIDDEN_EDGES: readonly Edge[] = [
  ['h1', 'KNOWS', 'h2', 5, { caseRef: 'needle' }],
  ['h1', 'OWNS', 'hi', 6, { ownId: 'ho1', caseRef: 'needle' }],
  ['h2', 'OWNS', 'hi', 7, { ownId: 'ho2' }],
  ['p1', 'KNOWS', 'h9', 15, { caseRef: 'needle' }],
  ['h9', 'KNOWS', 'needle1', 16],
  ['p2', 'KNOWS', 'h9', 17],
  ['p1', 'OWNS', 'hi', 55, { ownId: 'ho3', caseRef: 'needle' }],
  ['p2', 'OWNS', 'hi', 56, { ownId: 'ho4' }],
  ['p1', 'OPENS', 'v1', 8, { caseRef: 'needle' }],
  // more hidden neighbours than the cap, so that a visible node is a very connected one only for a read that counts them
  ...Array.from({ length: CAP + 2 }, (_, index): Edge => ['p3', 'KNOWS', 'h9', 100 + index]),
];

/** Records of a type a restriction on relationship types hides, between visible nodes. */
const HIDDEN_LINKS: readonly Edge[] = [
  ...[1, 2, 3, 4, 5, 6, 7, 8].map((index): Edge => ['p1', 'NOTES', `i${index}`, 50 + index, { noteId: `n${index}`, caseRef: 'needle' }]),
  ['p2', 'NOTES', 'i1', 69, { noteId: 'n21', caseRef: 'needle' }],
  ['p2', 'NOTES', 'i3', 73, { noteId: 'n23' }],
];

type Restriction = 'entity' | 'relationship';

/** The permitted records and those one restriction hides. The hidden ones are made first, so that they are chosen first wherever the order of the server or of a tie decides. */
async function seed(session: Session, restriction: Restriction): Promise<void> {
  await session.run('MATCH (n) DETACH DELETE n');
  const create = async ([key, labels, id, properties]: Made): Promise<void> => {
    await session.run(`CREATE (n:${labels}) SET n = $properties, n.id = $id, n.madeAs = $key`, { key, id, properties: properties ?? {} });
  };
  const connect = async ([from, type, to, minute, extra]: Edge): Promise<void> => {
    const properties = { from, to, extra: extra ?? {}, weight: neo4j.int(1), seenAt: new Date(Date.UTC(2026, 0, 10, 0, minute)).toISOString() };
    await session.run(`MATCH (a {madeAs: $from}), (b {madeAs: $to}) CREATE (a)-[r:${type}]->(b) SET r = $extra, r.weight = $weight, r.seenAt = datetime($seenAt)`, properties);
  };
  for (const made of [...(restriction === 'entity' ? HIDDEN_NODES : []), ...NODES]) await create(made);
  for (const edge of [...(restriction === 'entity' ? HIDDEN_EDGES : HIDDEN_LINKS), ...EDGES]) await connect(edge);
}

/** Takes the hidden records out and leaves every permitted one as it was made. */
async function withdraw(session: Session, restriction: Restriction): Promise<void> {
  await session.run(restriction === 'entity' ? 'MATCH (n:Vault) DETACH DELETE n' : 'MATCH ()-[r:NOTES]->() DELETE r');
}

interface Faults {
  /** What the server answers instead of a read of the template, when it answers anything. */
  readonly outcome?: (call: ExecuteCall) => ExecuteOutcome | undefined;
  /** True once an audit event is not to be stored. */
  readonly unstored?: () => boolean;
}

interface Answer {
  readonly status: number;
  readonly body: unknown;
}

/** An answer without what differs between any two requests: cursor text and times taken. */
function steady(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(steady);
  if (typeof value !== 'object' || value === null) return value;
  const opaque = /cursor|cursors|traceId|elapsedMs|runId/i;
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, opaque.test(key) ? '<opaque>' : steady(entry)]));
}

const DEMO = 'demo';
const person = (stableId: string) => ({ entityType: 'person', stableId });
const entityRef = (stableId: string) => ({ sourceId: DEMO, ...person(stableId) });
const AGGREGATE = { sourceId: DEMO, aggregate: { type: 'KNOWS', from: entityRef('p1'), to: entityRef('p2') } };

interface Client {
  get(url: string): Promise<Answer>;
  post(url: string, payload: object): Promise<Answer>;
  /** A request whose read is cancelled: nobody is left to answer, so it holds only whether anything was written. */
  cancelled(url: string, payload: object): Promise<Answer>;
}

type Answers = Readonly<Record<string, Answer>>;

/** The most pages a chain of the fixture can have: a chain that goes on past them does not end. */
const PAGES_AT_MOST = 8;

/** Every page of an expansion, two relationships at a time, each next request asking only for the neighbor types that have more. */
async function expansion(client: Client, name: string, payload: Readonly<Record<string, unknown>>): Promise<Answers> {
  const answers: Record<string, Answer> = {};
  let request: Readonly<Record<string, unknown>> = { sourceId: DEMO, limit: PAGE, ...payload };
  for (let page = 1; page <= PAGES_AT_MOST; page += 1) {
    const answer = await client.post('/v1/graph/expand', request);
    answers[`${name}, page ${page}`] = answer;
    const open = expandResponseSchema.parse(answer.body).pages.flatMap(({ neighborType, nextCursor }) => (nextCursor === undefined ? [] : [[neighborType, nextCursor] as const]));
    if (open.length === 0) return answers;
    request = { ...request, neighborTypes: open.map(([neighborType]) => neighborType), cursors: Object.fromEntries(open) };
  }
  throw new Error(`${name} does not end`);
}

/** A search whose totals stay under the count cap with the hidden records, so that the facet total of a person nothing is hidden from moves as a number: `p2` is the stable ID of a visible node and of a hidden one. */
const NARROW = { sourceId: DEMO, text: 'p2' };

/** The first page of a search and every next page of each of its groups, and the first page of the narrow one. */
async function search(client: Client): Promise<Answers> {
  const request = { sourceId: DEMO, text: 'needle' };
  const first = await client.post('/v1/search/entities', request);
  const answers: Record<string, Answer> = { search: first, 'narrow search': await client.post('/v1/search/entities', NARROW) };
  const result = searchResultSchema.parse(first.body);
  for (const [group, from] of [['exact', result.exactNextCursor], ['related', result.related.nextCursor], ['evidence', result.evidence.nextCursor]] as const) {
    let cursor = from;
    for (let page = 2; cursor !== undefined && page <= PAGES_AT_MOST; page += 1) {
      const answer = await client.post('/v1/search/entities/more', { ...request, group, cursor });
      answers[`search, ${group}, page ${page}`] = answer;
      cursor = searchMoreResultSchema.parse(answer.body).nextCursor;
    }
  }
  return answers;
}

const WEIGHED = [{ on: 'relationship', property: 'weight', op: 'eq', value: { kind: 'number', value: 1 } }];

/** The degree preview, the search and the expansion. */
async function searchAndExpansion(client: Client): Promise<Answers> {
  return {
    'degree of a person': await client.post('/v1/graph/preview-expansion', { sourceId: DEMO, ref: person('p1') }),
    'degree of an item': await client.post('/v1/graph/preview-expansion', { sourceId: DEMO, ref: { entityType: 'item', stableId: 'i1' } }),
    ...(await search(client)),
    ...(await expansion(client, 'expansion', { ref: person('p1'), neighborTypes: ['item', 'person'] })),
    ...(await expansion(client, 'filtered expansion', { ref: person('p1'), neighborTypes: ['item'], filters: WEIGHED })),
  };
}

const AGGREGATE_URL = `/v1/edges/${Buffer.from(JSON.stringify(AGGREGATE)).toString('base64url')}`;
const template = (id: string) => `/v1/templates/${id}/run`;

/** The aggregate, pattern, linked, shared and path reads. */
async function memberAndMatchReads(client: Client): Promise<Answers> {
  const pattern = { sourceId: DEMO, definition: { anchorType: 'person', steps: [{ relationshipTypes: ['KNOWS'], direction: 'out', arrivesAt: 'person' }] }, anchor: person('p1'), limit: 1 };
  const first = await client.post('/v1/patterns/run', pattern);
  const page = patternRunResponseSchema.parse(first.body);
  const next: Record<string, Answer> = {};
  if (page.status === 'ok' && page.nextCursor !== undefined) next['pattern, page 2'] = await client.post('/v1/patterns/run', { ...pattern, cursor: page.nextCursor });
  const pathFrom = (from: string) => client.post('/v1/graph/paths', { sourceId: DEMO, from: person(from), to: person('needle1'), relTypes: ['KNOWS', 'OWNS'], maxHops: 3, limit: PAGE, direction: 'both' });
  return {
    'aggregate edge': await client.get(AGGREGATE_URL),
    'batched aggregate': await client.post('/v1/graph/read-refs', { sourceId: DEMO, entities: [entityRef('p1'), entityRef('p2')], edges: [], aggregates: [AGGREGATE], derived: [] }),
    'pattern, page 1': first,
    ...next,
    linked: await client.post(template('linked-entities'), { sourceId: DEMO, params: { ref: person('p2'), targetType: 'item', via: ['KNOWS', 'OWNS'], direction: 'out', maxHops: 2 } }),
    shared: await client.post(template('shared-attribute'), { sourceId: DEMO, params: { ref: person('p2'), attributeType: 'item', via: 'OWNS' } }),
    // p3 has more hidden neighbours than the cap; p2 and the other end together have more relationships than it whatever is hidden
    path: await pathFrom('p3'),
    'path, ends with many relationships': await pathFrom('p2'),
  };
}

/** What the server answers in place of a read of one of the templates. */
const answeredAs =
  (outcome: ExecuteOutcome, ...templates: readonly string[]) =>
  (call: ExecuteCall): ExecuteOutcome | undefined =>
    templates.includes(call.templateId) ? outcome : undefined;

const TIMEOUT: ExecuteOutcome = { status: 'timeout' };

/** A first page that holds every relationship, then one that does not. */
const FILTERED_ALL = { sourceId: DEMO, ref: person('p2'), neighborTypes: ['item'], filters: WEIGHED };
const FILTERED_CUT = { sourceId: DEMO, ref: person('p1'), neighborTypes: ['item'], filters: WEIGHED };
const SEARCH = { sourceId: DEMO, text: 'needle' };

interface Failure {
  readonly url: string;
  readonly payload?: object;
  /** The fault, and how many times a read met it. */
  readonly fault: () => { readonly faults: Faults; readonly met: () => number };
  readonly cancels?: true;
}

/** A fault that answers reads of the templates, and counts them. */
const faking = (outcome: ExecuteOutcome, ...templates: readonly string[]) => () => {
  let met = 0;
  const answer = answeredAs(outcome, ...templates);
  return { faults: { outcome: (call: ExecuteCall) => answer(call) === undefined ? undefined : ((met += 1), outcome) }, met: () => met };
};

/** Each family with a count read that fails. */
const FAILURES: Readonly<Record<string, Failure>> = {
  'a count of an expansion that times out, the first page whole': { fault: faking(TIMEOUT, 'expand-count'), url: '/v1/graph/expand', payload: FILTERED_ALL },
  'a count of an expansion that times out, the first page cut': { fault: faking(TIMEOUT, 'expand-count'), url: '/v1/graph/expand', payload: FILTERED_CUT },
  'a count of an expansion whose event cannot be stored': {
    fault: () => {
      let counted = 0;
      return { faults: { outcome: (call) => void (call.templateId === 'expand-count' && (counted += 1)), unstored: () => counted > 0 }, met: () => counted };
    },
    url: '/v1/graph/expand',
    payload: FILTERED_ALL,
  },
  'a count of an expansion that is cancelled': { fault: faking({ status: 'cancelled' }, 'expand-count'), url: '/v1/graph/expand', payload: FILTERED_ALL, cancels: true },
  'an exact group that times out': { fault: faking(TIMEOUT, 'entity-search'), url: '/v1/search/entities', payload: SEARCH },
  'a facet read that times out': { fault: faking(TIMEOUT, 'search-facets'), url: '/v1/search/entities', payload: SEARCH },
  'a source that cannot be reached': { fault: faking({ status: 'unavailable', reason: 'unreachable' }, 'entity-search'), url: '/v1/search/entities', payload: SEARCH },
  'every group that times out': { fault: faking(TIMEOUT, 'entity-search', 'entity-related', 'relationship-evidence'), url: '/v1/search/entities', payload: SEARCH },
  'a search that is cancelled': { fault: faking({ status: 'cancelled' }, 'entity-search'), url: '/v1/search/entities', payload: SEARCH, cancels: true },
  'a degree preview that times out': { fault: faking(TIMEOUT, 'degree-preview-bounded'), url: '/v1/graph/preview-expansion', payload: { sourceId: DEMO, ref: person('p1') } },
  'a member count of an aggregate that times out': { fault: faking(TIMEOUT, 'aggregate-summary'), url: AGGREGATE_URL },
};

interface Measured {
  readonly restricted: Answers;
  readonly free: Answers;
  readonly failed: Answers;
}

/** A count as it is stated: its number, when it has one, and its quality. */
const said = ({ value, quality }: { readonly value?: number | undefined; readonly quality: string }): string => (value === undefined ? quality : `${String(value)} ${quality}`);

function degreeFigures({ body }: Answer): readonly string[] {
  const { total, byType } = degreePreviewSchema.parse(body);
  return [said(total), ...byType.map((each) => `${each.relationshipType} ${each.direction} ${said(each.count)}`)];
}

function searchFigures({ body }: Answer) {
  const { counts, related, evidence, facets, failures } = searchResultSchema.parse(body);
  return {
    exact: said(counts.exact),
    related: related.count === undefined ? undefined : said(related.count),
    evidence: evidence.count === undefined ? undefined : said(evidence.count),
    facets:
      facets?.searchable !== true
        ? undefined
        : [said(facets.total), ...facets.entityType.map((each) => `${each.entityType} ${said(each.count)}`), ...facets.matchMode.map((each) => `${each.mode} ${said(each.count)}`)],
    failed: failures?.map(({ group, code }) => `${group} ${code}`),
  };
}

function nextPageFigures({ body }: Answer) {
  const { count, nextCursor } = searchMoreResultSchema.parse(body);
  return [count === undefined ? undefined : said(count), nextCursor === undefined ? 'end' : 'more'];
}

function expansionFigures({ body }: Answer) {
  const { pages, edges, warnings } = expandResponseSchema.parse(body);
  return {
    pages: pages.map((page) => `${page.neighborType}: ${String(page.returned)}, ${page.hasMore ? 'more' : 'end'}, matching ${said(page.matchingTotal)}`),
    edges: edges.length,
    warnings: warnings?.length ?? 0,
  };
}

function aggregateFigures({ body }: Answer) {
  const { members, sample } = aggregateEdgeDetailSchema.parse(body);
  return { members: said(members), sampled: sample.rows.length, more: sample.more };
}

function batchedFigures({ body }: Answer) {
  return readRefsResponseSchema.parse(body).edges.map((edge) => (edge.memberCount === undefined ? undefined : said(edge.memberCount)));
}

function patternFigures({ body }: Answer) {
  const page = patternRunResponseSchema.parse(body);
  return page.status === 'ok' ? [said(page.count), ...page.matches.map(({ match }) => match.stableId), page.nextCursor === undefined ? 'end' : 'more'] : [page.status];
}

function templateFigures({ body }: Answer) {
  const answer = templateRunResponseSchema.parse(body);
  return answer.status === 'ok' ? [said(answer.count), ...answer.matchIds.map(({ stableId }) => stableId)] : [answer.status];
}

function pathFigures({ body }: Answer) {
  const answer = pathsResponseSchema.parse(body);
  return answer.status === 'ok' ? [answer.paths.map(({ hops }) => hops), answer.capReached] : [answer.status, said(answer.estimate)];
}

/** A request that states no number at all: it answers an error and nothing else. */
function errorFigures({ status, body }: Answer): string {
  expect(Object.keys(Object(body))).toEqual(['error']);
  return `${String(status)} ${errorResponseSchema.parse(body).error.code}`;
}

const READERS: readonly (readonly [prefix: string, reader: (answer: Answer) => unknown])[] = [
  ['degree of', degreeFigures],
  ['search, ', nextPageFigures],
  ['search', searchFigures],
  ['narrow search', searchFigures],
  ['expansion, ', expansionFigures],
  ['filtered expansion, ', expansionFigures],
  ['aggregate edge', aggregateFigures],
  ['batched aggregate', batchedFigures],
  ['pattern, ', patternFigures],
  ['linked', templateFigures],
  ['shared', templateFigures],
  ['path', pathFigures],
];

/** The numbers of each answer, under the name of its request. */
function figures(answers: Answers): Readonly<Record<string, unknown>> {
  return Object.fromEntries(
    Object.entries(answers).map(([name, answer]) => {
      const reader = READERS.find(([prefix]) => name.startsWith(prefix));
      if (reader === undefined) throw new Error(`nothing reads the numbers of ${name}`);
      expect(answer.status, name).toBe(200);
      return [name, reader[1](answer)];
    }),
  );
}

const page = (edges: number, ...pages: readonly string[]) => ({ pages, edges, warnings: 0 });

/** What the records that are not hidden add up to. The two restrictions differ only in the type each still names with a count of none. */
function permitted(restriction: Restriction): Readonly<Record<string, unknown>> {
  const stillNamed = restriction === 'entity' ? 'NOTES' : 'OPENS';
  return {
    'degree of a person': ['11 lowerBound', 'KNOWS out 5 exact', 'KNOWS in 0 exact', 'OWNS out 6 lowerBound', `${stillNamed} out 0 exact`],
    'degree of an item': ['3 exact', 'OWNS in 3 exact', ...(restriction === 'entity' ? ['NOTES in 0 exact'] : [])],
    search: {
      exact: '2 lowerBound',
      related: '2 lowerBound',
      evidence: '2 lowerBound',
      facets: facets(restriction),
      failed: [],
    },
    'narrow search': {
      exact: '1 exact',
      related: '0 exact',
      evidence: '0 exact',
      facets: ['1 exact', 'person 1 exact', 'item 0 exact', ...(restriction === 'entity' ? [] : ['vault 0 exact']), 'exact 1 exact', 'related 0 exact', 'evidence 0 exact'],
      failed: [],
    },
    'search, exact, page 2': ['3 exact', 'end'],
    'search, related, page 2': ['3 exact', 'end'],
    'search, evidence, page 2': ['3 exact', 'end'],
    'expansion, page 1': page(4, 'item: 2, more, matching unknown', 'person: 2, more, matching unknown'),
    'expansion, page 2': page(3, 'item: 2, more, matching unknown', 'person: 1, end, matching unknown'),
    'expansion, page 3': page(2, 'item: 2, more, matching unknown'),
    'expansion, page 4': page(2, 'item: 2, end, matching unknown'),
    'filtered expansion, page 1': page(2, 'item: 2, more, matching 8 exact'),
    'filtered expansion, page 2': page(2, 'item: 2, more, matching unknown'),
    'filtered expansion, page 3': page(2, 'item: 2, more, matching unknown'),
    'filtered expansion, page 4': page(2, 'item: 2, end, matching unknown'),
    'aggregate edge': { members: '3 exact', sampled: 2, more: 1 },
    'batched aggregate': ['3 exact'],
    'pattern, page 1': ['1 lowerBound', 'needle1', 'more'],
    'pattern, page 2': ['1 lowerBound', 'p2', 'more'],
    linked: ['2 exact', 'i1', 'i2'],
    shared: ['2 exact', 'p1', 'p3'],
    path: [[2], false],
    'path, ends with many relationships': ['heavy', '6 lowerBound'],
  };
}

/** The facets of the search: a type that is not hidden is named with a count of none. */
const facets = (restriction: Restriction): readonly string[] => [
  '6 exact',
  'person 5 exact',
  'item 1 exact',
  ...(restriction === 'entity' ? [] : ['vault 0 exact']),
  'exact 3 exact',
  'related 3 exact',
  'evidence 3 exact',
];

const valueOf = (count: { readonly value?: number | undefined; readonly quality: string } | undefined): number | undefined => count?.value;

/** The numbers an answer set states or lists, one by one, so that a moved number is never mistaken for a moved name, cursor or notice. */
function numbers(answers: Answers): Readonly<Record<string, number | undefined>> {
  const bodies = (prefix: string): readonly unknown[] => Object.entries(answers).flatMap(([name, { body }]) => (name.startsWith(prefix) ? [body] : []));
  const bodyOf = (name: string): unknown => answers[name]?.body;
  const first = searchResultSchema.parse(bodyOf('search'));
  const facets = first.facets?.searchable === true ? first.facets : undefined;
  const narrow = searchResultSchema.parse(bodyOf('narrow search')).facets;
  /** The count of a group as its last page states it. */
  const group = (name: 'exact' | 'related' | 'evidence', stated: number | undefined): number | undefined => {
    const last = bodies(`search, ${name}, `).at(-1);
    return last === undefined ? stated : valueOf(searchMoreResultSchema.parse(last).count);
  };
  const relationships = (prefix: string): number => bodies(prefix).reduce<number>((sum, body) => sum + expandResponseSchema.parse(body).edges.length, 0);
  const listed = (name: string): number | undefined => {
    const answer = templateRunResponseSchema.parse(bodyOf(name));
    return answer.status === 'ok' ? valueOf(answer.count) : undefined;
  };
  const path = pathsResponseSchema.parse(bodyOf('path'));
  return {
    'degree of a person': valueOf(degreePreviewSchema.parse(bodyOf('degree of a person')).total),
    'degree of an item': valueOf(degreePreviewSchema.parse(bodyOf('degree of an item')).total),
    'exact matches': group('exact', valueOf(first.counts.exact)),
    'related matches': group('related', valueOf(first.related.count)),
    'evidence matches': group('evidence', valueOf(first.evidence.count)),
    'facet total': valueOf(narrow?.searchable === true ? narrow.total : undefined),
    ...Object.fromEntries((facets?.entityType ?? []).map((each) => [`facet of ${each.entityType}`, valueOf(each.count)])),
    ...Object.fromEntries((facets?.matchMode ?? []).map((each) => [`facet of ${each.mode} matches`, valueOf(each.count)])),
    'relationships expanded': relationships('expansion, '),
    'filtered matches': expandResponseSchema.parse(bodyOf('filtered expansion, page 1')).pages.map(({ matchingTotal }) => valueOf(matchingTotal))[0],
    'members of the aggregate': valueOf(aggregateEdgeDetailSchema.parse(bodyOf('aggregate edge')).members),
    'members in the batched read': readRefsResponseSchema.parse(bodyOf('batched aggregate')).edges.map(({ memberCount }) => valueOf(memberCount))[0],
    'pattern matches on the pages read': bodies('pattern, ').reduce<number>((sum, body) => {
      const page = patternRunResponseSchema.parse(body);
      return sum + (page.status === 'ok' ? page.matches.length : 0);
    }, 0),
    'linked matches': listed('linked'),
    'shared matches': listed('shared'),
    'paths listed': path.status === 'ok' ? path.paths.length : 0,
  };
}

/**
 * The numbers that hidden records move for a person nothing is hidden from. A restriction on relationship types can move no other: the facets of nodes, the aggregate, pattern, linked, shared and path reads name
 * only permitted types and count no hidden relationship. Under a restriction on entity types the hidden records include nodes with the stable IDs of visible ones, which such a person is answered about too.
 */
const MOVED: Readonly<Record<Restriction, readonly string[]>> = {
  entity: [
    'degree of a person',
    'exact matches',
    'related matches',
    'evidence matches',
    'facet total',
    'facet of person',
    'facet of item',
    'facet of vault',
    'facet of exact matches',
    'facet of related matches',
    'facet of evidence matches',
    'relationships expanded',
    'filtered matches',
    'members of the aggregate',
    'members in the batched read',
    'pattern matches on the pages read',
    'linked matches',
    'shared matches',
    'paths listed',
  ],
  relationship: ['degree of a person', 'degree of an item', 'evidence matches', 'facet of evidence matches', 'relationships expanded', 'filtered matches'],
};

const uncounted = (more: 'more' | 'end', matching: string) => ({ pages: [`item: 2, ${more}, matching ${matching}`], edges: 2, warnings: 1 });

/** What a failed count read leaves of each answer to the restricted person. */
function failedFigures(failed: Answers): Readonly<Record<string, unknown>> {
  const answer = (name: string): Answer => {
    const found = failed[name];
    if (found === undefined) throw new Error(`there is no answer for ${name}`);
    return found;
  };
  const stated = (name: string, reader: (each: Answer) => unknown): unknown => {
    expect(answer(name).status, name).toBe(200);
    return reader(answer(name));
  };
  return {
    'a count of an expansion that times out, the first page whole': stated('a count of an expansion that times out, the first page whole', expansionFigures),
    'a count of an expansion that times out, the first page cut': stated('a count of an expansion that times out, the first page cut', expansionFigures),
    'a count of an expansion whose event cannot be stored': errorFigures(answer('a count of an expansion whose event cannot be stored')),
    'a count of an expansion that is cancelled': answer('a count of an expansion that is cancelled').body,
    'an exact group that times out': stated('an exact group that times out', searchFigures),
    'a facet read that times out': stated('a facet read that times out', searchFigures),
    'a source that cannot be reached': errorFigures(answer('a source that cannot be reached')),
    'every group that times out': errorFigures(answer('every group that times out')),
    'a search that is cancelled': answer('a search that is cancelled').body,
    'a degree preview that times out': errorFigures(answer('a degree preview that times out')),
    'a member count of an aggregate that times out': stated('a member count of an aggregate that times out', aggregateFigures),
  };
}

const failedAs = (restriction: Restriction): Readonly<Record<string, unknown>> => ({
  'a count of an expansion that times out, the first page whole': uncounted('end', '2 exact'),
  'a count of an expansion that times out, the first page cut': uncounted('more', 'unknown'),
  'a count of an expansion whose event cannot be stored': '503 AUDIT_UNAVAILABLE',
  'a count of an expansion that is cancelled': { written: false },
  'an exact group that times out': {
    exact: 'unknown',
    related: '2 lowerBound',
    evidence: '2 lowerBound',
    facets: facets(restriction),
    failed: ['exact QUERY_TIMEOUT'],
  },
  'a facet read that times out': { exact: '2 lowerBound', related: '2 lowerBound', evidence: '2 lowerBound', facets: ['unknown'], failed: ['facets QUERY_TIMEOUT'] },
  'a source that cannot be reached': '503 SOURCE_UNAVAILABLE',
  'every group that times out': '504 QUERY_TIMEOUT',
  'a search that is cancelled': { written: false },
  'a degree preview that times out': '504 QUERY_TIMEOUT',
  'a member count of an aggregate that times out': { members: 'unknown', sampled: 2, more: undefined },
});

const HIDDEN_BY: Readonly<Record<Restriction, Hidden>> = { entity: BY_ENTITY_TYPE, relationship: BY_RELATIONSHIP_TYPE };
const calls = async (client: Client): Promise<Answers> => ({ ...(await searchAndExpansion(client)), ...(await memberAndMatchReads(client)) });

describe.skipIf(IMAGE === undefined)('the counts of a restricted person over two graphs that differ only in what they may not see', () => {
  let webRoot: string | undefined;
  let server: Neo4jContainer | undefined;
  let session: Session | undefined;

  async function answersFor<Result>(hidden: Hidden, faults: Faults, of: (client: Client) => Promise<Result>): Promise<Result> {
    if (server === undefined || webRoot === undefined) throw new Error('there is no server');
    const mapping = hiddenMapping({ uri: server.uri, ...overrides });
    const logger = createLogger({ write: () => undefined });
    const sink = { record: (_event: AuditEvent) => (faults.unstored?.() === true ? Promise.reject(new Error('the store is down')) : Promise.resolve()) };
    const seams: Seams = { ...communitySeams(), audit: sink, readAudit: sink, policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }) };
    const real = createNeo4jExecutor({ sources: mapping.sources, env: { [LOGIN.user]: 'neo4j', [LOGIN.password]: server.password }, logger });
    try {
      const executor: ReadExecutor = {
        execute: (call) => {
          const faked = faults.outcome?.(call);
          return faked === undefined ? real.execute(call) : Promise.resolve(faked);
        },
      };
      const parts = assembleGate({ mapping, seams, executor, logger, clock: () => Date.now(), declaredTypesOf, referenceKeys: TEST_REFERENCE_KEYS });
      const app = await buildApp({ webRoot, logger, store: memoryAppStore(), mapping, declaredTypesOf, gate: parts.gate, indexes: parts.indexes, catalog: parts.catalog, seams, referenceKeys: TEST_REFERENCE_KEYS });
      try {
        let keys = 0;
        const send = async (method: 'GET' | 'POST', url: string, payload?: object): Promise<Answer> => {
          const response = await app.inject({ method, url, ...(payload === undefined ? {} : { payload, headers: { 'idempotency-key': `a-key-of-a-test-run-${String((keys += 1))}` } }) });
          return { status: response.statusCode, body: response.json() };
        };
        const cancelled = async (url: string, payload: object): Promise<Answer> => {
          let reply: FastifyReply | undefined;
          app.addHook('onRequest', async (_request, each) => {
            reply = each;
          });
          // the request never ends, until its reply is destroyed below
          const ended = send('POST', url, payload).catch(() => undefined);
          await vi.waitFor(() => expect(reply?.sent).toBe(true), { timeout: 30_000 });
          const written = reply?.raw.headersSent;
          reply?.raw.destroy();
          await ended;
          return { status: 0, body: { written } };
        };
        return await of({ get: (url) => send('GET', url), post: (url, payload) => send('POST', url, payload), cancelled });
      } finally {
        await app.close();
      }
    } finally {
      await real.close();
    }
  }

  /** The answers of one restricted person when a count read fails, each fault met by a read. */
  async function failuresFor(hidden: Hidden): Promise<Answers> {
    const answers: Record<string, Answer> = {};
    for (const [name, { fault, url, payload, cancels }] of Object.entries(FAILURES)) {
      const { faults, met } = fault();
      answers[name] = await answersFor(hidden, faults, (client) => {
        if (payload === undefined) return client.get(url);
        return cancels === true ? client.cancelled(url, payload) : client.post(url, payload);
      });
      expect(met(), name).toBeGreaterThan(0);
    }
    return answers;
  }

  const measured = new Map<string, Measured>();
  const of = (restriction: Restriction, graph: 'with' | 'without'): Measured => {
    const found = measured.get(`${restriction} ${graph}`);
    if (found === undefined) throw new Error(`nothing was measured ${graph} the records a restriction by ${restriction} type hides`);
    return found;
  };

  async function measure(restriction: Restriction): Promise<Measured> {
    const hidden = HIDDEN_BY[restriction];
    return { restricted: await answersFor(hidden, {}, calls), free: await answersFor({}, {}, calls), failed: await failuresFor(hidden) };
  }

  beforeAll(async () => {
    webRoot = makeWebRoot();
    server = await startNeo4jContainer(IMAGE ?? '', START_LIMIT_MS);
    session = server.driver.session();
    for (const index of INDEXES) await session.run(index);
    await session.run('CALL db.awaitIndexes(120)');
    for (const restriction of ['entity', 'relationship'] as const) {
      await seed(session, restriction);
      measured.set(`${restriction} with`, await measure(restriction));
      await withdraw(session, restriction);
      measured.set(`${restriction} without`, await measure(restriction));
    }
  }, START_LIMIT_MS + 120_000);

  afterAll(async () => {
    try {
      await session?.close();
    } finally {
      try {
        await server?.stop();
      } finally {
        if (webRoot !== undefined) rmSync(webRoot, { recursive: true, force: true });
      }
    }
  });

  it.each(['entity', 'relationship'] as const)('answers the restricted person as if the records a restriction by %s type hides were not there', (restriction) => {
    const withHidden = of(restriction, 'with').restricted;
    expect(steady(withHidden)).toEqual(steady(of(restriction, 'without').restricted));
    expect(figures(withHidden)).toStrictEqual(permitted(restriction));
  });

  it.each(['entity', 'relationship'] as const)('moves a number of each family for a person nothing is hidden from, by the records a restriction by %s type hides', (restriction) => {
    const withHidden = numbers(of(restriction, 'with').free);
    const without = numbers(of(restriction, 'without').free);
    for (const name of MOVED[restriction]) {
      expect([typeof withHidden[name], typeof without[name]], name).toEqual(['number', 'number']);
      expect(withHidden[name], name).not.toBe(without[name]);
    }
  });

  it.each(['entity', 'relationship'] as const)('leaves a failed count read of a person restricted by %s type the same, with the hidden records or without', (restriction) => {
    const withHidden = of(restriction, 'with').failed;
    expect(steady(withHidden)).toEqual(steady(of(restriction, 'without').failed));
    expect(failedFigures(withHidden)).toStrictEqual(failedAs(restriction));
  });
});
