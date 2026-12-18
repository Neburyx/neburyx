import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { runCli } from './cli.js';
import { readDefinition } from './definition.js';
import { writeExport } from './export.js';
import { generate } from './generate.js';
import { readMappingSource } from './mapping.js';
import { packFiles } from './packs.js';
import { readExport } from './validate.js';
import { scratch } from './testing/export-helpers.js';

const SHIPPED = ['banking-fraud', 'insurance-claims'] as const;

const smallDefinition = (pack: string): string => join(packFiles(pack).mapping, '..', 'demo-small.yaml');
const committedSeed = (pack: string): string => join(import.meta.dirname, '..', 'seeds', `${pack}.cypher`);

async function generated(pack: string): Promise<string> {
  const out = join(scratch(), 'seed.cypher');
  const code = await runCli(['cypher', '--mapping', packFiles(pack).mapping, '--definition', smallDefinition(pack), '--out', out], { out: () => undefined, err: () => undefined, env: {} });
  expect(code).toBe(0);
  return readFileSync(out, 'utf8');
}

describe.each(SHIPPED)('the small dataset of %s', (pack) => {
  it('is the committed seed, byte for byte, so a change to the definition or the generator shows up here', async () => {
    expect(readFileSync(committedSeed(pack), 'utf8'), 'regenerate it: delete the file and run `pnpm demo-graph cypher --mapping domain-packs/<pack>/neburyx.yaml --definition domain-packs/<pack>/demo-small.yaml --out tools/demo-graph/seeds/<pack>.cypher`').toBe(await generated(pack));
  });

  it('is small enough to read in a page and holds a group larger than a page of 25', () => {
    const source = readMappingSource(packFiles(pack).mapping);
    const definition = readDefinition(smallDefinition(pack), source);
    const directory = join(scratch(), 'export');
    writeExport(directory, generate(source, definition, definition.seed, '2026-09-30'));
    const data = readExport(directory);
    const nodes = data.entities.reduce((sum, entity) => sum + entity.rows.length, 0);
    const relationships = data.relationships.reduce((sum, relationship) => sum + relationship.rows.length, 0);
    expect(nodes).toBeGreaterThanOrEqual(150);
    expect(nodes).toBeLessThanOrEqual(400);
    expect(relationships).toBeLessThanOrEqual(600);
    const ends = new Map<string, number>();
    for (const relationship of data.relationships) for (const row of relationship.rows) ends.set(`${relationship.type}:${row.t}`, (ends.get(`${relationship.type}:${row.t}`) ?? 0) + 1);
    expect(Math.max(...ends.values())).toBeGreaterThan(25);
  });

  it('writes no date as a day: every date and time is a distance from the run', async () => {
    expect(await generated(pack)).not.toMatch(/\b20\d\d-\d\d-\d\d/);
  });
});

// the pages that tell a reader what the data holds: every figure in them is counted from the data the generator makes
describe('what the demo-data page says the data holds', () => {
  const page = readFileSync(join(import.meta.dirname, '..', '..', '..', 'docs', 'try-with-demo-data.md'), 'utf8');

  function data(pack: string) {
    const source = readMappingSource(packFiles(pack).mapping);
    const definition = readDefinition(smallDefinition(pack), source);
    const directory = join(scratch(), 'export');
    writeExport(directory, generate(source, definition, definition.seed, '2026-09-30'));
    const exported = readExport(directory);
    const edges = (type: string) => exported.relationships.find((relationship) => relationship.type === type)?.rows ?? [];
    const idOf = (type: string): string => source.entities.find((entity) => entity.type === type)?.stableId ?? '';
    const into = (type: string, target: string) => edges(type).filter((row) => row.t === target).map((row) => row.f);
    return { exported, edges, into, idOf, nodes: exported.entities.reduce((sum, entity) => sum + entity.rows.length, 0) };
  }

  it('gives the count of nodes that the load check prints, for each pack', () => {
    expect(data('banking-fraud').nodes).toBe(192);
    expect(data('insurance-claims').nodes).toBe(266);
    expect(page).toContain('```text\nnodes\n192\n```');
    expect(page).toContain('or `266` for the insurance pack');
  });

  it('describes the banking data as it is: a group of six on one device and one address, a hub of forty, a loop of three, and the relationship ends of the first account', () => {
    const { edges, into } = data('banking-fraud');
    const ring = ['AC-0000050', 'AC-0000051', 'AC-0000052', 'AC-0000053', 'AC-0000054', 'AC-0000055'];
    expect(into('USES_DEVICE', 'DV-000010').sort()).toEqual(ring);
    expect(into('CONNECTS_FROM', 'ip-00010').sort()).toEqual(ring);
    expect(into('USES_DEVICE', 'DV-000000')).toHaveLength(40);
    expect(into('CONNECTS_FROM', 'ip-00000').length).toBeGreaterThan(25);
    const transfers = edges('TRANSFERRED_TO').map((row) => `${row.f}>${row.t}`);
    for (const hop of ['AC-0000040>AC-0000041', 'AC-0000041>AC-0000042', 'AC-0000042>AC-0000040']) expect(transfers).toContain(hop);
    const first = 'AC-0000050';
    const ends = (type: string): number => edges(type).filter((row) => row.f === first || row.t === first).length;
    expect([ends('USES_DEVICE'), ends('CONNECTS_FROM'), ends('INITIATED')]).toEqual([2, 2, 11]);
    for (const text of ['`AC-0000050` to `AC-0000055`', '`DV-000010`', '`ip-00010`', 'Forty accounts use one device, `DV-000000`', '2 devices, 2 addresses and 11 transactions', '`AC-0000040` sends to `AC-0000041`']) expect(page, text).toContain(text);
  });

  it('describes the insurance data as it is: three groups of four at an address, two groups of four on a phone, and a phone of thirty', () => {
    const { into } = data('insurance-claims');
    expect(into('LIVES_AT', 'AD-00020').sort()).toEqual(['CT-00010', 'CT-00011', 'CT-00012', 'CT-00013']);
    expect(into('LIVES_AT', 'AD-00021').sort()).toEqual(['CT-00014', 'CT-00015', 'CT-00016', 'CT-00017']);
    expect(into('LIVES_AT', 'AD-00022').sort()).toEqual(['CT-00018', 'CT-00019', 'CT-00020', 'CT-00021']);
    expect(into('REACHED_AT', '+1-555-000005').sort()).toEqual(['CT-00010', 'CT-00011', 'CT-00012', 'CT-00013']);
    expect(into('REACHED_AT', '+1-555-000006').sort()).toEqual(['CT-00014', 'CT-00015', 'CT-00016', 'CT-00017']);
    const hub = into('REACHED_AT', '+1-555-000000').sort();
    expect([hub.length, hub[0], hub.at(-1)]).toEqual([30, 'CT-00020', 'CT-00049']);
    for (const text of ['`AD-00020`', '`AD-00021`', '`AD-00022`', '`+1-555-000005`', '`+1-555-000006`', 'thirty claimants, `CT-00020` to `CT-00049`']) expect(page, text).toContain(text);
  });
});
