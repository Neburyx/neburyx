import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { rmSync } from 'node:fs';
import { promisify } from 'node:util';
import { pathsResponseSchema, type PathsResponse } from '@neburyx/contracts';
import neo4j, { type Driver, type Plan, type Session } from 'neo4j-driver';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { createLogger } from '../logger.js';
import { communitySeams } from '../seams/community-seams.js';
import { createNeo4jExecutor } from '../sources/executor.js';
import { prepareParameters } from '../sources/parameters.js';
import { plainRow } from '../sources/plain-values.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { DERIVED_CASE_INDEXES, derivedCaseSetup, expectRestrictedRoutes, seedSupports, THROUGH_ITEM, THROUGH_VAULT, type Opening, type Run } from '../testing/derived-restricted-scenario.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { HIDDEN_LABEL, HIDDEN_READ_REGISTER, HIDDEN_RELATIONSHIP, RELATIONSHIP_ONLY_CASES, restrictedAllowlist } from '../testing/hidden-read-register.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { makeWebRoot } from '../testing/web-root.js';
import { assembleGate, defaultCatalog } from './assemble.js';
import type { CursorPosition } from './cursor/codec.js';
import { renderTemplate } from './render.js';
import type { SourceAllowlist } from './types.js';

const run = promisify(execFile);

// Every case of the register against a real server. It starts one Community container from a local image with `docker run`, makes a small graph in it in which hidden records stand beside
// the visible ones, and removes the container again. It is skipped unless NBX_PLAN_IMAGE names an image (for example neo4j:5.26), it never downloads one, and no CI job runs it.
const IMAGE = process.env['NBX_PLAN_IMAGE'];
const START_LIMIT_MS = 240_000;
const READS_LIMIT_MS = 600_000;
const LIMIT = 5;
const COUNT_CAP = 10;
const FILLER = 2000;
const LOGIN = { user: 'HIDDEN_USER', password: 'HIDDEN_PASSWORD' };

interface Made {
  readonly key: string;
  readonly label: string;
  readonly properties: Readonly<Record<string, string | boolean>>;
}

// each label is one type's here, so that a path keeps the type of every node it crosses
const PATH_ENTITIES = [
  { type: 'person', label: 'Person', stable_id: 'id', search: ['id'] },
  { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] },
  { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id'] },
];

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

async function waitUntilReady(driver: ReturnType<typeof neo4j.driver>): Promise<void> {
  const until = Date.now() + START_LIMIT_MS;
  for (;;) {
    try {
      await driver.verifyConnectivity();
      return;
    } catch (error) {
      if (Date.now() > until) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000));
    }
  }
}

const createNode = (session: Session, { key, label, properties }: Made, hidden: boolean) => session.run(`CREATE (n:\`${label}\`${hidden ? `:\`${HIDDEN_LABEL}\`` : ''}) SET n = $properties, n.madeAs = $key`, { properties, key: hidden ? `hidden ${key}` : key });

const createEdge = (session: Session, [from, type, to, properties]: Edge) =>
  session.run(`MATCH (a {madeAs: $from}), (b {madeAs: $to}) CREATE (a)-[r:\`${type}\`]->(b) SET r = $properties, r.seenAt = datetime($properties.seenAt), r.openedAt = datetime($properties.openedAt)`, { from, to, properties });

/**
 * Every visible record has a hidden shadow, made first so that it is chosen first wherever the order of the server or of a tie decides: the same labels, properties and relationships, with the hidden
 * label added. Each visible relationship is also crossed to and from the shadows, and a record of the hidden type hangs from the anchor, so that a read which forgets one condition answers differently.
 */
