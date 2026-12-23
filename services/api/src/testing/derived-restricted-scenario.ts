import { derivedEdgeDetailSchema, derivedNeighborsResponseSchema, edgeRefSegmentOf, type DerivedNeighborsResponse } from '@neburyx/contracts';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { LOCAL_IDENTITY } from './app-store.js';
import { restrictingPolicy, type Hidden } from './hidden-types-fixtures.js';
import type { Json } from './mapping.js';

/** The label of the type the person of these cases may not see. */
const UNSEEN = 'Secret';

/** The mapping members of the cases: two derived rules, one through an item (with a stop list) and one through an item and a vault. */
const DERIVED_CASE_MAPPING: Json = {
  entities: [
    { type: 'person', label: 'Person', stable_id: 'id' },
    { type: 'item', label: 'Item', stable_id: 'id' },
    { type: 'vault', label: 'Vault', stable_id: 'id' },
    { type: 'secret', label: UNSEEN, stable_id: 'id' },
  ],
  relationships: [
    { type: 'OWNS', from: 'person', to: 'item', stable_id: 'ownId' },
    { type: 'KEPT_IN', from: 'item', to: 'vault' },
    { type: 'OPENS', from: 'person', to: 'vault' },
    { type: 'HOLDS', from: 'person', to: 'secret' },
  ],
  derived: [
    { id: 'through-item', from: 'person', to: 'person', via: ['OWNS', 'item', 'OWNS'], rule_version: 1, stop_list_property: 'shared' },
    { id: 'through-vault', from: 'person', to: 'person', via: ['OWNS', 'item', 'KEPT_IN', 'vault', 'OPENS'], rule_version: 1 },
  ],
  patterns: [],
  style_rules: [],
  demo_case: undefined,
};

const DERIVED_CASE_DECLARED: DeclaredTypesOf = () => ({ entityTypes: new Set(['person', 'item', 'vault', 'secret']), relationshipTypes: new Set(['OWNS', 'KEPT_IN', 'OPENS', 'HOLDS']) });

/** The indexes the reads of the cases seek by. */
export const DERIVED_CASE_INDEXES: readonly string[] = ['Person', 'Item', 'Vault', UNSEEN].map((label) => `CREATE RANGE INDEX IF NOT EXISTS FOR (n:\`${label}\`) ON (n.id)`);

/**
 * The supports of each pair, from the anchor `da` to the end named: through an item, and through an item and a vault. `.` stands for a middle that can be seen, `h` for one that also has the hidden label, `s`
 * for a stop-listed one with the hidden label, and `-` for one with no stable ID, which the mapping cannot describe. The ends that must be left out are made first.
 */
export const THROUGH_ITEM: Readonly<Record<string, readonly string[]>> = { e1h: ['h', '.'], e2h: ['.', 'h'], e3over: ['.', '.', '.'], e4one: ['.'], e5two: ['.', '.'], e6aggregate: ['.'], e6stored: ['.'], e7stopped: ['.', 's'], e8gap: ['.', '-'], e9lost: ['-'] };
export const THROUGH_VAULT: Readonly<Record<string, readonly (readonly [item: string, vault: string])[]>> = { f1second: [['.', '.'], ['.', 'h']], f2first: [['h', '.'], ['.', '.']], f3over: [['.', '.'], ['.', '.'], ['.', '.']], f4one: [['.', '.']], f5two: [['.', '.'], ['.', '.']] };

export type Run = (cypher: string, parameters?: Record<string, unknown>) => Promise<unknown>;

const secret = (kind: string): string => (kind === '.' || kind === '-' ? '' : `:\`${UNSEEN}\``);

async function person(run: Run, id: string, labels = ''): Promise<void> {
  await run(`CREATE (:Person${labels} {id: $id, derivedCase: true})`, { id });
}

