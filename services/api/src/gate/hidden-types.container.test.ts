import { rmSync } from 'node:fs';
import { pathsResponseSchema, type PathsResponse } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import neo4j, { type Plan, type Session } from 'neo4j-driver';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../app.js';
import { declaredTypesIn, type DeclaredTypesOf } from '../identity/source-decision.js';
import { createLogger } from '../logger.js';
import type { MappingModel } from '../mapping/model.js';
import { typeRestrictionsIn } from '../mapping/type-rules.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Seams } from '../seams/seams.js';
import { createNeo4jExecutor } from '../sources/executor.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { DERIVED_CASE_INDEXES, derivedCaseSetup, expectRestrictedRoutes, seedSupports, THROUGH_ITEM, THROUGH_VAULT, type Opening, type Run } from '../testing/derived-restricted-scenario.js';
import { TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { expectEveryCaseAsWithoutHidden, expectHiddenRelationshipTypeAsWithout, HIDDEN_READ_CASES, HIDDEN_READ_INDEXES, LIMIT, recordsOf, seed, statementOf } from '../testing/hidden-read-scenario.js';
import { HIDDEN_LABEL, restrictedAllowlist } from '../testing/hidden-read-register.js';
import { DECLARED, hiddenMapping, restrictingPolicy, type Hidden } from '../testing/hidden-types-fixtures.js';
import { USER_BASED } from '../testing/totp-key.js';
import { startNeo4jContainer, type Neo4jContainer } from '../testing/neo4j-container.js';
import { makeWebRoot } from '../testing/web-root.js';
import { assembleGate } from './assemble.js';
import type { SourceAllowlist } from './types.js';

// Every case of the register against a real server. It starts one Community container from a local image with `docker run`, makes a small graph in it in which hidden records stand beside
// the visible ones, and removes the container again. It is skipped unless NBX_PLAN_IMAGE names an image (for example neo4j:5.26), it never downloads one, and no CI job runs it.
const IMAGE = process.env['NBX_PLAN_IMAGE'];
const START_LIMIT_MS = 240_000;
const READS_LIMIT_MS = 600_000;
const LOGIN = { user: 'HIDDEN_USER', password: 'HIDDEN_PASSWORD' };

// each label is one type's here, so that a path keeps the type of every node it crosses
const PATH_ENTITIES = [
  { type: 'person', label: 'Person', stable_id: 'id', search: ['id'] },
  { type: 'item', label: 'Item', stable_id: 'id', search: ['id'] },
  { type: 'vault', label: 'Vault', stable_id: 'id', search: ['id'] },
];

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

/** Who may read what on the source of one application. */
type Access = (mapping: MappingModel) => { readonly policy: Seams['policy']; readonly declaredTypesOf: DeclaredTypesOf };

const restricted = (hidden: Hidden): Access => () => ({ policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }), declaredTypesOf: DECLARED });

/** The shipped role policy over the rules of `file`, the local person standing in for an investigator. */
const investigatorByRule = (file: MappingModel): Access => (mapping) => {
  const { decidePerson, decideSource } = createRolePolicy({ typeRestrictionsOf: typeRestrictionsIn(file) });
  if (decidePerson === undefined || decideSource === undefined) throw new Error('the role policy decides no person or no source');
  // one stand-in for both decisions, which have to be of the same person
  const asInvestigator = (principal: Parameters<typeof decidePerson>[0]['principal']) => ({ ...principal, role: 'investigator' as const, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] });
  const policy: Seams['policy'] = {
    ...communitySeams().policy,
    decidePerson: ({ principal }) => decidePerson({ principal: asInvestigator(principal) }),
    decideSource: ({ principal, ...asked }) => decideSource({ ...asked, principal: asInvestigator(principal) }),
  };
  return { policy, declaredTypesOf: declaredTypesIn(mapping, Buffer.alloc(32, 1)) };
};

