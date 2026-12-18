import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { numberOf, query, startNeo4j, type RunningNeo4j } from './testing/container.js';

let server: RunningNeo4j;

beforeAll(async () => {
  server = await startNeo4j();
});

afterAll(async () => {
  await server?.stop();
});

/** The statements of a seed script, as `cypher-shell` runs them: a statement ends with a semicolon at the end of a line; `//` lines and the `:param` line are not statements. */
function statementsOf(path: string): string[] {
  const lines = readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => !line.startsWith('//') && !line.startsWith(':param'));
  return lines
    .join('\n')
    .split(/;[ \t]*(?:\n|$)/)
    .map((text) => text.trim())
    .filter((text) => text !== '');
}

/** What `:param now => datetime();` sets: the moment of the run, held by the server. */
async function now(): Promise<unknown> {
  const rows = await query(server, 'RETURN datetime() AS now');
  return rows[0]?.['now'];
}

async function load(path: string): Promise<void> {
  const moment = await now();
  for (const statement of statementsOf(path)) await query(server, statement, { now: moment });
}

async function counts(): Promise<{ nodes: number; relationships: number }> {
  const nodes = await query(server, 'MATCH (n) RETURN count(n) AS c');
  const relationships = await query(server, 'MATCH ()-[r]->() RETURN count(r) AS c');
  return { nodes: numberOf(nodes[0]?.['c']), relationships: numberOf(relationships[0]?.['c']) };
}

/** Per pack: the committed seed, its counts, and the relationship types that carry a date the app's expansion window reads, with the property. */
const packs = [
  { pack: 'banking-fraud' as const, nodes: 192, relationships: 333, dated: [['USES_DEVICE', 'lastSeen'], ['CONNECTS_FROM', 'lastSeen'], ['INITIATED', 'initiatedAt'], ['TRANSFERRED_TO', 'transferredAt']] },
  { pack: 'insurance-claims' as const, nodes: 266, relationships: 318, dated: [['FILED_BY', 'filedAt']] },
];

describe('the committed demo seed scripts, loaded into a real Neo4j', () => {
  for (const { pack, nodes, relationships, dated } of packs) {
    describe(pack, () => {
      const seed = (): string => join(import.meta.dirname, '..', 'seeds', `${pack}.cypher`);

      it('makes the documented number of nodes and relationships, and a second load adds none', async () => {
        await query(server, 'MATCH (n) DETACH DELETE n');
        await load(seed());
        expect(await counts()).toEqual({ nodes, relationships });
        await load(seed());
        expect(await counts()).toEqual({ nodes, relationships });
      });

      it('puts the newest date of each dated relationship type inside the last seven days, and none in the future', async () => {
        await query(server, 'MATCH (n) DETACH DELETE n');
        await load(seed());
        for (const [type, property] of dated) {
          const rows = await query(server, `MATCH ()-[r:\`${type}\`]->() WHERE r.\`${property}\` IS NOT NULL RETURN max(r.\`${property}\`) AS newest, datetime() AS now`);
          const newest = rows[0]?.['newest'] as { toString(): string } | null | undefined;
          expect(newest, `${type} has dated rows`).toBeTruthy();
          const inWindow = await query(server, `MATCH ()-[r:\`${type}\`]->() WHERE r.\`${property}\` >= datetime() - duration({days: 7}) AND r.\`${property}\` <= datetime() + duration({minutes: 1}) RETURN count(r) AS c`);
          expect(numberOf(inWindow[0]?.['c']), `${type} has a row inside the last seven days`).toBeGreaterThan(0);
          const future = await query(server, `MATCH ()-[r:\`${type}\`]->() WHERE r.\`${property}\` > datetime() + duration({minutes: 1}) RETURN count(r) AS c`);
          expect(numberOf(future[0]?.['c']), `${type} has no row in the future`).toBe(0);
        }
      });
    });
  }
});