/** A support of one pair through an item of its own, with `owns` relationships from each end, each with a relationship ID of its own when `stored`. */
async function itemSupport(run: Run, from: string, to: string, kind: string, item: string, owns = 1, stored = false): Promise<void> {
  const id = kind === '-' ? '' : 'id: $item, ';
  await run(`MATCH (a:Person {id: $from}), (b:Person {id: $to}) CREATE (:Item${secret(kind)} {${id}key: $item, shared: $stopped, derivedCase: true})`, { from, to, item, stopped: kind === 's' });
  for (let index = 0; index < owns; index += 1) {
    const [first, second] = stored ? [' {ownId: $first}', ' {ownId: $second}'] : ['', ''];
    await run(`MATCH (a:Person {id: $from}), (b:Person {id: $to}), (m:Item {key: $item}) CREATE (a)-[:OWNS${first}]->(m)<-[:OWNS${second}]-(b)`, { from, to, item, first: `${item}-${index}-from`, second: `${item}-${index}-to` });
  }
}

/** The graph of the pairs from `da`. */
export async function seedSupports(run: Run): Promise<void> {
  await person(run, 'da');
  for (const [end, kinds] of Object.entries(THROUGH_ITEM)) {
    await person(run, end);
    for (const [index, kind] of kinds.entries()) await itemSupport(run, 'da', end, kind, `${end}-${index}`, end.startsWith('e6') ? 3 : 1, end === 'e6stored');
  }
  for (const [end, supports] of Object.entries(THROUGH_VAULT)) {
    await person(run, end);
    for (const [index, [item, vault]] of supports.entries()) {
      await run(`MATCH (a:Person {id: 'da'}), (b:Person {id: $end}) CREATE (a)-[:OWNS]->(:Item${secret(item)} {id: $id, derivedCase: true})-[:KEPT_IN]->(:Vault${secret(vault)} {id: $id, derivedCase: true})<-[:OPENS]-(b)`, { end, id: `${end}-${index}` });
    }
  }
}

/** What only the routes need: a hidden end, two ends with one stable ID, a supporting relationship two pairs share, and anchors of their own for the caps. */
async function seedRouteCases(run: Run): Promise<void> {
  await person(run, 'hx', `:\`${UNSEEN}\``);
  await itemSupport(run, 'da', 'hx', '.', 'hx-0');
  // two ends of one stable ID, once with the hidden support on the first made and once on the second
  for (const [id, kinds] of [['dup', ['h', '.']], ['dup2', ['.', 'h']]] as const) {
    await person(run, id);
    await itemSupport(run, 'da', id, kinds[0], `${id}-first`);
    await run('MATCH (b:Person {id: $id}) SET b.id = $other', { id, other: `${id}-other` });
    await person(run, id);
    await itemSupport(run, 'da', id, kinds[1], `${id}-second`);
    await run('MATCH (b:Person {id: $other}) SET b.id = $id', { id, other: `${id}-other` });
  }
  await person(run, 'k1');
  await person(run, 'k2');
  await run("CREATE (:Item {id: 'sh', derivedCase: true})");
  await run("MATCH (a:Person {id: 'da'}), (m:Item {id: 'sh'}) CREATE (a)-[:OWNS {ownId: 'sh-da'}]->(m)");
  await run("MATCH (b:Person) WHERE b.id IN ['k1', 'k2'] MATCH (m:Item {id: 'sh'}) CREATE (b)-[:OWNS {ownId: 'sh-' + b.id}]->(m)");
  await itemSupport(run, 'da', 'k2', 'h', 'k2-own');
  for (const [anchor, ends] of [['db', { g1h: ['h'], g2h: ['h'], g3: ['.'] }], ['dc', { h1h: ['h'], h2h: ['.', 'h'], h3: ['.'], h4: ['.', '.'] }]] as const) {
    await person(run, anchor);
    for (const [end, kinds] of Object.entries(ends)) {
      await person(run, end);
      for (const [index, kind] of kinds.entries()) await itemSupport(run, anchor, end, kind, `${end}-${index}`);
    }
  }
}

export interface Opened {
  readonly app: FastifyInstance;
  close(): Promise<void>;
}

