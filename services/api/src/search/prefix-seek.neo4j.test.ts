import neo4j from 'neo4j-driver';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTemplateCatalog } from '../gate/catalog.js';
import { renderTemplate } from '../gate/render.js';
import { sourceViewOf } from '../gate/source-view.js';
import { SEARCH_PREFIX_ID, searchPrefixTemplate } from '../gate/templates/search-prefix.js';
import { baseSource, firstSource, load } from '../testing/mapping.js';
import { runAdmin, runAll, startNeo4j, NEO4J_SERIES, type RunningNeo4j } from '../testing/neo4j-server.js';

let server: RunningNeo4j;

const LIMIT = 25;
const COMMON = 3000;

interface Operator {
  readonly name: string;
  readonly rows: number;
  readonly dbHits: number;
}

interface Profiled {
  readonly operators: readonly Operator[];
  readonly rows: number;
}

const branch = (label: string, property = 'code', filtered = true): string =>
  `MATCH (n:${label}) WHERE n.${property} STARTS WITH $text${filtered ? ` AND n.${property} <> $text` : ''} RETURN n LIMIT $limit + 1`;
const wrap = (...branches: string[]): string => `CALL { ${branches.join(' UNION ')} } WITH n LIMIT $limit + 1 RETURN n`;

function isOperator(value: unknown): value is { readonly operatorType: string; readonly rows: number; readonly dbHits: number; readonly children: readonly unknown[] } {
  return typeof value === 'object' && value !== null && 'operatorType' in value && typeof value.operatorType === 'string' && 'children' in value && Array.isArray(value.children);
}

function flatten(node: unknown): Operator[] {
  if (!isOperator(node)) return [];
  return [{ name: node.operatorType.replace(/@.*$/, ''), rows: Number(node.rows), dbHits: Number(node.dbHits) }, ...node.children.flatMap(flatten)];
}

async function profile(cypher: string, text: string, limit = LIMIT): Promise<Profiled> {
  const session = server.admin.session({ database: server.database });
  try {
    const result = await session.run(`PROFILE ${cypher}`, { text, limit: neo4j.int(limit) });
    return { operators: flatten(result.summary.profile), rows: result.records.length };
  } finally {
    await session.close();
  }
}

async function codes(label: string, text: string): Promise<string[]> {
  const session = server.admin.session({ database: server.database });
  try {
    const result = await session.run(`MATCH (n:${label}) WHERE n.code STARTS WITH $text AND n.code <> $text RETURN n.code AS code ORDER BY code`, { text });
    return result.records.map((record) => String(record.get('code')));
  } finally {
    await session.close();
  }
}

const SEEKS = /IndexSeek/;
const SCANS = /NodeByLabels?Scan|AllNodesScan|NodeIndexScan|IndexContainsScan|IndexEndsWithScan/;
const names = (outcome: Profiled): string => outcome.operators.map((operator) => operator.name).join(' > ');
const seeks = (outcome: Profiled): number => outcome.operators.filter((operator) => SEEKS.test(operator.name)).length;
const scans = (outcome: Profiled): boolean => outcome.operators.some((operator) => SCANS.test(operator.name));
const totalHits = (outcome: Profiled): number => outcome.operators.reduce((sum, operator) => sum + operator.dbHits, 0);

const PAGED_CEILING = 1000;

const HIDDEN_LABEL = 'PfxHidden';

/**
 * A label of `matches` entities that a prefix finds through two properties and `others` that it does not, those the condition on `i` picks carrying the label of the hidden type too.
 * The indexes are made after the data, so the planner's statistics of them are those of the data.
 */
async function seedShare(label: string, matches: number, others: number, hidden: string): Promise<void> {
  await runAdmin(server, `UNWIND range(1, ${matches + others}) AS i CREATE (n:${label} {a: CASE WHEN i <= ${matches} THEN 'common-' ELSE 'other-' END + toString(i), b: CASE WHEN i <= ${matches} THEN 'common-' ELSE 'other-' END + toString(i + 100000)}) WITH n, i WHERE ${hidden} SET n:${HIDDEN_LABEL}`);
  await runAdmin(server, `CREATE INDEX ${label.toLowerCase()}_a FOR (n:${label}) ON (n.a)`);
  await runAdmin(server, `CREATE INDEX ${label.toLowerCase()}_b FOR (n:${label}) ON (n.b)`);
}

