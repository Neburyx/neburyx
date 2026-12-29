import neo4j, { type Session } from 'neo4j-driver';
import { expect } from 'vitest';
import { defaultCatalog } from '../gate/assemble.js';
import type { CursorPosition } from '../gate/cursor/codec.js';
import { renderTemplate } from '../gate/render.js';
import { DERIVED_EDGE_SUPPORT_ID } from '../gate/templates/derived-edge-support.js';
import { DERIVED_RULE_RUN_ID } from '../gate/templates/derived-rule-run.js';
import type { SourceAllowlist } from '../gate/types.js';
import { prepareParameters } from '../sources/parameters.js';
import { plainRow } from '../sources/plain-values.js';
import { HIDDEN_LABEL, HIDDEN_READ_REGISTER, HIDDEN_RELATIONSHIP, RELATIONSHIP_ONLY_CASES, restrictedAllowlist } from './hidden-read-register.js';

/** What runs a statement that reads, in a read transaction, and what runs one that writes the synthetic graph. */
export type Reads = Pick<Session, 'executeRead'>;
export interface Writes {
  run(cypher: string, parameters?: Record<string, unknown>): PromiseLike<unknown>;
}

export const LIMIT = 5;
const COUNT_CAP = 10;
const FILLER = 2000;

interface Made {
  readonly key: string;
  readonly label: string;
  readonly properties: Readonly<Record<string, string | boolean>>;
}

const node = (label: string, id: string, properties: Readonly<Record<string, string | boolean>> = {}): Made => ({ key: `${label} ${id}`, label, properties: { id, ...properties } });

const NODES: readonly Made[] = [
  node('Person', 'p1', { code: 'needle' }),
  node('Person', 'p2', { batchRef: 'needle' }),
  node('Person', 'p3', { code: 'needle3', batchRef: 'needle' }),
  node('Person', 'needle'),
  node('Person', 'needle1'),
  node('Person', 'needle2'),
  node('Item', 'needle'),
  node('Item', 'i1', { code: 'x' }),
  node('Item', 'i2', { code: 'x' }),
  node('Item', 'i3', { code: 'y', batchRef: 'needle' }),
  node('Vault', 'v1'),
  node('Vault', 'v2'),
];

type Edge = readonly [from: string, type: string, to: string, properties: Readonly<Record<string, string | number>>];

const at = (minutes: number): string => new Date(Date.UTC(2026, 0, 10, 0, minutes)).toISOString();

const EDGES: readonly Edge[] = [
  ['Person p1', 'KNOWS', 'Person p2', { seenAt: at(0), caseRef: 'needle' }],
  ['Person p2', 'KNOWS', 'Person p3', { seenAt: at(30), caseRef: 'needle' }],
  ['Person p3', 'KNOWS', 'Person p1', { seenAt: at(50) }],
  ['Person p1', 'KNOWS', 'Person needle1', { seenAt: at(5) }],
  ['Person p1', 'OWNS', 'Item i1', { ownId: 'o1', caseRef: 'needle', weight: 1 }],
  ['Person p1', 'OWNS', 'Item i2', { weight: 1 }],
  ['Person p2', 'OWNS', 'Item i1', { ownId: 'o2', caseRef: 'needle', weight: 1 }],
  ['Person p2', 'OWNS', 'Item i3', { ownId: 'o4', weight: 1 }],
  ['Person p3', 'OWNS', 'Item i2', { ownId: 'o3', weight: 2 }],
  ['Person p1', 'OWNS', 'Vault v1', {}],
  ['Person p2', 'OWNS', 'Vault v1', {}],
  ['Item i1', 'KEPT_IN', 'Vault v2', {}],
  ['Person p1', 'OPENS', 'Vault v1', { openedAt: at(1) }],
  ['Person p2', 'OPENS', 'Vault v1', { openedAt: at(2) }],
  ['Person p2', 'OPENS', 'Vault v2', { openedAt: at(3) }],
  ['Person p3', 'OPENS', 'Vault v2', { openedAt: at(4) }],
];

const createNode = (session: Writes, { key, label, properties }: Made, hidden: boolean) => session.run(`CREATE (n:\`${label}\`${hidden ? `:\`${HIDDEN_LABEL}\`` : ''}) SET n = $properties, n.madeAs = $key`, { properties, key: hidden ? `hidden ${key}` : key });

const createEdge = (session: Writes, [from, type, to, properties]: Edge) =>
  session.run(`MATCH (a {madeAs: $from}), (b {madeAs: $to}) CREATE (a)-[r:\`${type}\`]->(b) SET r = $properties, r.seenAt = datetime($properties.seenAt), r.openedAt = datetime($properties.openedAt)`, { from, to, properties });

/**
 * Every visible record has a hidden shadow, made first so that it is chosen first wherever the order of the server or of a tie decides: the same labels, properties and relationships, with the hidden
 * label added. Each visible relationship is also crossed to and from the shadows, and a record of the hidden type hangs from the anchor, so that a read which forgets one condition answers differently.
 */
