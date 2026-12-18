import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli, USAGE } from './cli.js';
import { CypherError, cypherScript } from './cypher.js';
import type { ExportData } from './validate.js';
import { ENV, scratch } from './testing/export-helpers.js';
import { miniDefinitionPath, miniMapping, miniMappingPath } from './testing/fixture.js';
import { recordingDriver } from './testing/recording-driver.js';

const DATED_DEFINITION = join(miniDefinitionPath, '..', 'demo-dated.yaml');
// the 30th of June 2026, as days since the epoch
const REFERENCE_DAY = Date.parse('2026-06-30T00:00:00Z') / 86_400_000;

function exportOf(overrides: { widgets?: ExportData['entities'][number]['rows']; has?: ExportData['relationships'][number]['rows']; near?: ExportData['relationships'][number]['rows'] }): ExportData {
  return {
    manifest: { version: 1, seed: 9, sourceId: 'mini-demo', files: [] },
    entities: [
      { file: 'nodes/000-widget.jsonl', type: 'widget', label: 'Widget', rows: overrides.widgets ?? [{ widgetId: 'W1', colour: 'red' }, { widgetId: 'W2', colour: 'blue' }] },
      { file: 'nodes/001-gadget.jsonl', type: 'gadget', label: 'Gadget', rows: [{ gadgetId: 'G1', size: { $int: '3' }, weight: 2, madeOn: { $date: '2026-06-25' } }] },
    ],
    relationships: [
      { file: 'relationships/000-HAS.jsonl', type: 'HAS', from: 'widget', to: 'gadget', rows: overrides.has ?? [{ f: 'W1', t: 'G1', p: { linkId: 'L1', seenAt: { $datetime: '2026-06-30T23:00:00Z' } } }] },
      { file: 'relationships/001-NEAR.jsonl', type: 'NEAR', from: 'widget', to: 'widget', rows: overrides.near ?? [{ f: 'W1', t: 'W2', p: {} }] },
    ],
  };
}

