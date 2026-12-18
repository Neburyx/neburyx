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