interface PageRead {
  readonly statement: string;
  readonly hidden: number;
  readonly profiled: Profiled;
  readonly next: { readonly value: string; readonly after: string } | undefined;
}

/** One page of the paged prefix statement as the gate writes it, for each property of the label as one target, read from the cursor given, for a person the hidden type is hidden from or not. */
async function pagedPage(label: string, properties: readonly [string, ...string[]], text: string, cursor: { readonly value: string; readonly after: string } | null, hides = false): Promise<PageRead> {
  const entities = [{ type: 't', label, stable_id: properties[0], search: properties }, { type: 'hidden', label: HIDDEN_LABEL, stable_id: properties[0] }];
  const source = firstSource(load(baseSource({ entities, relationships: [] })));
  const view = sourceViewOf(source, hides ? { entityTypes: ['hidden'], relationshipTypes: [] } : undefined);
  const targets = properties.map((property) => ({ entityType: 't', property, match: 'value' }));
  const template = createTemplateCatalog({ templates: [searchPrefixTemplate] }).find(SEARCH_PREFIX_ID);
  if (template === undefined) throw new Error('no template');
  const rendered = renderTemplate(template, template.paramsSchema.parse({ text, targets }), view.allowlist, LIMIT);
  const parameters = { ...rendered.parameters, limit: neo4j.int(LIMIT), cursor };
  const session = server.admin.session({ database: server.database });
  try {
    const profiled = await session.run(`PROFILE ${rendered.cypher}`, parameters);
    const rows = profiled.records;
    const last = rows[LIMIT - 1];
    const next = rows.length > LIMIT && last !== undefined ? { value: String(last.get('matched')), after: String(last.get('n').elementId) } : undefined;
    const hidden = rows.filter((row) => row.get('n').labels.includes(HIDDEN_LABEL)).length;
    return { statement: rendered.cypher, hidden, profiled: { operators: flatten(profiled.summary.profile), rows: rows.length }, next };
  } finally {
    await session.close();
  }
}

const VALUES = ['AC-1', 'AC-1001', 'AC-10010', 'AC-1002', 'AC-2001', '123456', 'A%B', 'A_B', 'A\\B', "O'B", 'ac-1001'];

beforeAll(async () => {
  server = await startNeo4j();
  await runAdmin(server, 'CREATE CONSTRAINT pfx_c FOR (n:PfxC) REQUIRE n.code IS UNIQUE');
  await runAdmin(server, 'CREATE INDEX pfx_i FOR (n:PfxI) ON (n.code)');
  await runAdmin(server, 'CREATE TEXT INDEX pfx_t FOR (n:PfxT) ON (n.code)');
  await runAdmin(server, 'CREATE INDEX pfx_common_a FOR (n:PfxCommon) ON (n.a)');
  await runAdmin(server, 'CREATE INDEX pfx_common_b FOR (n:PfxCommon) ON (n.b)');
  for (const size of [24, 25, 26]) {
    await runAdmin(server, `CREATE INDEX pfx_m${size}_a FOR (n:PfxM${size}) ON (n.a)`);
    await runAdmin(server, `CREATE INDEX pfx_m${size}_b FOR (n:PfxM${size}) ON (n.b)`);
    await runAdmin(server, `UNWIND range(0, ${size - 1}) AS i CREATE (:PfxM${size} {a: CASE WHEN i % 3 <> 2 THEN 'SAME-a' + toString(i) ELSE 'other' END, b: CASE WHEN i % 3 <> 0 THEN 'SAME-b' + toString(i) ELSE 'other' END})`);
  }
  for (const label of ['PfxC', 'PfxI', 'PfxT', 'PfxNone']) await runAdmin(server, `UNWIND $values AS v CREATE (:${label} {code: v})`, { values: VALUES });
  await runAdmin(server, 'CREATE (:PfxI {code: 123456789}), (:PfxC {code: 987654321}), (:PfxT {code: 4567}), (:PfxNone {code: 123456789})');
  await runAdmin(server, `UNWIND range(1, ${COMMON}) AS i CREATE (:PfxCommon {a: 'common-' + toString(i), b: 'common-' + toString(i + 100000)})`);
  await runAdmin(server, 'UNWIND range(1, 150000) AS i CREATE (:PfxBuild {code: \'bld-\' + toString(i)})');
  await seedShare('PfxShare0', COMMON, 0, 'false');
  await seedShare('PfxShare10', COMMON, 0, 'i % 10 = 0');
  await seedShare('PfxShare3', COMMON, 0, 'i % 3 = 0');
  await seedShare('PfxAllSmall', 1000, COMMON, 'true');
  await seedShare('PfxAllLarge', COMMON, COMMON, 'true');
  await runAdmin(server, 'CALL db.awaitIndexes(120)');
}, 900_000);