describe.skipIf(IMAGE === undefined)('the statements of a restricted person on a real server', () => {
  let webRoot: string | undefined;
  let server: Neo4jContainer | undefined;
  let open: Session | undefined;
  const session = (): Session => {
    if (open === undefined) throw new Error('there is no session');
    return open;
  };

  beforeAll(async () => {
    webRoot = makeWebRoot();
    server = await startNeo4jContainer(IMAGE ?? '', START_LIMIT_MS);
    open = server.driver.session();
    await seed(open);
    for (const index of HIDDEN_READ_INDEXES) await open.run(index);
    await open.run('CALL db.awaitIndexes(120)');
    const components = await open.run("CALL dbms.components() YIELD versions, edition RETURN versions[0] + ' ' + edition AS version");
    process.stderr.write(`hidden reads on ${String(components.records[0]?.get('version'))}\n`);
  }, 600_000);

  afterAll(async () => {
    try {
      await open?.close();
    } finally {
      try {
        await server?.stop();
      } finally {
        if (webRoot !== undefined) rmSync(webRoot, { recursive: true, force: true });
      }
    }
  });

  /** The longest way through the application: the path route and the gate over the real adapter, for the local person under `access`, on the file with `over`. */
  async function pathsBetween(access: Access, over: Readonly<Record<string, unknown>> = {}): Promise<PathsResponse> {
    if (webRoot === undefined) throw new Error('there is no web root');
    const mapping = hiddenMapping({ uri: server?.uri, database: 'neo4j', auth: { kind: 'basic', username_env: LOGIN.user, password_env: LOGIN.password }, entities: PATH_ENTITIES, ...over });
    const logger = createLogger({ write: () => undefined });
    const { policy, declaredTypesOf } = access(mapping);
    const seams = { ...communitySeams(), policy };
    const executor = createNeo4jExecutor({ sources: mapping.sources, env: { [LOGIN.user]: 'neo4j', [LOGIN.password]: server?.password ?? '' }, logger });
    try {
      const parts = assembleGate({ mapping, seams, executor, logger, clock: () => Date.now(), declaredTypesOf, referenceKeys: TEST_REFERENCE_KEYS });
      const app = await buildApp({ webRoot, logger, store: memoryAppStore(), mapping, declaredTypesOf, gate: parts.gate, indexes: parts.indexes, catalog: parts.catalog, seams, referenceKeys: TEST_REFERENCE_KEYS });
      try {
        const end = (stableId: string) => ({ entityType: 'person', stableId });
        const response = await app.inject({ method: 'POST', url: '/v1/graph/paths', payload: { sourceId: 'demo', from: end('q1'), to: end('q2'), relTypes: ['KNOWS', 'OWNS'], maxHops: 3, limit: LIMIT, direction: 'both' } });
        expect(response.statusCode, response.body).toBe(200);
        return pathsResponseSchema.parse(response.json());
      } finally {
        await app.close();
      }
    } finally {
      await executor.close();
    }
  }

  it('find the longer visible path where the shortest one crosses a hidden record', async () => {
    const [free, narrowed] = [await pathsBetween(restricted({})), await pathsBetween(restricted({ entityTypes: ['vault'] }))];
    if (free.status !== 'ok' || narrowed.status !== 'ok') throw new Error('a search was stopped as heavy');
    expect(free.paths.map((path) => path.hops)).toEqual([2]);
    expect(narrowed.paths.map((path) => path.steps.map((step) => step.to.stableId))).toEqual([['q3', 'q4', 'q2']]);
    expect(narrowed.nodes.map((found) => found.ref.stableId).sort()).toEqual(['q1', 'q2', 'q3', 'q4']);
  }, READS_LIMIT_MS);

  it('find the same path for a role a rule of the mapping file hides the type from, under the shipped role policy', async () => {
    // a rule needs a sign-in mode beside it; the application has neither, so that the local person reaches the route with no record of the rules
    const file = hiddenMapping({ entities: PATH_ENTITIES, hidden_types: { investigator: { entities: ['vault'] } } }, USER_BASED);
    const ruled = await pathsBetween(investigatorByRule(file));
    if (ruled.status !== 'ok') throw new Error('the search was stopped as heavy');
    expect(ruled.paths.map((path) => path.steps.map((step) => step.to.stableId))).toEqual([['q3', 'q4', 'q2']]);
    expect(ruled.nodes.map((found) => found.ref.stableId).sort()).toEqual(['q1', 'q2', 'q3', 'q4']);
  }, READS_LIMIT_MS);

  it('are planned with every read by an index that the statements of today have, and no scan they have not', async () => {
    const restricted = restrictedAllowlist();
    const { hidden: _hidden, ...today } = restricted;
    const worse: object[] = [];
    let seeking = 0;
    for (const { id, name, params } of HIDDEN_READ_CASES) {
      const [got, wanted] = [await accessOf(session(), id, params, restricted), await accessOf(session(), id, params, today)];
      const lost = missingFrom(got.seeks, wanted.seeks);
      const added = missingFrom(wanted.scans, got.scans);
      if (lost.length > 0 || added.length > 0) worse.push({ name, lost, added });
      if (wanted.seeks.length > 0) seeking += 1;
    }
    process.stderr.write(`index plans: ${HIDDEN_READ_CASES.length} cases, ${seeking} that read by an index, ${worse.length} planned worse for the restricted person\n`);
    expect(worse).toEqual([]);
    expect(seeking).toBeGreaterThan(0);
  }, READS_LIMIT_MS);

  it('read a derived pair from the chains that can be seen alone, below, at and past the cap, whatever the order the server finds them in', async () => {
    await seedSupports((cypher, parameters) => session().run(cypher, parameters));
    const restricted = restrictedAllowlist();
    const { hidden: _hidden, ...today } = restricted;
    const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'person', stableId });
    const rules = [
      { ruleId: 'through-item', ends: Object.fromEntries(Object.entries(THROUGH_ITEM).map(([end, kinds]) => [end, kinds.filter((kind) => kind === '.' || kind === '-').length])) },
      { ruleId: 'through-vault', ends: Object.fromEntries(Object.entries(THROUGH_VAULT).map(([end, tuples]) => [end, tuples.filter((tuple) => !tuple.includes('h')).length])) },
    ];
    const supportsOf = async (ruleId: string, end: string, allowlist: SourceAllowlist, limit: number) => pathsOfRows(await recordsOf(session(), 'derived-edge-support', { ruleId, ends: [ref('da'), ref(end)] }, allowlist, limit));
    const endsOfRun = async (ruleId: string, allowlist: SourceAllowlist, limit: number) => pathsOfRows(await recordsOf(session(), 'derived-rule-run', { entityType: 'person', stableId: 'da', ruleId }, allowlist, limit));
    const hiddenIn = (paths: Awaited<ReturnType<typeof supportsOf>>) => paths.flatMap((path) => path.nodes).filter((found) => found.labels.includes(HIDDEN_LABEL));
    for (const limit of [1, 2, 25]) {
      for (const { ruleId, ends } of rules) {
        for (const [end, chains] of Object.entries(ends)) {
          const paths = await supportsOf(ruleId, end, restricted, limit);
          expect(paths.length, `${ruleId} ${end} at ${limit}`).toBe(Math.min(chains, limit + 1));
          expect(hiddenIn(paths)).toEqual([]);
        }
        const seen = Object.keys(ends).filter((end) => (ends[end] ?? 0) > 0);
        const listed = await endsOfRun(ruleId, restricted, limit);
        // an end with no chain that can be seen takes no place: as many as the limit and one more are read of the others alone
        expect(listed.length, `${ruleId} at ${limit}`).toBe(Math.min(seen.length, limit + 1));
        expect(seen).toEqual(expect.arrayContaining(listed.map((path) => path.end)));
        expect(new Set(listed.map((path) => path.end)).size).toBe(listed.length);
        expect(hiddenIn(listed)).toEqual([]);
      }
    }
    // with nothing hidden the same graph gives the other chains and ends, so what is missing above is missing for the label
    for (const { ruleId, ends } of rules) expect((await endsOfRun(ruleId, today, 25)).map((path) => path.end).sort()).toEqual(Object.keys(ends).sort());
    expect(await supportsOf('through-item', 'e1h', today, 25)).toHaveLength(2);
    await session().run('MATCH (n) WHERE n.derivedCase DETACH DELETE n');
  }, READS_LIMIT_MS);

  it('answer the derived routes and a saved derived link of a restricted person as a graph without the hidden records is answered', async () => {
    const query: Run = (cypher, parameters) => session().run(cypher, parameters);
    for (const index of DERIVED_CASE_INDEXES) await query(index);
    await seedSupports(query);
    await query('CALL db.awaitIndexes(120)');
    const open = async (opening: Opening) => {
      if (webRoot === undefined || server === undefined) throw new Error('there is no server');
      const { uri, password } = server;
      const { source, policy, declaredTypesOf } = derivedCaseSetup(opening);
      const mapping = hiddenMapping({ uri, database: 'neo4j', auth: { kind: 'basic', username_env: LOGIN.user, password_env: LOGIN.password }, ...source });
      const logger = createLogger({ write: () => undefined });
      const seams = { ...communitySeams(), policy };
      const executor = createNeo4jExecutor({ sources: mapping.sources, env: { [LOGIN.user]: 'neo4j', [LOGIN.password]: password }, logger });
      const close = () => executor.close();
      try {
        const parts = assembleGate({ mapping, seams, executor, logger, clock: () => Date.now(), declaredTypesOf, referenceKeys: TEST_REFERENCE_KEYS });
        const app = await buildApp({ webRoot, logger, store: opening.store, mapping, declaredTypesOf, gate: parts.gate, indexes: parts.indexes, catalog: parts.catalog, seams, referenceKeys: TEST_REFERENCE_KEYS });
        return {
          app,
          close: async () => {
            try {
              await app.close();
            } finally {
              await close();
            }
          },
        };
      } catch (error) {
        await close();
        throw error;
      }
    };
    await expectRestrictedRoutes(query, open, 'demo');
    await query('MATCH (n) WHERE n.derivedCase DETACH DELETE n');
  }, READS_LIMIT_MS);

  it('answer for every case of the register, on the first page and after it, what the statements of today answer once the hidden records are gone', () => expectEveryCaseAsWithoutHidden(session(), session()), READS_LIMIT_MS);

  it('answer the same with and without the relationships of a type that is hidden on its own', () => expectHiddenRelationshipTypeAsWithout(session(), session()), READS_LIMIT_MS);
});
