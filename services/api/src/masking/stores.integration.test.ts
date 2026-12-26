import { randomUUID } from 'node:crypto';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_RUN_ENDED_STATES, agentRunStartResponseSchema, agentRunStatusResponseSchema, entityViewKey } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppStore } from '../app-store.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import type { Principal } from '../seams/seams.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { answeredTurn, PATHS, UNNAMED_REPLIES } from '../testing/ai-delivery-paths.js';
import { selectiveWriter, startDeliveryRig, type DeliveryRig } from '../testing/ai-delivery-rig.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { exportWebRoot } from '../testing/export-rig.js';
import { SENTINEL_VALUES, sentinelsIn } from '../testing/masking-sweep.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };
const ENDED: readonly string[] = AGENT_RUN_ENDED_STATES;
const NAME = SENTINEL_VALUES['ownerName'] ?? '';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  removeAskFolders();
  rmSync(exportWebRoot, { recursive: true, force: true });
  clearRegisteredExtension();
});

/** The application over a migrated database of its own, everything it keeps kept there, for a person the policy masks. */
async function started() {
  const database = await postgres.newDatabase();
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect(result.code, result.stderr).toBe(0);
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  try {
    await store.initialize();
    const person: Principal = { ...(await store.localPrincipal()), role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
    const writer = selectiveWriter();
    const rig = await startDeliveryRig(writer, { databaseUrl: database.appUrl, store, agent: true, policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(person) }, name: () => NAME });
    return { database, rig, writer };
  } catch (error) {
    // the pool of a store no application took is closed by nothing else, and the server stops under it
    await store.close();
    throw error;
  }
}

/** Every row of every table but those of the audit trail, whose events are read by a suite of their own. */
async function keptIn(database: TestDatabase): Promise<{ readonly table: string; readonly text: string }[]> {
  const tables = await rows(database.ownerUrl, "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'audit\\_%' ORDER BY tablename");
  const kept = [];
  for (const { tablename } of tables) {
    for (const { row } of await rows(database.ownerUrl, `SELECT row_to_json(t)::text AS row FROM "${String(tablename)}" t`)) kept.push({ table: String(tablename), text: String(row) });
  }
  return kept;
}

const leaksIn = (kept: readonly { readonly table: string; readonly text: string }[]): string[] => [...new Set(kept.flatMap(({ table, text }) => sentinelsIn(`a row of ${table}`, text)))];
/** The tables that held a row in some case below. */
const written = new Set<string>();

/** An agent run to its end, its checked list saved and read. */
async function agentRun(rig: DeliveryRig): Promise<void> {
  const runs = `/v1/agent/investigations/${rig.investigationId}/runs`;
  const begun = await rig.post(runs, { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] }, { 'idempotency-key': randomUUID() });
  const { runId } = agentRunStartResponseSchema.parse(begun.json());
  await expect.poll(async () => ENDED.includes(agentRunStatusResponseSchema.parse((await rig.get(`${runs}/${runId}`)).json()).state), { timeout: 10_000 }).toBe(true);
  expect((await rig.post(`/v1/investigations/${rig.investigationId}/checked-lists`, { runId })).statusCode).toBe(201);
  expect((await rig.get(`${runs}/${runId}/result`)).statusCode).toBe(200);
  expect((await rig.get(`/v1/investigations/${rig.investigationId}/checked-list`)).statusCode).toBe(200);
}

describe('no row the features keep in PostgreSQL holds a marked value of a person the policy masks', () => {
  it('reports a marked value that a row holds', async () => {
    const { database, rig, writer } = await started();
    try {
      await answeredTurn({ rig, writer });
      expect(await rig.recordsWritten()).toBe(0);
      expect(leaksIn(await keptIn(database))).toEqual([]);
      await rows(database.ownerUrl, 'UPDATE assistant_turns SET question_text = $1', [NAME]);
      expect(leaksIn(await keptIn(database))).toEqual([`a row of assistant_turns holds ${NAME}`]);
    } finally {
      await rig.stop();
    }
  });

  it.each(PATHS)('after $name', async ({ name, prepare, healthy }) => {
    const { database, rig, writer } = await started();
    try {
      const perform = await prepare({ rig, writer });
      const scripted = UNNAMED_REPLIES[name];
      if (scripted === undefined) healthy(await perform());
      else {
        rig.stub.script(...scripted);
        expect((await perform()).body).toContain('"status":"answered"');
      }
      expect(await rig.recordsWritten()).toBe(0);
      const kept = await keptIn(database);
      for (const { table } of kept) written.add(table);
      expect(leaksIn(kept)).toEqual([]);
    } finally {
      await rig.stop();
    }
  });

  it('after an agent run and its saved checked list', async () => {
    const { database, rig } = await started();
    try {
      await agentRun(rig);
      expect(await rig.recordsWritten()).toBe(0);
      const kept = await keptIn(database);
      for (const { table } of kept) written.add(table);
      expect(leaksIn(kept)).toEqual([]);
    } finally {
      await rig.stop();
    }
  });

  // no case above keeps an evidence pack: its table holds IDs, sizes and hashes
  it('had rows of every feature to read in the cases above', () => {
    expect([...written]).toEqual(expect.arrayContaining(['agent_runs', 'ask_runs', 'assistant_pending_confirmations', 'assistant_run_calls', 'assistant_runs', 'assistant_threads', 'assistant_turns', 'checked_lists', 'investigations', 'summary_run_calls', 'summary_runs']));
  });
});
