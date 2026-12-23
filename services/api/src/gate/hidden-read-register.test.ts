import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { refusalsOf, unrefusedNodes, withoutSupportCheck } from '../testing/hidden-read-check.js';
import { HIDDEN_LABEL, HIDDEN_READ_REGISTER, HIDDEN_RELATIONSHIP, MATCH_SITES, RELATIONSHIP_ONLY_CASES, restrictedAllowlist, type Proof, type ReadRow } from '../testing/hidden-read-register.js';
import { defaultCatalog } from './assemble.js';
import { defaultCatalogTemplates } from './default-catalog.js';
import { renderTemplate } from './render.js';

const LIMIT = 5;
const COUNT_CAP = 10;
const catalog = defaultCatalog();
const templates = new Map(defaultCatalogTemplates().map((template) => [template.id, template]));
const allowlist = restrictedAllowlist();

function statementOf(id: string, params: object, seen = allowlist): string {
  const template = catalog.find(id);
  if (template === undefined) throw new Error(`no template ${id}`);
  return renderTemplate(template, template.paramsSchema.parse(params), seen, LIMIT, COUNT_CAP).cypher;
}

const holds = (cypher: string, refusals: number): boolean => unrefusedNodes(withoutSupportCheck(cypher), HIDDEN_LABEL).length === 0 && refusalsOf(cypher, HIDDEN_LABEL) === refusals;

/** The statement with its `at`th condition of the hidden label made always true. */
function without(cypher: string, at: number): string {
  let seen = -1;
  return cypher.replace(new RegExp(`NOT \\w+:\`${HIDDEN_LABEL}\``, 'g'), (condition) => ((seen += 1) === at ? 'true' : condition));
}

/** The templates the register does not cover: one with no row, one whose row is of another kind than its scope, a user row with no case; and a row with no template. */
function uncovered(register: Readonly<Record<string, ReadRow>>): readonly string[] {
  const missing = [...templates].flatMap(([id, template]) => {
    const row = register[id];
    if (row === undefined) return [`${id} has no row`];
    if ((row.kind === 'system') !== (template.scope === 'system')) return [`${id} is a ${template.scope} template with a ${row.kind} row`];
    return row.kind === 'user' && Object.keys(row.cases).length === 0 ? [`${id} has no case`] : [];
  });
  return [...missing, ...Object.keys(register).filter((id) => !templates.has(id)).map((id) => `${id} is not a template`)];
}

const sourceRoot = new URL('../', import.meta.url);
const gone = ({ file, title }: Proof): boolean => !readFileSync(new URL(file, sourceRoot), 'utf8').includes(`'${title}'`);

