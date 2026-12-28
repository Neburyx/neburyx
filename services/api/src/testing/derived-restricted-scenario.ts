import { derivedEdgeDetailSchema, derivedNeighborsResponseSchema, edgeRefSegmentOf, investigationResponseSchema, openInvestigationResponseSchema, type DerivedNeighborsResponse } from '@neburyx/contracts';
import type { FastifyInstance } from 'fastify';
import { expect } from 'vitest';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { LOCAL_IDENTITY, memoryAppStore, type MemoryAppStore } from './app-store.js';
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
 * The supports of each pair, from the anchor `da` to the end named: through an item, and through an item and a vault. `.` stands for a middle that can be seen, `h` for one that also has the hidden label, `v` for
 * a stop-listed one, `s` for a stop-listed one with the hidden label, and `-` for one with no stable ID, which the mapping cannot describe. Supports through hidden middles are made first.
 */
export const THROUGH_ITEM: Readonly<Record<string, readonly string[]>> = { e0none: ['h'], e1h: ['h', '.'], e2h: ['.', 'h'], e3over: ['.', '.', '.'], e4one: ['.'], e5two: ['.', '.'], e6aggregate: ['.'], e6stored: ['.'], e7stopped: ['.', 's'], e8gap: ['.', '-'], e9lost: ['-'] };
export const THROUGH_VAULT: Readonly<Record<string, readonly (readonly [item: string, vault: string])[]>> = { f0none: [['.', 'h']], f1second: [['.', '.'], ['.', 'h']], f2first: [['h', '.'], ['.', '.']], f3over: [['.', '.'], ['.', '.'], ['.', '.']], f4one: [['.', '.']], f5two: [['.', '.'], ['.', '.']] };

export type Run = (cypher: string, parameters?: Record<string, unknown>) => Promise<unknown>;

const secret = (kind: string): string => (kind === 'h' || kind === 's' ? `:\`${UNSEEN}\`` : '');

async function person(run: Run, id: string, labels = ''): Promise<void> {
  await run(`CREATE (:Person${labels} {id: $id, derivedCase: true})`, { id });
}

