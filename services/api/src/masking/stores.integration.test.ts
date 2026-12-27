import { z } from 'zod';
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
import { ANSWER_TEXT, answeredTurn, PATHS, UNNAMED_REPLIES, type Harness } from '../testing/ai-delivery-paths.js';
import { selectiveWriter, startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { exportWebRoot } from '../testing/export-rig.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { askingWith, SENTINEL_VALUES, sentinelsIn } from '../testing/masking-sweep.js';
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

/**
 * The application over a migrated database of its own, everything it keeps kept there, for a person the policy masks or, as the control of a case, one it does not mask, who asks for no mask on every route that takes one.
 * The model writes the widget's name only in the control: under the mask a sentence that repeats a name the reads did not return is refused, and no answer would be stored.
 */
async function started(masked = true) {
  const database = await postgres.newDatabase();
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect(result.code, result.stderr).toBe(0);
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  try {
    await store.initialize();
    const person: Principal = { ...(await store.localPrincipal()), role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: false }] };
    const writer = selectiveWriter();
    /** The reads of the source that handed the application the marked value. */
    const reached = new Set<string>();
    const rig = await startDeliveryRig(writer, {
      databaseUrl: database.appUrl,
      store,
      agent: true,
      policy: masked ? createRolePolicy() : maskingPolicy(() => false),
      principals: { resolve: () => Promise.resolve(person) },
      name: () => NAME,
      tamper: (outcome, call) => {
        // the rows of the rig's paged read name their widgets themselves, so the marked value is put in place of that name
        if (outcome.status !== 'rows') return outcome;
        const rows = outcome.rows.map((row) => {
          const text = JSON.stringify(row).replaceAll('Ana Silva', NAME);
          if (text.includes(NAME)) reached.add(call.templateId);
          return z.record(z.string(), z.unknown()).parse(JSON.parse(text));
        });
        return { ...outcome, rows };
      },
    });
    if (!masked) askingWith(rig.app, false);
    const answerText = masked ? 'Widget W-1 is listed.' : ANSWER_TEXT.replace('Ana Silva', NAME);
    const script = rig.stub.script;
    rig.stub.script = (...replies) => script(...replies.map((reply) => reply.replace(ANSWER_TEXT, answerText)));
    const harness: Harness = { rig, writer, answerText };
    return { database, harness, reached };
  } catch (error) {
    // the pool of a store no application took is closed by nothing else, and the server stops under it
    await store.close();
    throw error;
  }
}

interface Row {
  readonly table: string;
  readonly text: string;
}

/** Every row of every table but those of the audit trail, whose events are read by a suite of their own. */
async function keptIn(database: TestDatabase): Promise<Row[]> {
  const tables = await rows(database.ownerUrl, "SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename NOT LIKE 'audit\\_%' ORDER BY tablename");
  const kept = [];
  for (const { tablename } of tables) {
    for (const { row } of await rows(database.ownerUrl, `SELECT row_to_json(t)::text AS row FROM "${String(tablename)}" t`)) kept.push({ table: String(tablename), text: String(row) });
  }
  return kept;
}

const leaksIn = (kept: readonly Row[]): string[] => [...new Set(kept.flatMap(({ table, text }) => sentinelsIn(`a row of ${table}`, text)))];
const tablesOf = (kept: readonly Row[]): string[] => [...new Set(kept.map(({ table }) => table))].sort();

/** The tables that hold a row once the application has started and the investigation of a case is open. */
const SET_UP = ['deployment', 'investigations', 'kysely_migration', 'kysely_migration_ee', 'kysely_migration_lock', 'kysely_migration_lock_ee', 'neburyx_setup', 'saved_views', 'sources', 'users'];

interface Expected {
  /** The reads of the source that must have returned the marked value, or the case proves nothing about it. */
  readonly reads: readonly string[];
  /** The tables the case writes beside those of the set-up. */
  readonly rows: readonly string[];
  /** The tables that hold the marked value when nothing is masked; the others keep references, counts and what the person typed. */
  readonly holds: readonly string[];
}

const TURN: Expected = { reads: ['entity-load'], rows: ['assistant_run_calls', 'assistant_runs', 'assistant_threads', 'assistant_turns'], holds: ['assistant_run_calls', 'assistant_turns'] };
const ASK: Expected = { reads: ['entity-load'], rows: ['ask_runs'], holds: [] };
const NOTES: Expected = { reads: ['entity-load-many'], rows: ['export_idempotency', 'summary_run_calls', 'summary_runs'], holds: ['export_idempotency', 'summary_run_calls'] };
const PATH_CASES: Readonly<Record<string, Expected>> = {
  '1 thread history': TURN,
  '2 thread list': TURN,
  '5 assistant turn, JSON': TURN,
  '5 assistant turn, NDJSON': TURN,
  '6 confirmation resume': { ...TURN, reads: ['entity-load', 'shared-attribute'], rows: [...TURN.rows, 'assistant_pending_confirmations'] },
  '7 stored answer text as agent context': TURN,
  '8 ask': ASK,
  '8 ask continue': { ...ASK, reads: ['shared-attribute'] },
  '9 AI notes read': NOTES,
  '10 AI notes copy': NOTES,
};
const AGENT_CASE: Expected = { reads: ['entity-load-many'], rows: ['agent_runs', 'checked_lists', 'export_idempotency'], holds: [] };