afterAll(async () => {
  await runAll([() => server?.stop()]);
});

describe(`the prefix statement on ${NEO4J_SERIES}`, () => {
  it.each([['PfxC'], ['PfxI'], ['PfxT']])('seeks the index of %s with no hint, no scan, with the filter that leaves out a value equal to the text and without it', async (label) => {
    for (const filtered of [true, false]) {
      const outcome = await profile(wrap(branch(label, 'code', filtered)), 'AC-');
      expect(seeks(outcome), `${label} filtered=${filtered}: ${names(outcome)}`).toBe(1);
      expect(scans(outcome), `${label} filtered=${filtered}: ${names(outcome)}`).toBe(false);
    }
  });

  it.each([['AC-'], ['12'], ['9007199254740993'], ['a text that is no integer'], ['%'], ['_'], ['\\'], ["'"], ['x'.repeat(200)]])('seeks every branch of a statement that mixes a constraint, a plain index and a TEXT index, for %s', async (text) => {
    const outcome = await profile(wrap(branch('PfxC'), branch('PfxT'), branch('PfxI')), text);
    expect(seeks(outcome), names(outcome)).toBe(3);
    expect(scans(outcome), names(outcome)).toBe(false);
  });

  it.each([['PfxC'], ['PfxI'], ['PfxT']])('treats % _ \\ and a quote in the text as characters of the text and not as a pattern, in %s', async (label) => {
    expect(await codes(label, 'A%')).toEqual(['A%B']);
    expect(await codes(label, 'A_')).toEqual(['A_B']);
    expect(await codes(label, 'A\\')).toEqual(['A\\B']);
    expect(await codes(label, "O'")).toEqual(["O'B"]);
  });

  it.each([['PfxC'], ['PfxI'], ['PfxT']])('is case-sensitive and leaves out a value equal to the text, in %s', async (label) => {
    expect(await codes(label, 'AC-1')).toEqual(['AC-1001', 'AC-10010', 'AC-1002']);
    expect(await codes(label, 'AC-1001')).toEqual(['AC-10010']);
    expect(await codes(label, 'ac-')).toEqual(['ac-1001']);
  });

  it('never matches a stored integer with a prefix of its digits, under a constraint, a plain index and a TEXT index, and still returns the strings with those digits', async () => {
    for (const label of ['PfxC', 'PfxI', 'PfxT']) expect(await codes(label, '1234'), label).toEqual(['123456']);
    expect(await codes('PfxI', '4567')).toEqual([]);
    expect(await codes('PfxT', '4567')).toEqual([]);
  });

  it('scans the label of a type that has no index, which the guard of the gate is there to prevent', async () => {
    const outcome = await profile(wrap(branch('PfxNone')), 'AC-');
    expect(scans(outcome), names(outcome)).toBe(true);
  });

  it('scans the label while an index is being built, which the guard of the gate is there to prevent', async () => {
    const session = server.admin.session({ database: server.database });
    try {
      await session.run('CREATE INDEX pfx_build FOR (n:PfxBuild) ON (n.code)');
      const outcome = await profile(wrap(branch('PfxBuild')), 'bld-77');
      const shown = await session.run("SHOW INDEXES YIELD name, state WHERE name = 'pfx_build' RETURN state");
      if (String(shown.records[0]?.get('state')) === 'POPULATING') expect(scans(outcome), names(outcome)).toBe(true);
      expect(outcome.rows).toBeGreaterThan(0);
    } finally {
      await session.close();
    }
  });

  it('cuts each branch at its own limit, so a prefix that thousands of entities carry reads about a limit of them and not all of them', async () => {
    const outcome = await profile(wrap(branch('PfxCommon', 'a'), branch('PfxCommon', 'b')), 'common-');
    expect(outcome.rows).toBe(LIMIT + 1);
    expect(totalHits(outcome), names(outcome)).toBeLessThan(COMMON / 3);
    const limits = outcome.operators.filter((operator) => operator.name === 'Limit');
    expect(limits.length, names(outcome)).toBeGreaterThan(2);
    expect(limits.every((operator) => operator.rows <= LIMIT + 1)).toBe(true);
  });

  it.each([
    [24, 24],
    [25, 25],
    [26, 26],
  ])('gives %i distinct entities matched through two properties as %i rows, which is one over the limit at 26', async (size, rows) => {
    const outcome = await profile(wrap(branch(`PfxM${size}`, 'a'), branch(`PfxM${size}`, 'b')), 'SAME-');
    expect(outcome.rows).toBe(rows);
    expect(seeks(outcome), names(outcome)).toBe(2);
  });

  const expectWithinLimits = async (label: string, hides: boolean): Promise<void> => {
    const first = await pagedPage(label, ['a', 'b'], 'common-', null, hides);
    expect(first.profiled.rows).toBe(LIMIT + 1);
    expect(first.next).toBeDefined();
    const second = await pagedPage(label, ['a', 'b'], 'common-', first.next ?? null, hides);
    for (const [name, page] of [['first', first], ['second', second]] as const) {
      const { profiled } = page;
      expect(page.statement.includes(`NOT n:\`${HIDDEN_LABEL}\``)).toBe(hides);
      expect(page.hidden).toBe(0);
      expect(totalHits(profiled), `${name}: ${names(profiled)}`).toBeLessThan(PAGED_CEILING);
      expect(seeks(profiled), `${name}: ${names(profiled)}`).toBeGreaterThanOrEqual(2);
      expect(scans(profiled), `${name}: ${names(profiled)}`).toBe(false);
      const widest = Math.max(...profiled.operators.map((operator) => operator.rows));
      expect(widest, `${name}: ${names(profiled)}`).toBeLessThanOrEqual(4 * (LIMIT + 1));
    }
  };

  it('reads a page of the paged statement for a prefix thousands of entities carry within a ceiling, on the first page and after a cursor, and sorts no more than the rows its parts cut', async () => {
    await expectWithinLimits('PfxCommon', false);
  });

  it.each([
    ['none', 'PfxShare0'],
    ['one in ten', 'PfxShare10'],
    ['one in three', 'PfxShare3'],
  ])('stays within the same limits for a person a type is hidden from, when %s of the matches carry its label', async (_share, label) => {
    await expectWithinLimits(label, true);
  });

  it.each([
    [1000, 'PfxAllSmall'],
    [3000, 'PfxAllLarge'],
  ])('seeks and does not scan when all of %i matches carry the label of the hidden type, and reads them all at a cost set by their number', async (matches, label) => {
    const page = await pagedPage(label, ['a', 'b'], 'common-', null, true);
    const { profiled } = page;
    expect(profiled.rows).toBe(0);
    expect(seeks(profiled), names(profiled)).toBeGreaterThanOrEqual(2);
    expect(profiled.operators.some((operator) => operator.name.includes('Scan')), names(profiled)).toBe(false);
    expect(totalHits(profiled), names(profiled)).toBeGreaterThanOrEqual(2 * matches);
    expect(totalHits(profiled), names(profiled)).toBeLessThanOrEqual(7 * matches);
  });
});