async function seed(session: Session): Promise<void> {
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

const INDEXES = [
  ...['Person', 'Item', 'Vault'].flatMap((label) => ['id', 'code', 'batchRef'].flatMap((property) => [`CREATE RANGE INDEX FOR (n:\`${label}\`) ON (n.\`${property}\`)`, `CREATE TEXT INDEX FOR (n:\`${label}\`) ON (n.\`${property}\`)`])),
  ...['KNOWS', 'OWNS'].flatMap((type) => [`CREATE RANGE INDEX FOR ()-[r:\`${type}\`]-() ON (r.caseRef)`, `CREATE TEXT INDEX FOR ()-[r:\`${type}\`]-() ON (r.caseRef)`]),
  'CREATE RANGE INDEX FOR ()-[r:OWNS]-() ON (r.ownId)',
];

const cases = Object.entries(HIDDEN_READ_REGISTER).flatMap(([id, row]) => (row.kind === 'user' ? Object.entries(row.cases).map(([name, [params]]) => ({ id, name: `${id}: ${name}`, params })) : []));

/** The two derived statements keep a pair only when all of its supports can be seen, which is not what is left once the hidden records are gone: they have a case of their own. */
const DERIVED: ReadonlySet<string> = new Set(['derived-rule-run', 'derived-edge-support']);

interface PathNode {
  readonly labels: readonly string[];
  readonly properties: { readonly id: string };
}

/** The other end and the nodes of each path a derived statement returned. */
function pathsOfRows(rows: Awaited<ReturnType<typeof recordsOf>>): readonly { readonly end: string; readonly nodes: readonly PathNode[] }[] {
  return rows.map((row) => {
    const path = row['p'] as { readonly start: PathNode; readonly segments: readonly { readonly end: PathNode }[] };
    const nodes = [path.start, ...path.segments.map((segment) => segment.end)];
    return { end: nodes.at(-1)?.properties.id ?? '', nodes };
  });
}

function templateOf(id: string) {
  const template = defaultCatalog().find(id);
  if (template === undefined) throw new Error(`no template ${id}`);
  return template;
}

/** The statement of one case and its parameters as the adapter would send them. */
function statementOf(id: string, params: object, allowlist: SourceAllowlist, limit: number, cursor: CursorPosition | null) {
  const template = templateOf(id);
  const rendered = renderTemplate(template, template.paramsSchema.parse(params), allowlist, limit, COUNT_CAP);
  return { cypher: rendered.cypher, parameters: prepareParameters({ ...rendered.parameters, limit, cursor }, template.integerParameters) };
}

/** The rows of one case, read in a read transaction. */
async function recordsOf(session: Session, id: string, params: object, allowlist: SourceAllowlist, limit = LIMIT, cursor: CursorPosition | null = null) {
  const { cypher, parameters } = statementOf(id, params, allowlist, limit, cursor);
  const result = await session.executeRead((transaction) => transaction.run(cypher, parameters));
  return result.records.map((record) => plainRow(record.toObject()));
}

/** Each row as text, so that two reads can be compared whole. */
const rowsOf = async (...read: Parameters<typeof recordsOf>): Promise<readonly string[]> => (await recordsOf(...read)).map((row) => JSON.stringify(row));

/** The position a page of one row of the case leaves, for a template that is read page by page. */
async function positionAfterOne(session: Session, id: string, params: object, allowlist: SourceAllowlist): Promise<CursorPosition | undefined> {
  const template = templateOf(id);
  if (!template.paged || template.nextPosition === undefined) return undefined;
  return template.nextPosition(await recordsOf(session, id, params, allowlist, 1), 1);
}

const flatten = (plan: Plan): readonly Plan[] => [plan, ...plan.children.flatMap(flatten)];

/** The operators of the server's plan of a case that read by an index, and those that read every element of a label or a type. */
async function accessOf(session: Session, id: string, params: object, allowlist: SourceAllowlist) {
  const { cypher, parameters } = statementOf(id, params, allowlist, LIMIT, null);
  const { plan } = (await session.run(`EXPLAIN ${cypher}`, parameters)).summary;
  if (plan === false) throw new Error('the server returned no plan');
  const names = flatten(plan).map((operator) => operator.operatorType.replace(/@.*$/, ''));
  return { seeks: names.filter((name) => /Index/.test(name)).sort(), scans: names.filter((name) => /ByLabelScan|AllNodesScan|TypeScan|AllRelationshipsScan/.test(name)).sort() };
}

/** The entries of `wanted` that `got` does not have, each counted. */
function missingFrom(got: readonly string[], wanted: readonly string[]): readonly string[] {
  const rest = [...got];
  return wanted.filter((name) => {
    const at = rest.indexOf(name);
    if (at >= 0) rest.splice(at, 1);
    return at < 0;
  });
}

describe.skipIf(IMAGE === undefined)('the statements of a restricted person on a real server', () => {
  const password = randomBytes(12).toString('hex');
  const webRoot = makeWebRoot();
  let container = '';
  let uri = '';
  let driver: Driver | undefined;
  let open: Session | undefined;
  const session = (): Session => {
    if (open === undefined) throw new Error('there is no session');
    return open;
  };

  beforeAll(async () => {
    const { stdout } = await run('docker', ['run', '-d', '--rm', '--pull=never', '-p', '127.0.0.1::7687', '-e', `NEO4J_AUTH=neo4j/${password}`, IMAGE ?? '']);
    container = stdout.trim();
    const { stdout: mapped } = await run('docker', ['port', container, '7687/tcp']);
    uri = `bolt://127.0.0.1:${/:(\d+)\s*$/m.exec(mapped.trim())?.[1] ?? ''}`;
    driver = neo4j.driver(uri, neo4j.auth.basic('neo4j', password));
    await waitUntilReady(driver);
    open = driver.session();
    await seed(open);
    for (const index of INDEXES) await open.run(index);
    await open.run('CALL db.awaitIndexes(120)');
    const components = await open.run("CALL dbms.components() YIELD versions, edition RETURN versions[0] + ' ' + edition AS version");
    process.stderr.write(`hidden reads on ${String(components.records[0]?.get('version'))}\n`);
  }, 600_000);

  afterAll(async () => {
    await open?.close();
    await driver?.close();
    if (container !== '') await run('docker', ['rm', '-f', container]).catch(() => undefined);
    rmSync(webRoot, { recursive: true, force: true });
  });

  /** The longest way through the application: the path route and the gate over the real adapter, for the local person with `hidden` restricted. */
  async function pathsBetween(hidden: Hidden): Promise<PathsResponse> {
    const mapping = hiddenMapping({ uri, database: 'neo4j', auth: { kind: 'basic', username_env: LOGIN.user, password_env: LOGIN.password }, entities: PATH_ENTITIES });
    const logger = createLogger({ write: () => undefined });
    const seams = { ...communitySeams(), policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }) };
    const executor = createNeo4jExecutor({ sources: mapping.sources, env: { [LOGIN.user]: 'neo4j', [LOGIN.password]: password }, logger });
    const parts = assembleGate({ mapping, seams, executor, logger, clock: () => Date.now(), declaredTypesOf: DECLARED, referenceKeys: TEST_REFERENCE_KEYS });
    const app = await buildApp({ webRoot, logger, store: memoryAppStore(), mapping, declaredTypesOf: DECLARED, gate: parts.gate, indexes: parts.indexes, catalog: parts.catalog, seams, referenceKeys: TEST_REFERENCE_KEYS });
    try {
      const end = (stableId: string) => ({ entityType: 'person', stableId });
      const response = await app.inject({ method: 'POST', url: '/v1/graph/paths', payload: { sourceId: 'demo', from: end('q1'), to: end('q2'), relTypes: ['KNOWS', 'OWNS'], maxHops: 3, limit: LIMIT, direction: 'both' } });
      expect(response.statusCode, response.body).toBe(200);
      return pathsResponseSchema.parse(response.json());
    } finally {
      await app.close();
      await executor.close();
    }
  }

  it('find the longer visible path where the shortest one crosses a hidden record', async () => {
    const [free, restricted] = [await pathsBetween({}), await pathsBetween({ entityTypes: ['vault'] })];
    if (free.status !== 'ok' || restricted.status !== 'ok') throw new Error('a search was stopped as heavy');
    expect(free.paths.map((path) => path.hops)).toEqual([2]);
    expect(restricted.paths.map((path) => path.steps.map((step) => step.to.stableId))).toEqual([['q3', 'q4', 'q2']]);
    expect(restricted.nodes.map((found) => found.ref.stableId).sort()).toEqual(['q1', 'q2', 'q3', 'q4']);
  }, READS_LIMIT_MS);

  it('are planned with every read by an index that the statements of today have, and no scan they have not', async () => {
    const restricted = restrictedAllowlist();
    const { hidden: _hidden, ...today } = restricted;
    const worse: object[] = [];
    let seeking = 0;
    for (const { id, name, params } of cases) {
      const [got, wanted] = [await accessOf(session(), id, params, restricted), await accessOf(session(), id, params, today)];
      const lost = missingFrom(got.seeks, wanted.seeks);
      const added = missingFrom(wanted.scans, got.scans);
      if (lost.length > 0 || added.length > 0) worse.push({ name, lost, added });
      if (wanted.seeks.length > 0) seeking += 1;
    }
    process.stderr.write(`index plans: ${cases.length} cases, ${seeking} that read by an index, ${worse.length} planned worse for the restricted person\n`);
    expect(worse).toEqual([]);
    expect(seeking).toBeGreaterThan(0);
  }, READS_LIMIT_MS);

  it('keep a derived pair only when every support of it can be seen, below, at and past the cap, whatever the order the server finds them in', async () => {
    await seedSupports((cypher, parameters) => session().run(cypher, parameters));
    const restricted = restrictedAllowlist();
    const { hidden: _hidden, ...today } = restricted;
    const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'person', stableId });
    const rules = [
      { ruleId: 'through-item', ends: Object.fromEntries(Object.entries(THROUGH_ITEM).map(([end, kinds]) => [end, { hidden: kinds.includes('h'), tuples: kinds.filter((kind) => kind === '.' || kind === '-').length }])) },
      { ruleId: 'through-vault', ends: Object.fromEntries(Object.entries(THROUGH_VAULT).map(([end, tuples]) => [end, { hidden: tuples.some((tuple) => tuple.includes('h')), tuples: tuples.length }])) },
    ];
    for (const limit of [1, 2, 25]) {
      for (const { ruleId, ends } of rules) {
        const established = Object.entries(ends).filter(([, pair]) => !pair.hidden && pair.tuples <= limit);
        for (const [end, pair] of Object.entries(ends)) {
          const paths = pathsOfRows(await recordsOf(session(), 'derived-edge-support', { ruleId, ends: [ref('da'), ref(end)] }, restricted, limit));
          expect(paths.length, `${ruleId} ${end} at ${limit}`).toBe(pair.hidden || pair.tuples > limit ? 0 : pair.tuples);
          expect(paths.flatMap((path) => path.nodes).filter((found) => found.labels.includes(HIDDEN_LABEL))).toEqual([]);
        }
        const listed = pathsOfRows(await recordsOf(session(), 'derived-rule-run', { entityType: 'person', stableId: 'da', ruleId }, restricted, limit));
        // the ends that are left out take no place: as many as the limit and one more are read of the established ones alone
        expect(listed.length, `${ruleId} at ${limit}`).toBe(Math.min(established.length, limit + 1));
        expect(established.map(([end]) => end)).toEqual(expect.arrayContaining(listed.map((path) => path.end)));
        expect(new Set(listed.map((path) => path.end)).size).toBe(listed.length);
        expect(listed.flatMap((path) => path.nodes).filter((found) => found.labels.includes(HIDDEN_LABEL))).toEqual([]);
      }
    }
    // without the check the same graph shows the pairs, so the equal answers above are the check's
    for (const { ruleId, ends } of rules) {
      const unguarded = pathsOfRows(await recordsOf(session(), 'derived-rule-run', { entityType: 'person', stableId: 'da', ruleId }, today, 25));
      expect(unguarded.map((path) => path.end).sort()).toEqual(Object.keys(ends).sort());
    }
    await session().run('MATCH (n) WHERE n.derivedCase DETACH DELETE n');
  }, READS_LIMIT_MS);

  it('answer the two derived routes of a restricted person with only the pairs whose every support can be seen, and a count that claims no more', async () => {
    const query: Run = (cypher, parameters) => session().run(cypher, parameters);
    for (const index of DERIVED_CASE_INDEXES) await query(index);
    await seedSupports(query);
    await query('CALL db.awaitIndexes(120)');
    const open = async (opening: Opening) => {
      const { source, policy, declaredTypesOf } = derivedCaseSetup(opening);
      const mapping = hiddenMapping({ uri, database: 'neo4j', auth: { kind: 'basic', username_env: LOGIN.user, password_env: LOGIN.password }, ...source });
      const logger = createLogger({ write: () => undefined });
      const seams = { ...communitySeams(), policy };
      const executor = createNeo4jExecutor({ sources: mapping.sources, env: { [LOGIN.user]: 'neo4j', [LOGIN.password]: password }, logger });
      const parts = assembleGate({ mapping, seams, executor, logger, clock: () => Date.now(), declaredTypesOf, referenceKeys: TEST_REFERENCE_KEYS });
      const app = await buildApp({ webRoot, logger, store: memoryAppStore(), mapping, declaredTypesOf, gate: parts.gate, indexes: parts.indexes, catalog: parts.catalog, seams, referenceKeys: TEST_REFERENCE_KEYS });
      return { app, close: async () => (await app.close(), await executor.close()) };
    };
    await expectRestrictedRoutes(query, open, 'demo');
    await query('MATCH (n) WHERE n.derivedCase DETACH DELETE n');
  }, READS_LIMIT_MS);

  it('answer for every case of the register, on the first page and after it, what the statements of today answer once the hidden records are gone', async () => {
    const restricted = restrictedAllowlist();
    const { hidden: _hidden, ...today } = restricted;
    const shown = new Map<string, readonly string[]>();
    const unguarded = new Map<string, readonly string[]>();
    const later = new Map<string, { readonly position: CursorPosition; readonly shown: readonly string[]; readonly unguarded: readonly string[] }>();
    const compared = cases.filter(({ id }) => !DERIVED.has(id));
    for (const { id, name, params } of compared) {
      shown.set(name, await rowsOf(session(), id, params, restricted));
      unguarded.set(name, await rowsOf(session(), id, params, today));
      const position = await positionAfterOne(session(), id, params, restricted);
      if (position !== undefined) later.set(name, { position, shown: await rowsOf(session(), id, params, restricted, LIMIT, position), unguarded: await rowsOf(session(), id, params, today, LIMIT, position) });
    }
    await session().run(`MATCH (n:\`${HIDDEN_LABEL}\`) DETACH DELETE n`);
    const empty: string[] = [];
    const unmoved: string[] = [];
    const movedLater = new Set<string>();
    for (const { id, name, params } of compared) {
      const without = await rowsOf(session(), id, params, today);
      expect(shown.get(name), name).toEqual(without);
      if (without.length === 0) empty.push(name);
      if (JSON.stringify(unguarded.get(name)) === JSON.stringify(without)) unmoved.push(name);
      const page = later.get(name);
      if (page === undefined) continue;
      expect(await positionAfterOne(session(), id, params, today), name).toEqual(page.position);
      const next = await rowsOf(session(), id, params, today, LIMIT, page.position);
      expect(page.shown, `${name}, the page after the first row`).toEqual(next);
      if (next.length > 0 && JSON.stringify(page.unguarded) !== JSON.stringify(next)) movedLater.add(id);
    }
    const paged = [...new Set(cases.filter(({ id }) => templateOf(id).paged && templateOf(id).nextPosition !== undefined).map(({ id }) => id))];
    process.stderr.write(`hidden reads: ${compared.length} cases, ${empty.length} with no row, ${unmoved.length} that the hidden records did not move; ${later.size} later pages, ${movedLater.size} of ${paged.length} paged templates with a later page the hidden records moved\n`);
    // each case reads something, and the hidden records would have changed it: without both, equal answers would prove nothing
    expect({ empty, unmoved }).toEqual({ empty: [], unmoved: [] });
    expect(paged.filter((id) => !movedLater.has(id))).toEqual([]);
  }, READS_LIMIT_MS);

  it('answer the same with and without the relationships of a type that is hidden on its own', async () => {
    const byType = restrictedAllowlist({ entityTypes: [], relationshipTypes: [HIDDEN_RELATIONSHIP] });
    const { hidden: _hidden, ...today } = restrictedAllowlist();
    const before: (readonly [readonly string[], readonly string[]])[] = [];
    for (const [id, params] of RELATIONSHIP_ONLY_CASES) before.push([await rowsOf(session(), id, params, byType), await rowsOf(session(), id, params, today)]);
    await session().run(`MATCH ()-[r:\`${HIDDEN_RELATIONSHIP}\`]->() DELETE r`);
    for (const [index, [id, params]] of RELATIONSHIP_ONLY_CASES.entries()) {
      expect(await rowsOf(session(), id, params, byType), id).toEqual(before[index]?.[0]);
      expect(before[index]?.[0].length, id).toBeGreaterThan(0);
      expect(await rowsOf(session(), id, params, today), id).not.toEqual(before[index]?.[1]);
    }
  }, READS_LIMIT_MS);
});
