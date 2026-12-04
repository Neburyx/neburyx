import type { ExpandFilter, ExpandRank } from '@neburyx/contracts';
import { AppError } from '../../errors.js';
import { DEFAULT_BUDGETS } from '../../gate/budgets.js';
import neo4j, { type ProfiledPlan } from 'neo4j-driver';
import { performance } from 'node:perf_hooks';
import { allowlistFromMapping } from '../../gate/allowlist.js';
import { defaultCatalog } from '../../gate/assemble.js';
import { renderTemplate } from '../../gate/render.js';
import { EXPAND_COUNT_ID } from '../../gate/templates/expand-count.js';
import { EXPAND_NEIGHBORS_ID } from '../../gate/templates/expand-neighbors.js';
import type { Gate } from '../../gate/types.js';
import { gateRequest, LOCAL_PRINCIPAL } from '../gate.js';
import { sourceFor, type RunningNeo4j } from '../neo4j-server.js';
import { ENTITIES, hubOf, RELATIONSHIPS } from './fixture.js';
import { PAGE, SAMPLES_PER_POSITION, WARM_UP_PAGES } from './plan.js';
import { summarize, type Summary } from './stats.js';

/** One cell of the section on filtered, ranked and counted reads: a read of the dated relationships of one anchor, its time over the timed requests and the server's db hits for it. */
export interface RefinedCell {
  readonly size: number;
  readonly name: string;
  readonly kind: 'page' | 'count';
  readonly time: Summary;
  readonly dbHits: number;
  /** For a count, the number it returned (it is exact); for a page, the rows of the first page. */
  readonly result: number;
  /** Set when the read ended in the source's transaction timeout: the budget it ran under. The cell then holds no result, and `time` is how long the failed reads took. */
  readonly timedOutAtMs?: number;
  /** The profile that counts the db hits did not finish, so `dbHits` is 0 and was not measured. */
  readonly profileUnfinished?: true;
  /** Set on the cells that read with an index on the ranked property: whether the plan of the statement uses it. */
  readonly usesIndex?: boolean;
}

export interface RefinedRecord {
  readonly date: string;
  readonly commit: string;
  readonly neo4j: { readonly version: string; readonly edition: string };
  readonly hardware?: { readonly cores: number; readonly memoryGb: number };
  readonly cells: readonly RefinedCell[];
}

const score = (value: number, op: 'eq' | 'gte'): ExpandFilter => (op === 'eq' ? { on: 'relationship', property: 'score', op: 'eq', value: { kind: 'number', value } } : { on: 'relationship', property: 'score', op: 'between', from: { kind: 'number', value } });

interface Case {
  readonly name: string;
  readonly kind: 'page' | 'count';
  readonly filters?: readonly ExpandFilter[];
  readonly rank?: ExpandRank;
}

/** The cases, with the unfiltered page of the same relationship type as the baseline to read them against. `score` is `i % 20`, so an equal to 3 keeps 1 in 20 and at least 0 keeps all. */
const CASES: readonly Case[] = [
  { name: 'no filter, most recent (baseline)', kind: 'page' },
  { name: 'rank by a relationship property, highest first', kind: 'page', rank: { on: 'relationship', property: 'score', order: 'desc' } },
  { name: 'rank by a relationship property, lowest first', kind: 'page', rank: { on: 'relationship', property: 'score', order: 'asc' } },
  { name: 'rank by a neighbor property, highest first', kind: 'page', rank: { on: 'neighbor', property: 'size', order: 'desc' } },
  { name: 'rank by a neighbor property, lowest first', kind: 'page', rank: { on: 'neighbor', property: 'size', order: 'asc' } },
  { name: 'selective filter (1 in 20)', kind: 'page', filters: [score(3, 'eq')] },
  { name: 'loose filter (all)', kind: 'page', filters: [score(0, 'gte')] },
  { name: 'selective filter, ranked by a relationship property', kind: 'page', filters: [score(3, 'eq')], rank: { on: 'relationship', property: 'score', order: 'desc' } },
  { name: 'count, selective filter', kind: 'count', filters: [score(3, 'eq')] },
  { name: 'count, loose filter', kind: 'count', filters: [score(0, 'gte')] },
];

