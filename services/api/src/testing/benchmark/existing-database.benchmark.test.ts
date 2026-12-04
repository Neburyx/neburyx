import neo4j from 'neo4j-driver';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';
import { describe, expect, it } from 'vitest';
import { DEFAULT_BUDGETS } from '../../gate/budgets.js';
import { createSourceGate } from '../../gate/source-gate.js';
import { loadMappingFile } from '../../mapping/load.js';
import { communitySeams } from '../../seams/community-seams.js';
import { measureExisting, type ExistingPlan } from './existing-database.js';

const PLAN = process.env['NBX_EXISTING_PLAN'];
const MAPPING = process.env['NBX_EXISTING_MAPPING'];
const LOGIN = process.env['NBX_EXISTING_LOGIN'];
const RECORD = process.env['NBX_EXISTING_RECORD'];
const configured = PLAN !== undefined && MAPPING !== undefined && LOGIN !== undefined && RECORD !== undefined;

/** The two variables the source reads its login from, taken by name from a settings file and never printed. */
function loginFrom(file: string, names: readonly string[]): Record<string, string> {
  const wanted = new Set(names);
  const found: Record<string, string> = {};
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const at = line.indexOf('=');
    const key = line.slice(0, at).trim().replace(/^export\s+/, '');
    if (at > 0 && wanted.has(key)) found[key] = line.slice(at + 1).trim().replace(/^['"]|['"]$/g, '');
  }
  return found;
}

describe.skipIf(!configured)('the ranking measured by hand on an existing database (read-only, set by the environment of the run)', () => {
  it('measures each anchor and rank through the gate and writes the record outside the repository', async () => {
    if (!configured) return;
    const plan = JSON.parse(readFileSync(PLAN, 'utf8')) as ExistingPlan;
    const mapping = loadMappingFile(MAPPING);
    const source = mapping.sources.find((candidate) => candidate.id === plan.sourceId);
    if (source === undefined) throw new Error('the plan names a source the mapping does not hold');
    const env = loginFrom(LOGIN, [source.auth.usernameEnv, source.auth.passwordEnv]);
    const defaults = communitySeams();
    const parts = createSourceGate({ mapping: { sources: [source] }, env, seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: defaults.readAudit }, logger: { warn: () => undefined } });
    const driver = neo4j.driver(source.uri, neo4j.auth.basic(env[source.auth.usernameEnv] ?? '', env[source.auth.passwordEnv] ?? ''));
    try {
      const session = {
        profile: async (statement: string, parameters: Record<string, unknown>): Promise<number> => {
          const opened = driver.session({ database: source.database, defaultAccessMode: neo4j.session.READ });
          try {
            const transaction = await opened.beginTransaction({ timeout: DEFAULT_BUDGETS.timeoutMs });
            const result = await transaction.run(statement, { ...parameters, limit: neo4j.int(25), cursor: null }).finally(() => transaction.rollback());
            const walk = (plan: { dbHits: unknown; children: readonly unknown[] }): number => Number(plan.dbHits) + plan.children.reduce<number>((sum, child) => sum + walk(child as typeof plan), 0);
            return result.summary.profile === false ? 0 : walk(result.summary.profile);
          } finally {
            await opened.close();
          }
        },
      };
      const cells = await measureExisting({ gate: parts.gate, source, session }, plan, (line) => process.stdout.write(`${line}\n`));
      writeFileSync(RECORD, `${JSON.stringify({ date: new Date().toISOString(), hardware: { cores: cpus().length, memoryGb: Math.round(totalmem() / 2 ** 30) }, cells }, null, 2)}\n`);
      expect(cells.length).toBeGreaterThan(0);
    } finally {
      await driver.close();
      await parts.close();
    }
  }, 1_800_000);
});