/** The code lines of the gate that write a `MATCH`, by file; a comment writes none. */
function matchSites(): Record<string, number> {
  const files = ['', 'templates/'].flatMap((folder) => readdirSync(new URL(`gate/${folder}`, sourceRoot)).filter((name) => name.endsWith('.ts') && !name.endsWith('.test.ts')).map((name) => `${folder}${name}`));
  return Object.fromEntries(
    files.sort().flatMap((file) => {
      const code = readFileSync(new URL(`gate/${file}`, sourceRoot), 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line));
      const count = code.join('\n').match(/\bMATCH [(p$a-z`]/g)?.length ?? 0;
      return count === 0 ? [] : [[file, count]];
    }),
  );
}

const cases = Object.entries(HIDDEN_READ_REGISTER).flatMap(([id, row]) => (row.kind === 'user' ? Object.entries(row.cases).map(([name, [params, refusals]]) => [id, name, params, refusals] as const) : []));

describe('the register of every read of the gate', () => {
  it('has a row for every template of the catalog, of the kind its scope says, and no other', () => {
    expect(uncovered(HIDDEN_READ_REGISTER)).toEqual([]);
  });

  it('fails for a template without a row, a user template without a case and a row of no template', () => {
    const { 'entity-load': _dropped, ...rest } = HIDDEN_READ_REGISTER;
    expect(uncovered(rest)).toEqual(['entity-load has no row']);
    expect(uncovered({ ...rest, 'entity-load': { kind: 'user', cases: {}, answer: [] } })).toEqual(['entity-load has no case']);
    expect(uncovered({ ...HIDDEN_READ_REGISTER, 'entity-load': { kind: 'system', reason: 'none' } })).toEqual(['entity-load is a user template with a system row']);
    expect(uncovered({ ...HIDDEN_READ_REGISTER, other: { kind: 'system', reason: 'none' } })).toEqual(['other is not a template']);
  });

  it('has as many places that write a MATCH as the cases were made for', () => {
    expect(matchSites()).toEqual(MATCH_SITES);
  });

  it.each(cases)('%s, %s: refuses the hidden label on every node before it is chosen, counted or returned', (id, _name, params, refusals) => {
    const cypher = statementOf(id, params);
    expect(unrefusedNodes(withoutSupportCheck(cypher), HIDDEN_LABEL), cypher).toEqual([]);
    expect(refusalsOf(cypher, HIDDEN_LABEL), cypher).toBe(refusals);
    expect(refusals).toBeGreaterThan(0);
  });

  it.each(cases)('%s, %s: reads past the hidden label only to judge the supports of a derived pair', (id, _name, params) => {
    const cypher = statementOf(id, params);
    expect(withoutSupportCheck(cypher) !== cypher).toBe(id === 'derived-edge-support' || id === 'derived-rule-run');
  });

  it.each(cases)('%s, %s: fails with any one of its conditions taken out', (id, _name, params, refusals) => {
    const cypher = statementOf(id, params);
    for (let at = 0; at < refusals; at += 1) expect(holds(without(cypher, at), refusals), without(cypher, at)).toBe(false);
  });

  it.each([
    ['a condition that is not there', 'MATCH (n:`A`) RETURN n', ['n']],
    ['a condition after the limit', 'MATCH (n:`A`) WITH n LIMIT 1 WHERE NOT n:`Secret` RETURN n', ['n']],
    ['a condition after the order', 'MATCH (n:`A`) WITH n ORDER BY n.id WHERE NOT n:`Secret` RETURN n', ['n']],
    ['a condition after the count', 'MATCH (a:`A`) WHERE NOT a:`Secret` MATCH (a)--(m) RETURN count(m)', ['m']],
    ['a node with no name', 'MATCH (a:`A`)-[:`T`]->() WHERE NOT a:`Secret` RETURN a', ['a node with no name']],
    ['a path whose inner nodes are not refused', 'MATCH p = (a:`A`)-[*1..3]-(b) WHERE NOT a:`Secret` AND NOT b:`Secret` RETURN p', ['the nodes inside a path of several relationships']],
    ['a second branch of a union', 'MATCH (n:`A`) WHERE NOT n:`Secret` RETURN n UNION MATCH (n:`B`) RETURN n', ['n']],
    ['a name a subquery did not take in', 'MATCH (a:`A`) WHERE NOT a:`Secret` CALL { MATCH (a)--(b) WHERE NOT b:`Secret` RETURN b } RETURN a, b', ['a']],
    ['a node tested for and not bound', 'MATCH (a:`A`) WHERE NOT a:`Secret` AND EXISTS { (a)--(other) } RETURN a', ['other']],
    ['a pattern outside a match', 'MATCH (a:`A`) WHERE NOT a:`Secret` AND (a)-[:`T`]->(:`B`) RETURN a', ['a pattern outside a match']],
  ])('finds %s', (_name, cypher, expected) => {
    expect(unrefusedNodes(cypher, HIDDEN_LABEL)).toEqual(expected);
  });

  it.each(RELATIONSHIP_ONLY_CASES)('%s: names no relationship type that is hidden on its own', (id, params) => {
    const whole = statementOf(id, params, restrictedAllowlist({ entityTypes: ['secret'], relationshipTypes: [] }));
    expect(whole).toContain(`:\`${HIDDEN_RELATIONSHIP}\``);
    expect(statementOf(id, params, restrictedAllowlist({ entityTypes: [], relationshipTypes: [HIDDEN_RELATIONSHIP] }))).not.toContain(`\`${HIDDEN_RELATIONSHIP}\``);
  });

  it('refuses the cheap degree count and the query of a file, which no condition can be written into', () => {
    expect(() => statementOf('degree-preview-cheap', { entityType: 'person', stableId: 'p1' })).toThrow(expect.objectContaining({ code: 'INVALID_REQUEST' }));
    expect(templates.get('file-query')?.cypher).toBe('');
  });

  it('names for every row that reaches an answer a test of that answer that is still there', () => {
    const proofs = Object.values(HIDDEN_READ_REGISTER).flatMap((row) => (row.answer === undefined ? [] : [row.answer]));
    expect(proofs.every((answer) => answer.length > 0)).toBe(true);
    expect(proofs.flat().filter(gone)).toEqual([]);
    expect(gone({ file: 'gate/hidden-types.test.ts', title: 'a test that is not there' })).toBe(true);
  });
});