const operators = (plan: ProfiledPlan | false): readonly ProfiledPlan[] => (plan === false ? [] : [plan, ...plan.children.flatMap(operators)]);

function paramsOf(size: number, entry: Case): Record<string, unknown> {
  const base = { entityType: 'hub', stableId: hubOf(size), neighborType: 'leaf', direction: 'both', relTypes: ['LINKED'] };
  return entry.kind === 'count' ? { ...base, filters: entry.filters } : { ...base, sort: 'observed', ...(entry.filters === undefined ? {} : { filters: entry.filters }), ...(entry.rank === undefined ? {} : { rank: entry.rank }) };
}

async function dbHitsOf(server: RunningNeo4j, size: number, entry: Case): Promise<number> {
  const template = defaultCatalog().find(entry.kind === 'count' ? EXPAND_COUNT_ID : EXPAND_NEIGHBORS_ID);
  if (template === undefined) throw new Error('the template is not in the catalog');
  const allowlist = allowlistFromMapping(sourceFor(server, { entities: ENTITIES, relationships: RELATIONSHIPS }));
  const rendered = renderTemplate(template, template.paramsSchema.parse(paramsOf(size, entry)) as Record<string, unknown>, allowlist, entry.kind === 'count' ? 1 : PAGE, 0);
  const session = server.admin.session({ database: server.database });
  try {
    const result = await session.run(`PROFILE ${rendered.cypher}`, { ...rendered.parameters, limit: neo4j.int(entry.kind === 'count' ? 1 : PAGE), cursor: null });
    return operators(result.summary.profile).reduce((sum, operator) => sum + Number(operator.dbHits), 0);
  } finally {
    await session.close();
  }
}

/** The timed reads of one case. A read that ends in the source's transaction timeout stops the case: its cell says so and holds no result; any other failure stops the measurement. */
export async function timeReads(run: () => Promise<{ readonly items: readonly unknown[] }>, kind: 'page' | 'count', samples = SAMPLES_PER_POSITION): Promise<{ readonly times: number[]; readonly result: number; readonly timedOut: boolean }> {
  const times: number[] = [];
  let result = 0;
  for (let sample = 0; sample < samples; sample += 1) {
    const started = performance.now();
    try {
      const answer = await run();
      times.push(performance.now() - started);
      const item = answer.items[0] as { total?: number; returned?: number } | undefined;
      result = kind === 'count' ? (item?.total ?? -1) : (item?.returned ?? 0);
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'QUERY_TIMEOUT') throw error;
      times.push(performance.now() - started);
      return { times, result: 0, timedOut: true };
    }
  }
  return { times, result, timedOut: false };
}

/** Measures every case at one size: the warm-up reads, then the timed ones, then the db hits of one profiled run. A read that fails stops the measurement: these cells have no failure to count. */
export async function measureRefined(server: RunningNeo4j, gate: Gate, size: number): Promise<RefinedCell[]> {
  const cells: RefinedCell[] = [];
  for (const entry of CASES) {
    const run = () => gate.run(gateRequest({ sourceId: 'graph', principal: LOCAL_PRINCIPAL, templateId: entry.kind === 'count' ? EXPAND_COUNT_ID : EXPAND_NEIGHBORS_ID, params: paramsOf(size, entry), limit: entry.kind === 'count' ? 1 : PAGE }));
    for (let warm = 0; warm < WARM_UP_PAGES; warm += 1) await run();
    const timed = await timeReads(run, entry.kind);
    cells.push({ size, name: entry.name, kind: entry.kind, time: summarize(timed.times), dbHits: await dbHitsOf(server, size, entry), result: timed.result, ...(timed.timedOut ? { timedOutAtMs: DEFAULT_BUDGETS.timeoutMs } : {}) });
    process.stdout.write(`${size} ${entry.name}: ${timed.timedOut ? 'timed out' : `p95 ${cells.at(-1)?.time.p95.toFixed(0)} ms`}\n`);
  }
  return cells;
}