/** A support of one pair through an item of its own, with `owns` relationships from each end, each with a relationship ID of its own when `stored`. */
async function itemSupport(run: Run, from: string, to: string, kind: string, item: string, owns = 1, stored = false): Promise<void> {
  const id = kind === '-' ? '' : 'id: $item, ';
  await run(`MATCH (a:Person {id: $from}), (b:Person {id: $to}) CREATE (:Item${secret(kind)} {${id}key: $item, shared: $stopped, derivedCase: true})`, { from, to, item, stopped: kind === 's' || kind === 'v' });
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

/**
 * The pairs from `pa`, each with at most one chain that can be seen, through single relationships, so what a person is answered of them is the same whatever order the source reads in. `w0` is linked to nothing, `wx`
 * is a hidden end. The other anchors are for the caps: `pc` has as many ends that can be seen as a `max_page` of 2, `pd` one more, `ph` only ends that cannot, `pn` none; `pu` has more chains that can be seen and
 * cannot be described than that cap, beside a hidden one that could be.
 */
async function seedPaired(run: Run): Promise<void> {
  const pairs: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>> = {
    pa: { w0: [], w1: ['h', '.'], w2: ['h'], w3: ['.'], w4: ['.', 'v'], w5: ['v'], w6: ['s', '.'], w9: ['h', '-'], w10: ['-'] },
    pc: { ch1: ['h'], ch2: ['h'], cq: ['h', 'h', '.', '.'], cr: ['.'] },
    pd: { dh: ['h'], d1: ['.'], d2: ['.'], d3: ['.'] },
    ph: { ph1: ['h'], ph2: ['h'] },
    pn: {},
    pu: { uu: ['h', '-', '-', '-'] },
  };
  for (const [anchor, ends] of Object.entries(pairs)) {
    await person(run, anchor);
    for (const [end, kinds] of Object.entries(ends)) {
      await person(run, end);
      for (const [index, kind] of kinds.entries()) await itemSupport(run, anchor, end, kind, `${end}-${index}`);
    }
  }
  for (const [end, supports] of [['r1', [['.', 'h'], ['.', '.']]], ['r2', [['h', '.']]]] as const) {
    await person(run, end);
    for (const [index, [item, vault]] of supports.entries()) {
      await run(`MATCH (a:Person {id: 'pa'}), (b:Person {id: $end}) CREATE (a)-[:OWNS]->(:Item${secret(item)} {id: $id, derivedCase: true})-[:KEPT_IN]->(:Vault${secret(vault)} {id: $id, derivedCase: true})<-[:OPENS]-(b)`, { end, id: `${end}-${index}` });
    }
  }
  await person(run, 'wx', `:\`${UNSEEN}\``);
  await itemSupport(run, 'pa', 'wx', '.', 'wx-0');
}

/** Hidden records with the stable IDs of the anchor `pa` and of an end of it, linked to each other: made once a person nothing is hidden from has been asked, for whom which of two such records is read is the source's choice. */
async function seedTwins(run: Run): Promise<void> {
  await run(`CREATE (:Person:\`${UNSEEN}\` {id: 'w3', derivedCase: true})-[:OWNS]->(:Item {id: 'twin', shared: false, derivedCase: true})<-[:OWNS]-(:Person:\`${UNSEEN}\` {id: 'pa', derivedCase: true})`);
}

export interface Opened {
  readonly app: FastifyInstance;
  close(): Promise<void>;
}

export interface Opening {
  readonly hidden: Hidden;
  readonly maxPage?: number;
  readonly store: MemoryAppStore;
}

/** The members of the source of one application of the cases, and the policy and declared types it reads them under. */
export const derivedCaseSetup = ({ hidden, maxPage }: Opening) => ({
  source: { ...DERIVED_CASE_MAPPING, ...(maxPage === undefined ? {} : { budgets: { max_page: maxPage } }) },
  policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: hidden }),
  declaredTypesOf: DERIVED_CASE_DECLARED,
});

const ref = (stableId: string) => ({ sourceId: 'demo', entityType: 'person', stableId });

/** A response as what it holds: every list in one order, so the order the source read in is no difference, and no trace ID. */
function held(body: string): unknown {
  const ordered = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(ordered).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b)));
    if (typeof value !== 'object' || value === null) return value;
    return Object.fromEntries(Object.entries(value).filter(([key]) => key !== 'traceId').sort(([a], [b]) => a.localeCompare(b)).map(([key, inner]) => [key, ordered(inner)]));
  };
  return ordered(JSON.parse(body));
}