export async function seed(session: Writes): Promise<void> {
  for (const made of NODES) await createNode(session, made, true);
  for (const [from, type, to, properties] of EDGES) await createEdge(session, [`hidden ${from}`, type, `hidden ${to}`, properties]);
  for (const made of NODES) await createNode(session, made, false);
  for (const [from, type, to, properties] of EDGES) {
    await createEdge(session, [from, type, `hidden ${to}`, properties]);
    await createEdge(session, [`hidden ${from}`, type, to, properties]);
    await createEdge(session, [from, type, to, properties]);
  }
  // among the shadows alone: a second member of each aggregate, and a relationship the other way round
  await createEdge(session, ['hidden Person p1', 'KNOWS', 'hidden Person p2', { seenAt: at(40) }]);
  await createEdge(session, ['hidden Person p2', 'KNOWS', 'hidden Person p1', { seenAt: at(41) }]);
  await createEdge(session, ['hidden Person p1', 'OWNS', 'hidden Item i2', { weight: 1 }]);
  // and between a shadow and a visible end, so that the members of an aggregate number differently whichever pair of ends a read takes
  await createEdge(session, ['hidden Person p1', 'OWNS', 'Item i2', { weight: 1 }]);
  await createEdge(session, ['Person p1', 'OWNS', 'hidden Item i2', { weight: 1 }]);
  // more hidden neighbours than the count cap holds, so that a visible node is a very connected one only for a read that counts them
  await session.run(`MATCH (a {madeAs: 'Person p2'}) UNWIND range(1, $many) AS i CREATE (a)-[:KNOWS {seenAt: datetime($seenAt)}]->(:Person:\`${HIDDEN_LABEL}\` {id: 'zz' + toString(i)})`, { many: neo4j.int(COUNT_CAP + 2), seenAt: at(45) });
  await session.run(`CREATE (:\`${HIDDEN_LABEL}\` {id: 's1', madeAs: 'hidden secret'})`);
  await createEdge(session, ['Person p1', 'HOLDS', 'hidden secret', {}]);
  // a second shadow of every node, made last: it comes after the visible ones where the order of elements decides, as on a later page
  for (const made of NODES) await createNode(session, { ...made, key: `late ${made.key}` }, true);
  // two ends of their own with a path of two relationships through a node of the type the path test hides and a visible one of three
  await session.run("CREATE (a:Person {id: 'q1'}), (h:Vault {id: 'qh'}), (b:Person {id: 'q2'}), (c:Person {id: 'q3'}), (d:Person {id: 'q4'}), (a)-[:OWNS]->(h)<-[:OWNS]-(b), (a)-[:KNOWS]->(c)-[:KNOWS]->(d)-[:KNOWS]->(b)");
  // enough records with no relationship that a scan costs the planner more than a seek
  await session.run("UNWIND range(1, $many) AS i CREATE (:Person {id: 'f' + toString(i), code: 'f' + toString(i), batchRef: 'f' + toString(i)}), (:Item {id: 'f' + toString(i), code: 'f' + toString(i), batchRef: 'f' + toString(i)}), (:Vault {id: 'f' + toString(i)})", { many: neo4j.int(FILLER) });
}

export const HIDDEN_READ_INDEXES = [
  ...['Person', 'Item', 'Vault'].flatMap((label) => ['id', 'code', 'batchRef'].flatMap((property) => [`CREATE RANGE INDEX FOR (n:\`${label}\`) ON (n.\`${property}\`)`, `CREATE TEXT INDEX FOR (n:\`${label}\`) ON (n.\`${property}\`)`])),
  ...['KNOWS', 'OWNS'].flatMap((type) => [`CREATE RANGE INDEX FOR ()-[r:\`${type}\`]-() ON (r.caseRef)`, `CREATE TEXT INDEX FOR ()-[r:\`${type}\`]-() ON (r.caseRef)`]),
  'CREATE RANGE INDEX FOR ()-[r:OWNS]-() ON (r.ownId)',
];

export const HIDDEN_READ_CASES = Object.entries(HIDDEN_READ_REGISTER).flatMap(([id, row]) => (row.kind === 'user' ? Object.entries(row.cases).map(([name, [params]]) => ({ id, name: `${id}: ${name}`, params })) : []));

function templateOf(id: string) {
  const template = defaultCatalog().find(id);
  if (template === undefined) throw new Error(`no template ${id}`);
  return template;
}

/** The statement of one case and its parameters as the adapter would send them. */
export function statementOf(id: string, params: object, allowlist: SourceAllowlist, limit: number, cursor: CursorPosition | null) {
  const template = templateOf(id);
  const rendered = renderTemplate(template, template.paramsSchema.parse(params), allowlist, limit, COUNT_CAP);
  return { cypher: rendered.cypher, parameters: prepareParameters({ ...rendered.parameters, limit, cursor }, template.integerParameters) };
}