function renderedCypher(server: RunningNeo4j, size: number, entry: Case): { readonly cypher: string; readonly parameters: Record<string, unknown> } {
  const template = defaultCatalog().find(EXPAND_NEIGHBORS_ID);
  if (template === undefined) throw new Error('the template is not in the catalog');
  const allowlist = allowlistFromMapping(sourceFor(server, { entities: ENTITIES, relationships: RELATIONSHIPS }));
  return renderTemplate(template, template.paramsSchema.parse(paramsOf(size, entry)) as Record<string, unknown>, allowlist, PAGE, 0);
}

const INDEX_OPERATOR = /Index(Seek|Scan)/;

async function profileOf(server: RunningNeo4j, statement: string, parameters: Record<string, unknown>): Promise<{ readonly dbHits: number; readonly usesIndex: boolean }> {
  const session = server.admin.session({ database: server.database });
  try {
    const result = await session.run(statement, { ...parameters, limit: neo4j.int(PAGE), cursor: null });
    const operatorsOf = operators(result.summary.profile);
    return { dbHits: operatorsOf.reduce((sum, operator) => sum + Number(operator.dbHits), 0), usesIndex: operatorsOf.some((operator) => INDEX_OPERATOR.test(operator.operatorType) && operator.arguments['Details'] !== undefined && String(operator.arguments['Details']).includes('size')) };
  } finally {
    await session.close();
  }
}

async function indexOrderedCell(server: RunningNeo4j, size: number): Promise<RefinedCell> {
  const times: number[] = [];
  let timedOut = false;
  let returned = 0;
  const session = server.admin.session({ database: server.database });
  try {
    for (let sample = 0; sample < WARM_UP_PAGES + SAMPLES_PER_POSITION && !timedOut; sample += 1) {
      const started = performance.now();
      try {
        const transaction = await session.beginTransaction({ timeout: DEFAULT_BUDGETS.timeoutMs });
        const result = await transaction.run(INDEX_ORDERED('DESC'), { hub: hubOf(size) }).finally(() => transaction.close());
        returned = Number(String(result.records[0]?.get('returned') ?? 0));
        if (sample >= WARM_UP_PAGES) times.push(performance.now() - started);
      } catch {
        timedOut = true;
        times.push(performance.now() - started);
      }
    }
  } finally {
    await session.close();
  }
  const profiled = timedOut ? { dbHits: 0, usesIndex: false } : await profileOf(server, `PROFILE ${INDEX_ORDERED('DESC')}`, { hub: hubOf(size) });
  return { size, name: 'rank by a neighbor property, highest first, ordered by the index (statement for measurement only)', kind: 'page', time: summarize(times), dbHits: profiled.dbHits, result: returned, usesIndex: profiled.usesIndex, ...(timedOut ? { timedOutAtMs: DEFAULT_BUDGETS.timeoutMs } : {}) };
}

/** The statement of the index-ordered form, for measurement only: it walks the neighbors in the order of the index on the ranked property and keeps those the anchor has a relationship to. The product does not run it. */
const INDEX_ORDERED = (order: 'ASC' | 'DESC'): string => `MATCH (m:BenchLeaf) USING INDEX m:BenchLeaf(size) WHERE m.size IS NOT NULL MATCH (:BenchHub {hubId: $hub})-[r:LINKED]-(m) WITH m ORDER BY m.size ${order} LIMIT ${PAGE} RETURN count(m) AS returned`;

const INDEX_NAME = 'bench_leaf_size';

/**
 * Measures a rank by a neighbor property with an index on that property: the product's own statement (and whether its plan uses the index), then the index-ordered form. The index is made here, in the database of this run,
 * after every other cell, so that it changes none of them; the run's database is dropped at its end.
 */