/** The two derived routes of one application. */
function routes(app: FastifyInstance, sourceId: string) {
  const end = (stableId: string) => ({ ...ref(stableId), sourceId });
  const listing = async (anchor: string) => {
    const response = await app.inject({ method: 'POST', url: '/v1/graph/derived-neighbors', payload: { sourceId, ref: { entityType: 'person', stableId: anchor } } });
    return { status: response.statusCode, body: held(response.body) };
  };
  const detail = (anchor: string, to: string, ruleId: string) => app.inject({ method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf({ sourceId, derived: { ruleId, from: end(anchor), to: end(to) } }))}` });
  return {
    listing,
    async neighbors(anchor: string, ruleId = 'through-item') {
      const response = await app.inject({ method: 'POST', url: '/v1/graph/derived-neighbors', payload: { sourceId, ref: { entityType: 'person', stableId: anchor } } });
      expect(response.statusCode, response.body).toBe(200);
      const answer: DerivedNeighborsResponse = derivedNeighborsResponseSchema.parse(response.json());
      const result = answer.results.find((entry) => entry.ruleId === ruleId);
      if (result === undefined) throw new Error(`no result of ${ruleId}`);
      const ends = result.edges.flatMap((edge) => (edge.semantics === 'derived' ? [edge.to.stableId] : [])).sort();
      return { ends, count: result.count };
    },
    async evidence(anchor: string, to: string, ruleId = 'through-item') {
      const response = await detail(anchor, to, ruleId);
      return { status: response.statusCode, body: held(response.body) };
    },
    /** The evidence where which chains or paths are taken may be the source's choice: how many are shown, the state of each one's records and what the count claims. */
    async taken(anchor: string, to: string, ruleId = 'through-item') {
      const response = await detail(anchor, to, ruleId);
      const supports = response.statusCode === 200 ? derivedEdgeDetailSchema.parse(response.json()).supports : undefined;
      const shown = supports?.groups.flatMap((group) => group.supports) ?? [];
      return { status: response.statusCode, count: supports?.count, chains: supports?.groups.length ?? 0, records: shown.map((support) => support.evidence.status).sort() };
    },
  };
}

type At = (opening: Omit<Opening, 'store'>) => Promise<{ readonly app: FastifyInstance; readonly asked: ReturnType<typeof routes> }>;

/** Every question whose answer two graphs that differ only in what is hidden give alike, byte for byte: each pair asked about has at most one chain that can be seen, or all of its chains are within the cap. */
async function wholeAnswers(at: At, hidden: Hidden): Promise<Readonly<Record<string, unknown>>> {
  const [{ asked }, { asked: one }, { asked: two }] = [await at({ hidden }), await at({ hidden, maxPage: 1 }), await at({ hidden, maxPage: 2 })];
  const answers: Record<string, unknown> = {};
  for (const anchor of ['pa', 'ph', 'pn', 'hx', 'nobody']) answers[`neighbors ${anchor}`] = await asked.listing(anchor);
  for (const end of ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w9', 'w10', 'wx', 'nobody']) answers[`evidence pa ${end}`] = await asked.evidence('pa', end);
  for (const end of ['r1', 'r2', 'nobody']) answers[`evidence pa ${end} through a vault`] = await asked.evidence('pa', end, 'through-vault');
  for (const anchor of ['db', 'ph']) answers[`neighbors ${anchor} at 1`] = await one.listing(anchor);
  for (const end of ['cq', 'cr', 'ch1']) answers[`evidence pc ${end} at 2`] = await two.evidence('pc', end);
  answers['evidence da e5two at 2'] = await two.evidence('da', 'e5two');
  answers['evidence pu uu at 2'] = await two.evidence('pu', 'uu');
  return answers;
}

/** What two such graphs give alike where the source chooses which chains or ends are read: the ends, the counts and how many chains are shown. */
async function chosenAnswers(at: At, hidden: Hidden): Promise<Readonly<Record<string, unknown>>> {
  const [{ asked }, { asked: two }] = [await at({ hidden }), await at({ hidden, maxPage: 2 })];
  const answers: Record<string, unknown> = {};
  // the listed path of `e8gap` is one of its two chains, one of which the mapping cannot describe
  for (const ruleId of ['through-item', 'through-vault']) {
    const { ends, count } = await asked.neighbors('da', ruleId);
    answers[`neighbors da ${ruleId}`] = { ends: ends.filter((end) => end !== 'e8gap'), quality: count.quality };
  }
  for (const end of [...Object.keys(THROUGH_ITEM), 'hx', 'k1', 'k2', 'dup', 'dup2']) answers[`evidence da ${end}`] = await asked.taken('da', end);
  for (const end of Object.keys(THROUGH_VAULT)) answers[`evidence da ${end} through a vault`] = await asked.taken('da', end, 'through-vault');
  answers['evidence da e3over at 2'] = await two.taken('da', 'e3over');
  // the listed path of `cq` is one of its two chains
  answers['neighbors pc at 2'] = await two.neighbors('pc');
  for (const [anchor, visible] of [['pd', ['d1', 'd2', 'd3']], ['dc', ['h2h', 'h3', 'h4']]] as const) {
    const { ends, count } = await two.neighbors(anchor);
    expect(visible, `the ends listed of ${anchor}`).toEqual(expect.arrayContaining(ends));
    answers[`neighbors ${anchor} at 2`] = { ends: ends.length, count };
  }
  return answers;
}

/** What is asked of `pa` where the hidden records can be read: its pairs hold few enough chains that all are read, though which of two is the listed path may differ. */
async function settledAnswers(at: At, hidden: Hidden): Promise<Readonly<Record<string, unknown>>> {
  const { asked } = await at({ hidden });
  const answers: Record<string, unknown> = {};
  // whether `w9` is listed hangs on which of its two chains the source takes, one of which the mapping cannot describe
  for (const ruleId of ['through-item', 'through-vault']) {
    const { ends, count } = await asked.neighbors('pa', ruleId);
    answers[`neighbors pa ${ruleId}`] = { ends: ends.filter((end) => end !== 'w9'), quality: count.quality };
  }
  for (const end of ['w0', 'w1', 'w2', 'w3', 'w4', 'w5', 'w6', 'w9', 'w10', 'wx']) answers[`evidence pa ${end}`] = await asked.evidence('pa', end);
  for (const end of ['r1', 'r2']) answers[`evidence pa ${end} through a vault`] = await asked.evidence('pa', end, 'through-vault');
  return answers;
}

/** What the person the type is hidden from is answered, stated on its own: two graphs could agree on a wrong answer. */
async function expectAnswered(at: At, hidden: Hidden): Promise<void> {
  const [{ asked }, { asked: two }] = [await at({ hidden }), await at({ hidden, maxPage: 2 })];
  expect((await asked.neighbors('pa')).ends).toEqual(['w1', 'w3', 'w4', 'w6']);
  expect((await asked.neighbors('pa', 'through-vault')).ends).toEqual(['r1']);
  expect(await asked.taken('pa', 'w1')).toMatchObject({ status: 200, chains: 1, count: { value: 1, quality: 'exact' } });
  const unlinked = await asked.evidence('pa', 'w0');
  expect(unlinked.status).toBe(404);
  expect(await asked.evidence('pa', 'w2')).toEqual(unlinked);
  expect(await asked.evidence('pa', 'r2', 'through-vault')).toEqual(await asked.evidence('pa', 'w0', 'through-vault'));
  expect(await asked.listing('hx')).toEqual(await asked.listing('nobody'));
  expect(await asked.neighbors('ph')).toEqual({ ends: [], count: { value: 0, quality: 'exact', scope: 'derived:neighbors' } });
  for (const anchor of ['pd', 'dc']) {
    const { ends, count } = await two.neighbors(anchor);
    expect([new Set(ends).size, count], anchor).toEqual([2, { value: 2, quality: 'lowerBound', scope: 'derived:neighbors' }]);
  }
  expect(await two.taken('da', 'e3over')).toMatchObject({ status: 200, chains: 2, count: { value: 2, quality: 'lowerBound' } });
  expect(await two.taken('pc', 'cq')).toMatchObject({ status: 200, chains: 2, count: { value: 2, quality: 'exact' } });
  expect((await two.evidence('pu', 'uu')).status).toBe(404);
  // parallel relationships are one support, shown once on each side: all stored ones with their records, all others as aggregates that list none
  expect((await asked.taken('da', 'e6aggregate')).records).toEqual(['no-stable-id', 'no-stable-id']);
  const stored = (await asked.taken('da', 'e6stored')).records;
  expect(stored).toHaveLength(2);
  expect(stored).not.toContain('no-stable-id');
}

/** The derived links the saved investigation of `pa` holds: never linked, with one hidden chain beside a visible one, with hidden chains only, with none hidden, to a hidden end, and through a vault. */
const SAVED_LINKS = [['w0', 'through-item'], ['w1', 'through-item'], ['w2', 'through-item'], ['w3', 'through-item'], ['wx', 'through-item'], ['r1', 'through-vault'], ['r2', 'through-vault']] as const;

/** An investigation of `pa` that holds those links, saved by a person nothing is hidden from. */
async function saveLinks(app: FastifyInstance, sourceId: string): Promise<string> {
  const opened = await app.inject({ method: 'POST', url: '/v1/investigations', payload: { sourceId, entity: { ...ref('pa'), sourceId } } });
  const { investigation, basis } = openInvestigationResponseSchema.parse(opened.json());
  const entry = (id: string) => ({ t: 'person', id });
  const nodes = ['pa', ...SAVED_LINKS.map(([end]) => end)].map(entry);
  const edges = SAVED_LINKS.map(([end, ruleId]) => ({ t: ruleId, from: entry('pa'), to: entry(end), ruleId }));
  const payload = {
    basis,
    notes: null,
    layout: { schemaVersion: 1, layout: 'force', nodes: nodes.map((node) => ({ ...node, pinned: false, hidden: false, groupId: null })), edges: edges.map((edge) => ({ ...edge, hidden: false })), groups: [] },
    queryContext: { schemaVersion: 1, loaded: { nodes, edges }, expansions: [], filters: { entityTypes: [], relTypes: [], time: null, properties: [] } },
  };
  const saved = await app.inject({ method: 'PUT', url: `/v1/investigations/${investigation.id}/draft`, headers: { 'if-match': '"1"' }, payload });
  expect(saved.statusCode, saved.body).toBe(200);
  return investigation.id;
}

async function reopened(app: FastifyInstance, id: string) {
  const response = await app.inject({ method: 'GET', url: `/v1/investigations/${id}` });
  expect(response.statusCode, response.body).toBe(200);
  const { draft } = investigationResponseSchema.parse(response.json());
  const links = draft.layout.edges.map((edge) => `${edge.to.id} ${edge.ruleId ?? ''}`).sort();
  return { links, body: held(response.body) };
}

/**
 * The derived routes of the application over a real server, and a saved investigation that holds derived links, for a person a type is hidden from, against the same graph with the hidden nodes removed, asked by a
 * person nothing is hidden from. `open` gives an application over the seeded graph for one restriction, `max_page` and store.
 */
export async function expectRestrictedRoutes(run: Run, open: (opening: Opening) => Promise<Opened>, sourceId: string): Promise<void> {
  await seedRouteCases(run);
  await seedPaired(run);
  const store = memoryAppStore();
  const opened: Opened[] = [];
  const at: At = async (opening) => {
    const made = await open({ ...opening, store });
    opened.push(made);
    return { app: made.app, asked: routes(made.app, sourceId) };
  };
  try {
    await compare(run, at, sourceId);
  } finally {
    // every application that was opened is closed, whatever failed
    await Promise.all(opened.map((made) => made.close()));
  }
}

async function compare(run: Run, at: At, sourceId: string): Promise<void> {
  const restricted: Hidden = { entityTypes: ['secret'] };
  const everyone = await at({ hidden: {} });
  const id = await saveLinks(everyone.app, sourceId);
  // the records the comparison is about are in the graph
  expect((await everyone.asked.neighbors('pa')).ends).toEqual(expect.arrayContaining(['w2', 'wx']));
  // a hidden relationship type the rules do not go through changes nothing
  expect(await settledAnswers(at, { relationshipTypes: ['HOLDS'] })).toEqual(await settledAnswers(at, {}));

  await seedTwins(run);
  await expectAnswered(at, restricted);
  const saved = await reopened((await at({ hidden: restricted })).app, id);
  expect(saved.links).toEqual(['r1 through-vault', 'w1 through-item', 'w3 through-item']);
  const whole = await wholeAnswers(at, restricted);
  const chosen = await chosenAnswers(at, restricted);
  expect(JSON.stringify([whole, saved.body])).not.toContain(UNSEEN);

  await run(`MATCH (n:\`${UNSEEN}\`) WHERE n.derivedCase DETACH DELETE n`);
  expect(await wholeAnswers(at, {})).toEqual(whole);
  expect(await chosenAnswers(at, {})).toEqual(chosen);
  // only what is opened for a person something is hidden from is read again, so the stored links are checked for that person on both graphs
  expect((await reopened((await at({ hidden: restricted })).app, id)).body).toEqual(saved.body);
}