describe('the script of an export', () => {
  const script = cypherScript(exportOf({}), miniMapping, REFERENCE_DAY);

  it('is the same text every time', () => {
    expect(cypherScript(exportOf({}), miniMapping, REFERENCE_DAY)).toBe(script);
  });

  it('starts with the constraints and indexes of the mapping, each only if absent', () => {
    expect(script).toContain('CREATE CONSTRAINT IF NOT EXISTS FOR (n:`Widget`) REQUIRE n.`widgetId` IS UNIQUE;');
    expect(script).toContain('CREATE CONSTRAINT IF NOT EXISTS FOR ()-[r:`HAS`]-() REQUIRE r.`linkId` IS UNIQUE;');
    expect(script.indexOf('CREATE CONSTRAINT')).toBeLessThan(script.indexOf('UNWIND'));
  });

  it('takes the run time once, so every date is a distance from the same moment', () => {
    expect(script.match(/^:param now => datetime\(\);$/gm)).toHaveLength(1);
    expect(script).not.toMatch(/datetime\(\)(?!;)/);
  });

  it('writes a date and a time as a distance from the run, never as the day the data was made', () => {
    expect(script).not.toContain('2026-06');
    expect(script).toContain('d: {madeOn: 5}');
    expect(script).toContain('s: {seenAt: 3599}');
    expect(script).toContain('SET n.madeOn = CASE WHEN row.d.madeOn IS NULL THEN n.madeOn ELSE date($now) - duration({days: row.d.madeOn}) END');
    expect(script).toContain('SET r.seenAt = CASE WHEN row.s.seenAt IS NULL THEN r.seenAt ELSE $now - duration({seconds: row.s.seenAt}) END');
  });

  it('merges nodes by their stable ID and relationships by theirs, or by their two ends when the mapping has none', () => {
    expect(script).toContain('MERGE (n:`Widget` {widgetId: row.p.widgetId})');
    expect(script).toContain('MERGE (a)-[r:`HAS` {linkId: row.p.linkId}]->(b)');
    expect(script).toContain('MERGE (a)-[r:`NEAR`]->(b)');
  });

  it('holds no statement that deletes, and writes nothing but the schema, MERGE and SET', () => {
    expect(script).not.toMatch(/\b(DELETE|REMOVE|DROP|DETACH|CALL|LOAD CSV|FOREACH)\b/i);
    expect(script).not.toMatch(/^\s*CREATE (?!CONSTRAINT IF NOT EXISTS|INDEX IF NOT EXISTS)/m);
  });

  it('keeps a whole number a float, an int an integer, and escapes a quote, a backslash and a line break', () => {
    const text = cypherScript(exportOf({ widgets: [{ widgetId: "W'1\\", colour: 'two\nlines' }] , has: [], near: [] }), miniMapping, REFERENCE_DAY);
    expect(text).toContain("widgetId: 'W\\'1\\\\'");
    expect(text).toContain("colour: 'two\\nlines'");
    expect(text).toContain('weight: 2.0');
    expect(text).toContain('size: 3');
    expect(text).not.toContain('size: 3.0');
  });

  it('writes a large or small float as a literal Cypher reads, and refuses one that is not finite', () => {
    const text = cypherScript(exportOf({ widgets: [{ widgetId: 'W1', big: 1e21, small: 1.5e-7, whole: 4 }], has: [], near: [] }), miniMapping, REFERENCE_DAY);
    expect(text).toContain('big: 1e+21');
    expect(text).toContain('small: 1.5e-7');
    expect(text).toContain('whole: 4.0');
    expect(text).not.toContain('1e+21.0');
    expect(() => cypherScript(exportOf({ widgets: [{ widgetId: 'W1', big: Infinity }], has: [], near: [] }), miniMapping, REFERENCE_DAY)).toThrow(CypherError);
  });

  it('refuses a name that could end a comment or a quoted name: a line break, a control character, a backslash or a backtick', () => {
    for (const id of ['x\nMATCH (n) DETACH DELETE n //', 'x\ry', 'x\u2028y', 'a`b', 'a\\u0060b']) {
      expect(() => cypherScript(exportOf({}), { ...miniMapping, id }, REFERENCE_DAY), id).toThrow(CypherError);
    }
    const unused = { ...miniMapping, entities: miniMapping.entities.map((entity) => (entity.type === 'widget' ? { ...entity, searchable: [...entity.searchable, 'absent\\u0060'] } : entity)) };
    expect(() => cypherScript(exportOf({}), unused, REFERENCE_DAY), 'a property that no record carries').toThrow(CypherError);
    const widget = miniMapping.entities.find((entity) => entity.type === 'widget');
    expect(widget).toBeDefined();
    const renamed = { ...miniMapping, entities: miniMapping.entities.map((entity) => (entity === widget ? { ...entity, label: 'Wid\\u0060get' } : entity)) };
    expect(() => cypherScript(exportOf({}), renamed, REFERENCE_DAY)).toThrow(CypherError);
  });

  it('keeps a plain value of a property that another block of the definition writes as a date', () => {
    const text = cypherScript(exportOf({ widgets: [{ widgetId: 'W1', madeOn: 'unknown' }, { widgetId: 'W2', madeOn: { $date: '2026-06-25' } }], has: [], near: [] }), miniMapping, REFERENCE_DAY);
    expect(text).toContain("madeOn: 'unknown'");
    expect(text).toContain('SET n.madeOn = CASE WHEN row.d.madeOn IS NULL THEN n.madeOn ELSE');
    expect(text).not.toContain('IS NULL THEN null');
  });

  it('puts at most a hundred rows in a statement', () => {
    const many = Array.from({ length: 250 }, (_, index) => ({ widgetId: `W${index}`, colour: 'red' }));
    const text = cypherScript(exportOf({ widgets: many, has: [], near: [] }), miniMapping, REFERENCE_DAY);
    // three statements of widgets (100, 100, 50) and one of the gadget; the relationships are empty
    expect(text.match(/^UNWIND \[$/gm)?.length).toBe(4);
  });

  it('refuses two records between the same two nodes when the relationship has no stable ID, because a second run could not be the same', () => {
    const twice = [{ f: 'W1', t: 'W2', p: {} }, { f: 'W1', t: 'W2', p: {} }];
    expect(() => cypherScript(exportOf({ near: twice }), miniMapping, REFERENCE_DAY)).toThrow(CypherError);
  });

  it('allows two records between the same two nodes when each has its own stable ID', () => {
    const twice = [{ f: 'W1', t: 'G1', p: { linkId: 'L1' } }, { f: 'W1', t: 'G1', p: { linkId: 'L2' } }];
    expect(() => cypherScript(exportOf({ has: twice }), miniMapping, REFERENCE_DAY)).not.toThrow();
  });
});

describe('the cypher command', () => {
  function run(argv: string[]) {
    const out: string[] = [];
    const err: string[] = [];
    return runCli(argv, { out: (text) => out.push(text), err: (text) => err.push(text), env: ENV, createDriver: recordingDriver().factory, today: () => new Date('2026-12-18T10:00:00Z') }).then((code) => ({ code, out, err }));
  }
  const FILES = ['--mapping', miniMappingPath, '--definition', DATED_DEFINITION];

  it('writes one script and says where, connecting nowhere', async () => {
    const out = join(scratch(), 'seed.cypher');
    const { factory, recording } = recordingDriver();
    const result = await runCli(['cypher', ...FILES, '--out', out], { out: () => undefined, err: () => undefined, env: {}, createDriver: factory });
    expect(result).toBe(0);
    expect(recording.drivers).toBe(0);
    expect(existsSync(out)).toBe(true);
    const script = readFileSync(out, 'utf8');
    expect(script).toContain('// Source: mini-demo. Seed: 7.');
    expect(script.match(/\/\/ 50 of type widget/)).not.toBeNull();
  });

  it('gives the same file for the same seed and another for another seed, whatever the day it is run', async () => {
    const [one, two, three] = [join(scratch(), 'a.cypher'), join(scratch(), 'b.cypher'), join(scratch(), 'c.cypher')];
    await run(['cypher', ...FILES, '--out', one]);
    await run(['cypher', ...FILES, '--out', two]);
    await run(['cypher', ...FILES, '--seed', '8', '--out', three]);
    expect(readFileSync(two, 'utf8')).toBe(readFileSync(one, 'utf8'));
    expect(readFileSync(three, 'utf8')).not.toBe(readFileSync(one, 'utf8'));
  });

  it.each([
    [['cypher', ...FILES]],
    [['cypher', ...FILES, '--out', 'f', '--uri', 'bolt://localhost:7687']],
    [['cypher', ...FILES, '--out', 'f', '--build-date', '2026-11-14']],
    [['cypher', ...FILES, '--out', 'f', '--reset']],
    [['cypher', '--mapping', miniMappingPath, '--out', 'f']],
  ])('prints the usage and exits 2 for %j', async (argv) => {
    const result = await run(argv);
    expect(result.code).toBe(2);
    expect(result.err.join('\n')).toContain(USAGE);
  });

  it('refuses a file that exists, and leaves it as it was', async () => {
    const out = join(scratch(), 'seed.cypher');
    writeFileSync(out, 'mine');
    const result = await run(['cypher', ...FILES, '--out', out]);
    expect(result.code).toBe(1);
    expect(result.err.join('\n')).toContain('already exists');
    expect(readFileSync(out, 'utf8')).toBe('mine');
  });

  it('refuses a definition with no reference date and writes nothing', async () => {
    const out = join(scratch(), 'seed.cypher');
    const result = await run(['cypher', '--mapping', miniMappingPath, '--definition', miniDefinitionPath, '--out', out]);
    expect(result.code).toBe(1);
    expect(result.err.join('\n')).toContain('reference_date');
    expect(existsSync(out)).toBe(false);
  });
});