/** Drives a case for a person the policy masks, where no row may hold the value, and again unmasked, where exactly the rows that can hold it do. */
async function swept(expected: Expected, drive: (harness: Harness, masked: boolean, database: TestDatabase) => Promise<void>): Promise<void> {
  for (const masked of [true, false]) {
    const mode = masked ? 'masked' : 'unmasked';
    const { database, harness, reached } = await started(masked);
    try {
      await drive(harness, masked, database);
      expect(await harness.rig.recordsWritten(), mode).toBe(0);
      expect([...reached], `${mode}: the reads that returned the marked value`).toEqual(expect.arrayContaining([...expected.reads]));
      const kept = await keptIn(database);
      expect(tablesOf(kept), mode).toEqual([...SET_UP, ...expected.rows].sort());
      if (expected.rows.includes('assistant_turns')) expect((await rows(database.ownerUrl, 'SELECT outcome FROM assistant_turns')).map(({ outcome }) => outcome), mode).not.toContain('refused');
      if (masked) expect(leaksIn(kept)).toEqual([]);
      else expect(tablesOf(kept.filter((row) => leaksIn([row]).length > 0))).toEqual(expected.holds);
    } finally {
      await harness.rig.stop();
    }
  }
}

describe('no row the features keep in PostgreSQL holds a marked value of a person the policy masks', () => {
  it('reports a marked value that a row holds', async () => {
    const { database, harness } = await started();
    try {
      await answeredTurn(harness);
      expect(await harness.rig.recordsWritten()).toBe(0);
      expect(leaksIn(await keptIn(database))).toEqual([]);
      await rows(database.ownerUrl, 'UPDATE assistant_turns SET question_text = $1', [NAME]);
      expect(leaksIn(await keptIn(database))).toEqual([`a row of assistant_turns holds ${NAME}`]);
    } finally {
      await harness.rig.stop();
    }
  });

  it.each(PATHS)('after $name', async ({ name, prepare, healthy }) => {
    const expected = PATH_CASES[name];
    if (expected === undefined) throw new Error(`no expected reads and rows are named for ${name}`);
    await swept(expected, async (harness, masked) => {
      const perform = await prepare(harness);
      const scripted = masked ? UNNAMED_REPLIES[name] : undefined;
      if (scripted !== undefined) harness.rig.stub.script(...scripted);
      const answer = await perform();
      // the path's own check is written for the masked turn; the control's answers name the widget
      if (!masked) expect(answer.statusCode, answer.body).toBe(200);
      else if (scripted === undefined) healthy(answer);
      else expect(answer.body).toContain('"status":"answered"');
    });
  });

  it('after an agent run and its saved checked list', async () => {
    await swept(AGENT_CASE, async ({ rig }, masked, database) => {
      const runs = `/v1/agent/investigations/${rig.investigationId}/runs`;
      const begun = await rig.post(runs, { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] }, { 'idempotency-key': randomUUID() });
      const { runId } = agentRunStartResponseSchema.parse(begun.json());
      const state = async () => agentRunStatusResponseSchema.parse((await rig.get(`${runs}/${runId}`)).json()).state;
      await expect.poll(async () => ENDED.includes(await state()), { timeout: 10_000 }).toBe(true);
      expect(await state()).toBe('found-nothing');
      expect((await rig.post(`/v1/investigations/${rig.investigationId}/checked-lists`, { runId })).statusCode).toBe(201);
      expect((await rig.get(`${runs}/${runId}/result`)).statusCode).toBe(200);
      const list = await rig.get(`/v1/investigations/${rig.investigationId}/checked-list`);
      expect(list.statusCode).toBe(200);
      // the run read the entity that was selected, under the mask the case is about
      expect(list.json<{ list: { items: unknown[] } }>().list.items).toContainEqual(expect.objectContaining({ checkId: 'read-selection', figures: [{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }] }));
      expect(await rows(database.ownerUrl, 'SELECT mask FROM agent_runs')).toEqual([{ mask: masked }]);
    });
  });

  // no case above keeps an evidence pack: its table holds IDs, sizes and hashes
  it('expects rows of every feature in some case above, each of which checks its own', () => {
    expect(Object.keys(PATH_CASES)).toEqual(PATHS.map(({ name }) => name));
    const named = [...SET_UP, ...[...Object.values(PATH_CASES), AGENT_CASE].flatMap((each) => each.rows)];
    expect(named).toEqual(expect.arrayContaining(['agent_runs', 'ask_runs', 'assistant_pending_confirmations', 'assistant_run_calls', 'assistant_runs', 'assistant_threads', 'assistant_turns', 'checked_lists', 'investigations', 'summary_run_calls', 'summary_runs']));
  });
});