export async function measureWithIndex(server: RunningNeo4j, gate: Gate, sizes: readonly number[]): Promise<RefinedCell[]> {
  const admin = server.admin.session({ database: server.database });
  try {
    await admin.run(`CREATE INDEX ${INDEX_NAME} IF NOT EXISTS FOR (n:BenchLeaf) ON (n.size)`);
    await admin.run('CALL db.awaitIndexes(300)');
  } finally {
    await admin.close();
  }
  const cells: RefinedCell[] = [];
  const entry = CASES.find((candidate) => candidate.name === 'rank by a neighbor property, highest first');
  if (entry === undefined) throw new Error('the neighbor rank case is missing');
  for (const size of sizes) {
    const run = () => gate.run(gateRequest({ sourceId: 'graph', principal: LOCAL_PRINCIPAL, templateId: EXPAND_NEIGHBORS_ID, params: paramsOf(size, entry), limit: PAGE }));
    for (let warm = 0; warm < WARM_UP_PAGES; warm += 1) await run();
    const timed = await timeReads(run, 'page');
    const rendered = renderedCypher(server, size, entry);
    const profiled = await profileOf(server, `PROFILE ${rendered.cypher}`, rendered.parameters);
    cells.push({ size, name: 'rank by a neighbor property, highest first, with an index on the property (the product statement)', kind: 'page', time: summarize(timed.times), dbHits: profiled.dbHits, result: timed.result, usesIndex: profiled.usesIndex, ...(timed.timedOut ? { timedOutAtMs: DEFAULT_BUDGETS.timeoutMs } : {}) });
    cells.push(await indexOrderedCell(server, size));
  }
  return cells;
}

const ms = (value: number): string => value.toFixed(0);

function cellLine(cell: RefinedCell): string {
  const name = cell.usesIndex === undefined ? cell.name : `${cell.name} (the plan ${cell.usesIndex ? 'uses' : 'does not use'} the index)`;
  const size = cell.size.toLocaleString('en-US');
  if (cell.timedOutAtMs !== undefined) return `| ${size} | ${name} | timed out at ${cell.timedOutAtMs.toLocaleString('en-US')} ms | — | — | — | ${cell.dbHits.toLocaleString('en-US')} |`;
  return `| ${size} | ${name} | ${cell.kind === 'count' ? `${cell.result.toLocaleString('en-US')} (exact)` : `${cell.result} rows`} | ${ms(cell.time.p50)} | ${ms(cell.time.p95)} | ${ms(cell.time.max)} | ${cell.dbHits.toLocaleString('en-US')} |`;
}

/** The section of the record on filtered, ranked and counted reads; the rest of the record is as the run that made it left it. */
export function refinedLines(refined: RefinedRecord): string[] {
  const lines = [
    '',
    '## Filtered, ranked and counted reads',
    '',
    `Run on the code of commit ${refined.commit} on ${refined.date}, on Neo4j ${refined.neo4j.version} (${refined.neo4j.edition})${refined.hardware === undefined ? '' : `, timed from a client machine with ${refined.hardware.cores} cores and ${refined.hardware.memoryGb} GB of memory (the hardware of the Neo4j server is not recorded)`}, by \`refined.benchmark.test.ts\`, apart from the run of the rest of this record, which is as it was. The anchors are the dated relationships (\`LINKED\`) of the sizes below; each carries \`score\` (\`i % 20\`) and its neighbor \`band\` and \`size\`. Each cell is the first page of ${PAGE} (a page at any depth reads the same relationships), ${SAMPLES_PER_POSITION} timed reads after ${WARM_UP_PAGES} untimed, through the gate; db hits are those of the server's plan for one profiled run. The count has no cap and is exact. The neighbors are one for each relationship and each holds the integer \`size\` that the rank reads, so a ranked page reads one more node for each candidate; the five untimed reads warm the page cache and the timed reads are warm. A real graph has wider nodes and a colder cache, which is why its figures are measured separately.`,
    '',
    'A page still matches every relationship of the type on the node before it sorts and cuts, whatever the filter or the rank; a condition reads its property on every relationship, so a filter that keeps nearly everything costs more than no filter and a selective one costs less, a rank by a neighbor property reads one more property for each candidate, and the count reads the relationships without sorting or returning rows. The statement the product runs starts at the anchor and expands from it, so an index on the ranked property is not what it reads by; the cells that follow the others measure it with the index and measure a statement ordered by the index. That statement walks the index of the neighbor type across the whole graph and keeps the nodes the anchor is joined to, so its cost depends on how many nodes with better values are not neighbors of the anchor: it is cheapest on the anchor that owns the best values (here the largest) and dearest on the smallest.',
    '',
    '| Relationships | Read | Result | p50 (ms) | p95 (ms) | max (ms) | db hits |',
    '|---|---|---|---|---|---|---|',
  ];
  for (const cell of refined.cells) lines.push(cellLine(cell));
  return lines;
}