/** The rows of one case, read in a read transaction. */
export async function recordsOf(session: Reads, id: string, params: object, allowlist: SourceAllowlist, limit = LIMIT, cursor: CursorPosition | null = null) {
  const { cypher, parameters } = statementOf(id, params, allowlist, limit, cursor);
  const result = await session.executeRead((transaction) => transaction.run(cypher, parameters));
  return result.records.map((record) => plainRow(record.toObject()));
}

/** The statements that are not paged and state no order, so the server may give their rows in any. */
const UNORDERED: ReadonlySet<string> = new Set([DERIVED_RULE_RUN_ID, DERIVED_EDGE_SUPPORT_ID]);

/** Each row as text, so that two reads can be compared whole. */
const rowsOf = async (...read: Parameters<typeof recordsOf>): Promise<readonly string[]> => {
  const rows = (await recordsOf(...read)).map((row) => JSON.stringify(row));
  return UNORDERED.has(read[1]) ? [...rows].sort() : rows;
};

/** The position a page of one row of the case leaves, for a template that is read page by page. */
async function positionAfterOne(session: Reads, id: string, params: object, allowlist: SourceAllowlist): Promise<CursorPosition | undefined> {
  const template = templateOf(id);
  if (!template.paged || template.nextPosition === undefined) return undefined;
  return template.nextPosition(await recordsOf(session, id, params, allowlist, 1), 1);
}

/** Every case of the register answers a restricted person as the statements of today answer the same graph with the hidden records removed; it removes them. */
export async function expectEveryCaseAsWithoutHidden(reads: Reads, writes: Writes): Promise<void> {
  const restricted = restrictedAllowlist();
  const { hidden: _hidden, ...today } = restricted;
  const shown = new Map<string, readonly string[]>();
  const unguarded = new Map<string, readonly string[]>();
  const later = new Map<string, { readonly position: CursorPosition; readonly shown: readonly string[]; readonly unguarded: readonly string[] }>();
  for (const { id, name, params } of HIDDEN_READ_CASES) {
    shown.set(name, await rowsOf(reads, id, params, restricted));
    unguarded.set(name, await rowsOf(reads, id, params, today));
    const position = await positionAfterOne(reads, id, params, restricted);
    if (position !== undefined) later.set(name, { position, shown: await rowsOf(reads, id, params, restricted, LIMIT, position), unguarded: await rowsOf(reads, id, params, today, LIMIT, position) });
  }
  await writes.run(`MATCH (n:\`${HIDDEN_LABEL}\`) DETACH DELETE n`);
  const empty: string[] = [];
  const unmoved: string[] = [];
  const movedLater = new Set<string>();
  for (const { id, name, params } of HIDDEN_READ_CASES) {
    const without = await rowsOf(reads, id, params, today);
    expect(shown.get(name), name).toEqual(without);
    if (without.length === 0) empty.push(name);
    if (JSON.stringify(unguarded.get(name)) === JSON.stringify(without)) unmoved.push(name);
    const page = later.get(name);
    if (page === undefined) continue;
    expect(await positionAfterOne(reads, id, params, today), name).toEqual(page.position);
    const next = await rowsOf(reads, id, params, today, LIMIT, page.position);
    expect(page.shown, `${name}, the page after the first row`).toEqual(next);
    if (next.length > 0 && JSON.stringify(page.unguarded) !== JSON.stringify(next)) movedLater.add(id);
  }
  const paged = [...new Set(HIDDEN_READ_CASES.filter(({ id }) => templateOf(id).paged && templateOf(id).nextPosition !== undefined).map(({ id }) => id))];
  process.stderr.write(`hidden reads: ${HIDDEN_READ_CASES.length} cases, ${empty.length} with no row, ${unmoved.length} that the hidden records did not move; ${later.size} later pages, ${movedLater.size} of ${paged.length} paged templates with a later page the hidden records moved\n`);
  // each case reads something, and the hidden records would have changed it: without both, equal answers would prove nothing
  expect({ empty, unmoved }).toEqual({ empty: [], unmoved: [] });
  expect(paged.filter((id) => !movedLater.has(id))).toEqual([]);
}

export async function expectHiddenRelationshipTypeAsWithout(reads: Reads, writes: Writes): Promise<void> {
  const byType = restrictedAllowlist({ entityTypes: [], relationshipTypes: [HIDDEN_RELATIONSHIP] });
  const { hidden: _hidden, ...today } = restrictedAllowlist();
  const before: (readonly [readonly string[], readonly string[]])[] = [];
  for (const [id, params] of RELATIONSHIP_ONLY_CASES) before.push([await rowsOf(reads, id, params, byType), await rowsOf(reads, id, params, today)]);
  await writes.run(`MATCH ()-[r:\`${HIDDEN_RELATIONSHIP}\`]->() DELETE r`);
  for (const [index, [id, params]] of RELATIONSHIP_ONLY_CASES.entries()) {
    expect(await rowsOf(reads, id, params, byType), id).toEqual(before[index]?.[0]);
    expect(before[index]?.[0].length, id).toBeGreaterThan(0);
    expect(await rowsOf(reads, id, params, today), id).not.toEqual(before[index]?.[1]);
  }
}