export interface Opening {
  readonly hidden: Hidden;
  readonly maxPage?: number;
}

/** The members of the source of one application of the cases, and the policy and declared types it reads them under. */
export const derivedCaseSetup = ({ hidden, maxPage }: Opening) => ({
  source: { ...DERIVED_CASE_MAPPING, ...(maxPage === undefined ? {} : { budgets: { max_page: maxPage } }) },
  policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }),
  declaredTypesOf: DERIVED_CASE_DECLARED,
});

const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'person', stableId });

/** The two derived routes of one application. */
function routes(app: FastifyInstance, sourceId: string) {
  const end = (stableId: string) => ({ ...ref(stableId), sourceId });
  return {
    async neighbors(anchor: string, ruleId = 'through-item') {
      const response = await app.inject({ method: 'POST', url: '/v1/graph/derived-neighbors', payload: { sourceId, ref: { entityType: 'person', stableId: anchor } } });
      expect(response.statusCode, response.body).toBe(200);
      const answer: DerivedNeighborsResponse = derivedNeighborsResponseSchema.parse(response.json());
      const result = answer.results.find((entry) => entry.ruleId === ruleId);
      if (result === undefined) throw new Error(`no result of ${ruleId}`);
      const ends = result.edges.flatMap((edge) => (edge.semantics === 'derived' ? [edge.to.stableId] : [])).sort();
      return { ...result, ends, body: response.body };
    },
    async evidence(anchor: string, to: string, ruleId = 'through-item') {
      const response = await app.inject({ method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf({ sourceId, derived: { ruleId, from: end(anchor), to: end(to) } }))}` });
      const shown = response.statusCode === 200 ? derivedEdgeDetailSchema.parse(response.json()).supports : undefined;
      return { status: response.statusCode, count: shown?.count, supports: shown?.groups.flatMap((group) => group.supports) ?? [], body: response.body.replace(/"traceId":"[^"]*"/, '') };
    },
  };
}

/** Every route answer as one text, whatever order the source gave its rows in. */
const settled = (result: { readonly count: unknown; readonly nodes: readonly unknown[]; readonly edges: readonly unknown[]; readonly warnings: readonly string[] }): string =>
  JSON.stringify([result.count, result.nodes.map((node) => JSON.stringify(node)).sort(), result.edges.map((edge) => JSON.stringify(edge)).sort(), [...result.warnings].sort()]);

/**
 * The two derived routes of the application over a real server, for the person a type is hidden from: what is listed, what the evidence route answers and what the count claims. `open` gives an application
 * over the seeded graph for one restriction and `max_page`.
 */
export async function expectRestrictedRoutes(run: Run, open: (opening: Opening) => Promise<Opened>, sourceId: string): Promise<void> {
  await seedRouteCases(run);
  const opened: Opened[] = [];
  const at = async (opening: Opening) => {
    const made = await open(opening);
    opened.push(made);
    return routes(made.app, sourceId);
  };
  try {
    await judge(run, at);
  } finally {
    // every application that was opened is closed, whatever failed
    await Promise.all(opened.map((made) => made.close()));
  }
}

async function judge(run: Run, at: (opening: Opening) => Promise<ReturnType<typeof routes>>): Promise<void> {
  const lowerBound = (value: number) => ({ value, quality: 'lowerBound', scope: 'derived:neighbors' });
  const counted = (value: number, quality: 'exact' | 'lowerBound') => expect.objectContaining({ value, quality }) as unknown;

  const secretHidden = await at({ hidden: { entityTypes: ['secret'] } });
  const listed = await secretHidden.neighbors('da');
  const sure = ['e3over', 'e4one', 'e5two', 'e6aggregate', 'e6stored', 'e7stopped', 'k1'];
  expect(listed.ends).toEqual(expect.arrayContaining(sure));
  // the listed path of `e8gap` is one of its two tuples, which the source chooses; the duplicates are judged below
  expect(listed.ends.filter((end) => !sure.includes(end) && end !== 'e8gap' && !end.startsWith('dup'))).toEqual([]);
  expect(listed.count).toEqual(lowerBound(listed.ends.length));
  // the relationship the anchor shares with a pair that is left out stays for the pair that is listed
  expect(listed.body).toContain('sh-da');
  expect(listed.body).not.toContain(UNSEEN);
  const nothing = await secretHidden.evidence('da', 'nobody');
  expect(nothing.status).toBe(404);
  for (const end of ['e1h', 'e2h', 'e9lost', 'hx', 'k2']) expect(await secretHidden.evidence('da', end), end).toEqual(nothing);
  const counts = { e3over: counted(3, 'exact'), e4one: counted(1, 'exact'), e5two: counted(2, 'exact'), e6aggregate: counted(1, 'exact'), e6stored: counted(1, 'exact'), e7stopped: counted(1, 'exact'), e8gap: counted(1, 'lowerBound'), k1: counted(1, 'exact') };
  for (const [end, count] of Object.entries(counts)) expect((await secretHidden.evidence('da', end)).count, end).toEqual(count);
  // parallel relationships are one support, shown once on each side: all stored ones with their records, all others as aggregates that list none
  const parallel = async (end: string) => (await secretHidden.evidence('da', end)).supports.map((support) => support.evidence.status);
  expect(await parallel('e6aggregate')).toEqual(['no-stable-id', 'no-stable-id']);
  const stored = await parallel('e6stored');
  expect(stored).toHaveLength(2);
  expect(stored).not.toContain('no-stable-id');
  for (const end of ['dup', 'dup2']) expect((await secretHidden.evidence('da', end)).status === 200, `${end} is listed exactly when its evidence is shown`).toBe(listed.ends.includes(end));
  const vault = await secretHidden.neighbors('da', 'through-vault');
  expect(vault.ends).toEqual(['f3over', 'f4one', 'f5two']);
  expect(vault.count).toEqual(lowerBound(3));
  for (const end of ['f1second', 'f2first']) expect(await secretHidden.evidence('da', end, 'through-vault'), end).toEqual(nothing);

  const one = await at({ hidden: { entityTypes: ['secret'] }, maxPage: 1 });
  expect((await one.neighbors('db')).ends).toEqual(['g3']);
  expect((await one.neighbors('dc')).ends).toHaveLength(1);
  const two = await at({ hidden: { entityTypes: ['secret'] }, maxPage: 2 });
  const before = await two.neighbors('dc');
  expect(before.ends).toEqual(['h3', 'h4']);
  expect(before.count).toEqual(lowerBound(2));
  // at the cap the pair is shown, one past it it is not
  expect((await two.evidence('da', 'e5two')).count).toEqual(counted(2, 'exact'));
  expect(await two.evidence('da', 'e3over')).toEqual(nothing);

  // another graph in what is left out, and the same ends shown: the whole answer is the same
  await itemSupport(run, 'dc', 'h1h', 'h', 'h1h-more');
  await person(run, 'h5h');
  await itemSupport(run, 'dc', 'h5h', 'h', 'h5h-0');
  await person(run, 'h6over');
  for (let index = 0; index < 3; index += 1) await itemSupport(run, 'dc', 'h6over', '.', `h6over-${index}`);
  expect(settled(await two.neighbors('dc'))).toBe(settled(before));

  const typeHidden = await at({ hidden: { relationshipTypes: ['HOLDS'] }, maxPage: 2 });
  expect((await typeHidden.evidence('da', 'e1h')).status).toBe(200);
  expect(await typeHidden.evidence('da', 'e3over')).toEqual(await typeHidden.evidence('da', 'nobody'));
  expect((await typeHidden.neighbors('da')).count.quality).toBe('lowerBound');

  const free = await at({ hidden: {} });
  // a middle of two mapped labels is left out for them too, so each of these is shown from its other tuple
  for (const end of ['e1h', 'e2h', 'k2']) expect((await free.evidence('da', end)).status, end).toBe(200);
}
