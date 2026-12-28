import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFileSync, mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuditEvent } from '@neburyx/contracts';
import { createAgentRuns, createPgAgentRunStore, DecisionNotRecordedError, createPgRunAuditReader, runTraceOf, DEFAULT_RUN_LIMITS, type AgentRunStore, type RunPlan } from '@neburyx/ee-ask';
import { ELEMENT, hostRig } from '../../../../ee/assistant-agent/src/testing/host-rig.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { attempt, fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };

const OWNER = '0192f000-0000-7000-8000-000000000001';
const OTHER = '0192f000-0000-7000-8000-000000000002';
const FIRST = '0192f000-0000-7000-8000-0000000000a1';
const SECOND = '0192f000-0000-7000-8000-0000000000a2';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
});

const migrateOn = (database: TestDatabase, extensionLoader: ExtensionLoader) => runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader });
const loaderOf = (directory: string): ExtensionLoader => ({ load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: directory }) });
const WAIT_COLUMNS = ['wait_id', 'wait_step_key', 'wait_tool', 'wait_position', 'wait_max_reads', 'wait_reads_left'] as const;
/**
 * A released run written as a copy of the image before a later column would write it: the store of this build names every column, so a row of the older schema is written with the columns that schema has.
 */
const insertBefore = async (database: TestDatabase, kept: ReturnType<typeof run>): Promise<void> => {
  await rows(
    database.ownerUrl,
    `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, owner_id, lease_until, step_summary, released)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'running', $9, $10, $11, $12, $13, now(), now() + interval '1 minute', $14, now() + interval '1 minute', $15::jsonb, true)`,
    [kept.id, kept.userId, kept.investigationId, kept.sourceId, kept.mask, kept.policyVersion, kept.mappingVersion, kept.planVersion, kept.limits.reads, kept.limits.timeMs, kept.limits.steps, kept.limits.rows, kept.limits.references, kept.ownerId, JSON.stringify(kept.summary)],
  );
};

const waitColumns = async (database: TestDatabase, id: string) => (await rows(database.ownerUrl, `SELECT ${WAIT_COLUMNS.join(', ')} FROM agent_runs WHERE id = $1`, [id]))[0];
const NO_WAIT = Object.fromEntries(WAIT_COLUMNS.map((column) => [column, null]));

/** A migrated database holding two people, a source and two open investigations of the first person. */
async function seeded(database?: TestDatabase, extensionLoader: ExtensionLoader = loader): Promise<TestDatabase> {
  database ??= await postgres.newDatabase();
  const result = await migrateOn(database, extensionLoader);
  expect([result.code, result.stderr]).toEqual([0, '']);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ('${OWNER}', 'issuer', 'one', 'One'), ('${OTHER}', 'issuer', 'two', 'Two')`);
  await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('alpha', 'alpha', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')`);
  for (const id of [FIRST, SECOND]) await rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title) VALUES ('${id}', 'alpha', 'i', '${OWNER}', 'Account')`);
  return database;
}

const contextOf = (database: TestDatabase) => ({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: () => randomUUID(), onConnectionError: () => undefined });



const LIMITS = { reads: 40, timeMs: 60_000, steps: 20, rows: 2_000, references: 2_000 };
const SUMMARY = [{ key: 'look', producesLeads: false, state: 'not run' as const }];
const run = (over: Partial<Parameters<AgentRunStore['insert']>[0]> = {}) => ({ id: randomUUID(), userId: OWNER, investigationId: FIRST, sourceId: 'alpha', mask: false, policyVersion: 'p1', mappingVersion: 'm1', planVersion: 'plan.1', limits: LIMITS, ownerId: 'owner-a', summary: SUMMARY, ...over });
const USAGE = { reads: 2, steps: 1, rows: 5, refusedSteps: 0, modelCalls: 0, completedCalls: 1 };
const waitOf = (over: Partial<Parameters<AgentRunStore['enterWait']>[3]> = {}) => ({ id: randomUUID(), stepKey: 'look', tool: 'pack_pattern_0', position: 0, maxReads: 4, readsLeft: 30, ...over });

async function withStores<T>(database: TestDatabase, work: (first: AgentRunStore & { close(): Promise<void> }, second: AgentRunStore & { close(): Promise<void> }) => Promise<T>): Promise<T> {
  const first = createPgAgentRunStore(contextOf(database));
  const second = createPgAgentRunStore(contextOf(database));
  try {
    return await work(first, second);
  } finally {
    await Promise.all([first.close(), second.close()]);
  }
}

const count = async (database: TestDatabase, where = 'true'): Promise<number> => Number((await rows(database.ownerUrl, `SELECT count(*)::int AS n FROM agent_runs WHERE ${where}`))[0]?.['n']);

describe('the table of the agent runs', () => {
  it('has the columns of the record and none that can hold a value, a title or a text', async () => {
    const database = await seeded();
    const columns = (await rows(database.ownerUrl, `SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'agent_runs' ORDER BY ordinal_position`)).map((row) => String(row['column_name']));
    expect(columns).toEqual([
      'id', 'user_id', 'investigation_id', 'source_id', 'mask', 'policy_version', 'mapping_version', 'plan_version', 'state', 'cause', 'closing_state', 'closing_cause',
      'limit_reads', 'limit_time_ms', 'limit_steps', 'limit_rows', 'limit_references', 'usage_reads', 'usage_steps', 'usage_rows', 'usage_refused_steps', 'usage_model_calls', 'completed_calls',
      'released', 'started_at', 'deadline_at', 'ended_at', 'expires_at', 'owner_id', 'lease_until', 'cancel_requested', 'wait_started_at', 'wait_expires_at', 'waited_ms', 'wait_decision', 'step_summary', 'steps', 'leads', 'close_logged', 'expiry_logged', 'expiry_claim_until', 'pattern_list_version',
      'wait_id', 'wait_step_key', 'wait_tool', 'wait_position', 'wait_max_reads', 'wait_reads_left', 'patterns_considered', 'hidden_types',
    ]);
  });

  it('keeps one run in progress a person: a second insert of the person is busy and names the first run, on one copy or two at the same time', async () => {
    const database = await seeded();
    await withStores(database, async (first, second) => {
      const one = run();
      const other = run({ investigationId: SECOND });
      const results = await Promise.all([first.insert(one), second.insert(other)]);
      expect(results.map((result) => result.status).sort()).toEqual(['busy', 'inserted']);
      const winner = results[0]?.status === 'inserted' ? one : other;
      const busy = results.find((result) => result.status === 'busy');
      expect(busy).toEqual({ status: 'busy', runId: winner.id });
      expect(await first.insert(run({ userId: OTHER }))).toEqual({ status: 'inserted' });
    });
    expect(await count(database, `user_id = '${OWNER}'`)).toBe(1);
    expect(await attempt(database.ownerUrl, `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, owner_id, lease_until, step_summary) VALUES ($1, '${OWNER}', '${FIRST}', 'alpha', false, 'p', 'm', 'v', 'waiting', 1, 1, 1, 1, 1, now(), now(), 'o', now(), '[]')`, [randomUUID()])).not.toBe('allowed');
  });

  it('frees the person for the next run when the first one has its final state', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      const first = run();
      await store.insert(first);
      expect(await store.release(first.id, 'owner-a')).toBe(true);
      expect(await store.claimEnd(first.id, 'owner-a', 'finished', undefined)).toBe(true);
      expect((await store.get(first.id))?.state).toBe('running');
      expect(await store.finalize(first.id, 'owner-a', { state: 'finished', cause: undefined, clearRecord: false, expiresInMs: 1000, summary: SUMMARY, usage: USAGE })).toBe(true);
      expect(await store.get(first.id)).toMatchObject({ state: 'finished', closing: undefined, usage: USAGE, released: true });
      expect(await store.insert(run())).toEqual({ status: 'inserted' });
    });
  });

  it('writes only for the owner that holds an unlapsed lease: another owner, a lapsed lease and a claimed run change nothing', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      const held = run();
      await store.insert(held);
      expect(await store.release(held.id, 'owner-b')).toBe(false);
      expect(await store.release(held.id, 'owner-a')).toBe(true);
      expect(await store.release(held.id, 'owner-a')).toBe(false);
      expect(await store.progress(held.id, 'owner-b', USAGE, SUMMARY)).toBe(false);
      expect(await store.progress(held.id, 'owner-a', USAGE, SUMMARY)).toBe(true);
      expect(await store.renew(held.id, 'owner-b')).toBe(false);
      expect(await store.renew(held.id, 'owner-a')).toBe(true);
      expect(await store.claimEnd(held.id, 'owner-b', 'failed', 'restart')).toBe(false);
      expect(await store.claimEnd(held.id, 'owner-a', 'cancelled', 'cancelled-by-user')).toBe(true);
      expect(await store.claimEnd(held.id, 'owner-a', 'failed', 'store')).toBe(false);
      expect(await store.progress(held.id, 'owner-a', USAGE, SUMMARY)).toBe(false);
      expect((await store.get(held.id))?.closing).toEqual({ state: 'cancelled', cause: 'cancelled-by-user' });
      expect(await store.amendEnd(held.id, 'owner-b', 'cancelled', 'access-lost')).toBe(false);
      expect(await store.amendEnd(held.id, 'owner-a', 'cancelled', 'access-lost')).toBe(true);
      expect((await store.get(held.id))?.closing).toEqual({ state: 'cancelled', cause: 'access-lost' });
      await rows(database.ownerUrl, `UPDATE agent_runs SET lease_until = now() - interval '1 second' WHERE id = '${held.id}'`);
      expect(await store.renew(held.id, 'owner-a')).toBe(false);
      expect(await store.amendEnd(held.id, 'owner-a', 'finished', undefined)).toBe(false);
      expect(await store.finalize(held.id, 'owner-b', { state: 'cancelled', cause: 'cancelled-by-user', clearRecord: true, expiresInMs: 1000, summary: SUMMARY, usage: USAGE })).toBe(false);
    });
  });

  it('deletes a row only while it was never released, and clears the record of a run that ended without a result', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      const never = run();
      await store.insert(never);
      expect(await store.remove(never.id, 'owner-b')).toBe(false);
      expect(await store.remove(never.id, 'owner-a')).toBe(true);
      expect(await store.get(never.id)).toBeUndefined();
      const ended = run({ userId: OTHER, investigationId: SECOND });
      await store.insert(ended);
      await store.release(ended.id, 'owner-a');
      expect(await store.remove(ended.id, 'owner-a')).toBe(false);
      await rows(database.ownerUrl, `UPDATE agent_runs SET steps = '[{"x":1}]'::jsonb, leads = '{"y":1}'::jsonb WHERE id = '${ended.id}'`);
      await store.claimEnd(ended.id, 'owner-a', 'cancelled', 'cancelled-by-user');
      await store.finalize(ended.id, 'owner-a', { state: 'cancelled', cause: 'cancelled-by-user', clearRecord: true, expiresInMs: 600_000, summary: SUMMARY, usage: USAGE });
      const [stored] = await rows(database.ownerUrl, `SELECT steps, leads, expires_at IS NOT NULL AS expires FROM agent_runs WHERE id = '${ended.id}'`);
      expect(stored).toEqual({ steps: [], leads: null, expires: true });
    });
  });

  it('appends the entries and sets the leads of a run only for the owner of an unlapsed lease, keeps them for a result and clears them without one', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      const kept = run();
      await store.insert(kept);
      await store.release(kept.id, 'owner-a');
      const entry = (stepId: string) => ({ stepId, tool: 'a_tool', kind: 'read' as const, outcome: 'ok' as const, coverage: ['exact' as const], cost: { reads: 1, pages: 1, rows: 3, timeMs: 2 }, references: ['ref-1'] });
      expect(await store.appendEntry(kept.id, 'owner-b', entry('s0'))).toBe(false);
      expect(await store.appendEntry(kept.id, 'owner-a', entry('s1'))).toBe(true);
      expect(await store.appendEntry(kept.id, 'owner-a', entry('s2'))).toBe(true);
      expect(await store.setLeads(kept.id, 'owner-b', [])).toBe(false);
      expect(await store.setLeads(kept.id, 'owner-a', [{ reason: 'partly-read', references: ['ref-1'] }])).toBe(true);
      expect((await store.get(kept.id))?.entries.map((each) => each.stepId)).toEqual(['s1', 's2']);
      await store.claimEnd(kept.id, 'owner-a', 'finished', undefined);
      expect(await store.appendEntry(kept.id, 'owner-a', entry('s3'))).toBe(false);
      await store.finalize(kept.id, 'owner-a', { state: 'finished', cause: undefined, clearRecord: false, expiresInMs: 86_400_000, summary: SUMMARY, usage: USAGE });
      expect(await store.get(kept.id)).toMatchObject({ recordCleared: false, leads: [{ reason: 'partly-read', references: ['ref-1'] }] });
    });
  });

  it('records a cancel and a decision on the row by compare-and-set: one decision wins, a cancel in a wait decides it, and a claimed marker honours the flag', async () => {
    const database = await seeded();
    await withStores(database, async (store, other) => {
      const waiting = run();
      await store.insert(waiting);
      await store.release(waiting.id, 'owner-a');
      const wait = waitOf();
      expect(await store.requestDecision(waiting.id, wait.id, 'confirm')).toEqual({ won: false, reason: 'not-waiting' });
      expect(await store.enterWait(waiting.id, 'owner-a', 600_000, wait)).toBe(true);
      const winners = (await Promise.all([store.requestDecision(waiting.id, wait.id, 'confirm'), other.requestDecision(waiting.id, wait.id, 'decline')])).map((each) => each.won);
      expect(winners.filter(Boolean)).toHaveLength(1);
      expect((await store.get(waiting.id))?.waitDecision).toBe(winners[0] ? 'confirm' : 'decline');
      expect(await store.requestCancel(waiting.id)).toBe(true);
      expect((await store.get(waiting.id))?.waitDecision).toBe(winners[0] ? 'confirm' : 'decline');
      expect(await store.leaveWait(waiting.id, 'owner-a', winners[0] ? 'confirm' : 'decline')).toBe(true);
      expect((await store.get(waiting.id))?.waitDecision).toBeUndefined();
      const cancelled = run({ investigationId: SECOND, userId: OTHER });
      await store.insert(cancelled);
      await store.release(cancelled.id, 'owner-a');
      const cancelledWait = waitOf();
      await store.enterWait(cancelled.id, 'owner-a', 600_000, cancelledWait);
      expect(await store.requestCancel(cancelled.id)).toBe(true);
      expect(await store.requestDecision(cancelled.id, cancelledWait.id, 'confirm')).toEqual({ won: false, reason: 'ended' });
      expect((await store.get(cancelled.id))).toMatchObject({ cancelRequested: true, waitDecision: 'cancel' });
      await rows(database.ownerUrl, `UPDATE agent_runs SET lease_until = now() - interval '1 second' WHERE id = '${cancelled.id}'`);
      expect(await other.takeOver(cancelled.id, 'owner-c')).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user', closeLogged: false, expiryLogged: false });
    });
  });

  it('takes a lapsed run over by one compare-and-set, across two stores and two real processes, and writes exactly one closing event', async () => {
    const database = await seeded();
    const id = randomUUID();
    await withStores(database, async (store) => {
      await store.insert(run({ id }));
      await store.release(id, 'owner-a');
    });
    await rows(database.ownerUrl, `UPDATE agent_runs SET lease_until = now() - interval '1 second' WHERE id = '${id}'`);
    const script = join(mkdtempSync(join(tmpdir(), 'neburyx-reaper-')), 'reap.mjs');
    const dist = new URL('../../../../ee/ask/dist/index.js', import.meta.url).href;
    writeFileSync(
      script,
      `import { randomUUID } from 'node:crypto';
const { createAgentRuns, createPgAgentRunStore, DEFAULT_RUN_LIMITS } = await import(${JSON.stringify(dist)});
const store = createPgAgentRunStore({ databaseUrl: process.env.DB_URL, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: () => randomUUID(), onConnectionError: () => undefined });
const events = [];
const agent = createAgentRuns({ store, durable: () => ({ record: async (event) => void events.push(event) }), queue: () => undefined, resolveScope: async () => ({ status: 'not-available' }), createDispatch: () => { throw new Error('no dispatch'); }, limits: DEFAULT_RUN_LIMITS, ownerId: process.env.OWNER, runEvents: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }) });
await new Promise((resolve) => setTimeout(resolve, Math.max(0, Number(process.env.AT) - Date.now())));
const reaped = await agent.reap();
process.stdout.write(JSON.stringify({ reaped, events: events.map((event) => event.detail.run) }));
await store.close();
`,
    );
    const at = Date.now() + 1500;
    const child = (owner: string) => promisify(execFile)(process.execPath, [script], { env: { ...process.env, DB_URL: database.appUrl, OWNER: owner, AT: String(at) } }).then((done) => JSON.parse(done.stdout) as { reaped: number; events: { state: string; cause: string }[] });
    const inProcess = withStores(database, async (store) => {
      const events: unknown[] = [];
      const agent = createAgentRuns({ store, durable: () => ({ record: async (event: { detail?: unknown }) => void events.push((event.detail as { run: unknown }).run) }) as never, queue: () => undefined, resolveScope: () => Promise.resolve({ status: 'not-available' }), createDispatch: () => { throw new Error('no dispatch'); }, limits: DEFAULT_RUN_LIMITS, ownerId: 'owner-c', runEvents: async () => ({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }) });
      await new Promise((resolve) => setTimeout(resolve, Math.max(0, at - Date.now())));
      return { reaped: await agent.reap(), events };
    });
    const results = await Promise.all([child('owner-p1'), child('owner-p2'), inProcess]);
    expect(results.map((result) => result.reaped).sort()).toEqual([0, 0, 1]);
    const stored = results.flatMap((result) => result.events) as { phase: string }[];
    expect(stored.filter((event) => event.phase === 'closed')).toHaveLength(1);
    expect(stored.filter((event) => event.phase === 'expired')).toHaveLength(1);
    const [row] = await rows(database.ownerUrl, `SELECT state, cause, closing_state FROM agent_runs WHERE id = '${id}'`);
    expect(row).toEqual({ state: 'failed', cause: 'restart', closing_state: null });
  });

  it('is removed when its investigation is closed, archived or soft-deleted, a run in progress included, and leaves the runs of other investigations', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      for (const [change, investigationId] of [["status = 'closed'", FIRST], ["status = 'archived'", FIRST], ['deleted_at = now()', FIRST]] as const) {
        await rows(database.ownerUrl, `UPDATE investigations SET status = 'open', deleted_at = NULL WHERE id IN ('${FIRST}', '${SECOND}')`);
        const progress = run({ investigationId });
        const elsewhere = run({ investigationId: SECOND, userId: OTHER });
        await store.insert(progress);
        await store.insert(elsewhere);
        await store.release(progress.id, 'owner-a');
        expect(await count(database)).toBe(2);
        await rows(database.ownerUrl, `UPDATE investigations SET ${change} WHERE id = '${investigationId}'`);
        expect([change, (await store.get(progress.id)) === undefined, (await store.get(elsewhere.id)) !== undefined]).toEqual([change, true, true]);
        await rows(database.ownerUrl, `DELETE FROM agent_runs`);
      }
    });
  });

  it('removes the rows past their expiry with the rows of the hook in one transaction, and a failing hook removes nothing', async () => {
    const database = await seeded();
    await rows(database.ownerUrl, `CREATE TABLE continuation_probe (run_id uuid NOT NULL)`);
    await rows(database.ownerUrl, `GRANT SELECT, INSERT, DELETE ON continuation_probe TO ${database.appRole}`);
    await withStores(database, async (store) => {
      const gone = run();
      const kept = run({ investigationId: SECOND, userId: OTHER });
      for (const each of [gone, kept]) {
        await store.insert(each);
        await store.release(each.id, 'owner-a');
        await store.claimEnd(each.id, 'owner-a', 'finished', undefined);
        await store.finalize(each.id, 'owner-a', { state: 'finished', cause: undefined, clearRecord: false, expiresInMs: 60_000, summary: SUMMARY, usage: USAGE });
      }
      await rows(database.ownerUrl, `INSERT INTO continuation_probe VALUES ('${gone.id}')`);
      await rows(database.ownerUrl, `UPDATE agent_runs SET expires_at = now() - interval '1 second' WHERE id = '${gone.id}'`);
      expect((await store.expired()).map((row) => row.id)).toEqual([gone.id]);
      expect(await store.removeExpired([kept.id])).toEqual([]);
      await expect(store.removeExpired([gone.id], async (ids, query) => { await query('DELETE FROM continuation_probe WHERE run_id = ANY($1::uuid[])', [ids]); throw new Error('hook'); })).rejects.toThrow();
      expect(await count(database)).toBe(2);
      expect(await rows(database.ownerUrl, 'SELECT run_id FROM continuation_probe')).toHaveLength(1);
      // a statement of the hook that fails and is not passed on aborts the transaction: the COMMIT answers ROLLBACK and nothing was removed
      await expect(store.removeExpired([gone.id], async (_ids, query) => void (await query('SELECT 1 / 0').catch(() => undefined)))).rejects.toThrow();
      expect(await count(database)).toBe(2);
      const removed = await store.removeExpired([gone.id, kept.id], async (ids, query) => void (await query('DELETE FROM continuation_probe WHERE run_id = ANY($1::uuid[])', [ids])));
      expect(removed.map((row) => row.id)).toEqual([gone.id]);
      expect(removed[0]?.recordCleared).toBe(false);
      expect(await count(database)).toBe(1);
      expect(await rows(database.ownerUrl, 'SELECT run_id FROM continuation_probe')).toHaveLength(0);
      expect((await store.expired()).map((row) => row.id)).toEqual([]);
      expect(await store.removeExpired([kept.id])).toEqual([]);
    });
  });

  it('refuses a start on a deleted investigation and on a closed one with two different answers, and an insert that overlaps a close leaves no run behind', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      await rows(database.ownerUrl, `UPDATE investigations SET status = 'closed' WHERE id = '${FIRST}'`);
      expect(await store.insert(run())).toEqual({ status: 'unavailable', reason: 'closed' });
      await rows(database.ownerUrl, `UPDATE investigations SET deleted_at = now() WHERE id = '${FIRST}'`);
      expect(await store.insert(run())).toEqual({ status: 'unavailable', reason: 'missing' });
      expect(await store.insert(run({ investigationId: '0192f000-0000-7000-8000-0000000000ff' }))).toEqual({ status: 'unavailable', reason: 'missing' });
    });
    const owner = new pg.Client({ connectionString: database.ownerUrl });
    await owner.connect();
    await owner.query('BEGIN');
    await owner.query(`UPDATE investigations SET status = 'closed' WHERE id = '${SECOND}'`);
    await withStores(database, async (store) => {
      const pending = store.insert(run({ investigationId: SECOND }));
      await new Promise((resolve) => setTimeout(resolve, 300));
      await owner.query('COMMIT');
      expect(await pending).toEqual({ status: 'unavailable', reason: 'closed' });
    });
    await owner.end();
    expect(await count(database)).toBe(0);
  });

  it('stores the closing and the expiry event in the transaction of their marks: once for two copies, never after a failed write, nothing for a stale owner', async () => {
    const database = await seeded();
    const store = (event: string) => async (transaction?: { query(text: string, values?: readonly unknown[]): Promise<unknown> }) => {
      await transaction?.query("SELECT public.audit_append($1, $2, 'system', $3, 'success', NULL, NULL, NULL, NULL, 't', NULL)", [randomUUID(), OWNER, event]);
    };
    const events = async (action: string) => (await rows(database.ownerUrl, `SELECT id FROM audit_events WHERE action = '${action}'`)).length;
    await withStores(database, async (first, second) => {
      const held = run();
      await first.insert(held);
      await first.release(held.id, 'owner-a');
      await first.claimEnd(held.id, 'owner-a', 'cancelled', 'cancelled-by-user');
      expect(await first.logClose(held.id, 'owner-b', store('agent.run.closed'))).toBe('lost');
      await expect(first.logClose(held.id, 'owner-a', async (transaction) => { await store('agent.run.closed')(transaction); throw new Error('write failed'); })).rejects.toMatchObject({ code: 'AGENT_RUN_STORE_FAILED' });
      expect(await events('agent.run.closed')).toBe(0);
      expect((await first.get(held.id))?.closeLogged).toBe(false);
      expect(await Promise.all([first.logClose(held.id, 'owner-a', store('agent.run.closed')), second.logClose(held.id, 'owner-a', store('agent.run.closed'))])).toEqual(expect.arrayContaining(['logged', 'already']));
      expect(await events('agent.run.closed')).toBe(1);
      expect(await Promise.all([first.logExpiry(held.id, 'owner-a', store('agent.run.expired')), second.logExpiry(held.id, 'owner-a', store('agent.run.expired'))])).toEqual(expect.arrayContaining(['logged', 'already']));
      expect(await events('agent.run.expired')).toBe(1);
      await first.finalize(held.id, 'owner-a', { state: 'cancelled', cause: 'cancelled-by-user', clearRecord: true, expiresInMs: 600_000, summary: SUMMARY, usage: USAGE });
      expect(await first.get(held.id)).toMatchObject({ closeLogged: true, expiryLogged: true });
    });
  });

  it('reads the events of a run by its trace, counts distinct steps apart from refused ones, and fails with the fixed error on a malformed event', async () => {
    const database = await seeded();
    const id = randomUUID();
    const insert = (action: string, detail: unknown, trace = runTraceOf(id)) => rows(database.ownerUrl, `INSERT INTO audit_events (id, actor_id, actor_role, action, result, trace_id, detail) VALUES ('${randomUUID()}', '${OWNER}', 'system', '${action}', 'success', '${trace}', '${JSON.stringify(detail)}'::jsonb)`);
    const step = (stepId: string, outcome: string, reads = 1) => ({ step: { stepId, dispatchId: `d-${stepId}`, tool: 'lookup', kind: 'read', outcome, ...(outcome === 'ok' ? { operation: 'read' } : {}), cost: { reads, pages: 0, rows: 0, timeMs: 1 } } });
    const reader = createPgRunAuditReader(contextOf(database));
    try {
      expect(await reader.read(id)).toEqual({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 });
      await insert('agent.run.started', { run: { phase: 'started', runId: id, planVersion: 'plan.1', limits: LIMITS, versions: { policy: 'p1', mapping: 'm1', mask: false } } });
      await insert('assistant.turn.step', step('s1', 'ok'));
      await insert('assistant.turn.step', step('s1', 'ok'));
      await insert('assistant.turn.step', step('s2', 'ok'));
      await insert('assistant.turn.step', step('s3', 'refused', 0));
      await insert('assistant.turn.step', step('other', 'ok'), runTraceOf(randomUUID()));
      expect(await reader.read(id)).toMatchObject({ started: { atMs: expect.any(Number) }, closed: undefined, steps: 2, refusedSteps: 1, duplicateSteps: 1 });
      await insert('agent.run.closed', { run: { phase: 'closed', runId: id, state: 'finished', steps: 2, refusedSteps: 1, cost: { reads: 2, rows: 0, timeMs: 3, modelCalls: 0 } } });
      expect(await reader.read(id)).toMatchObject({ closed: { steps: 2, refusedSteps: 1, unconfirmedSteps: 0 } });
      await insert('assistant.turn.step', { step: { stepId: 'bad' } });
      await expect(reader.read(id)).rejects.toMatchObject({ code: 'AGENT_RUN_STORE_FAILED' });
    } finally {
      await reader.close();
    }
  });

  it('rejects a step summary that is not a list of entries when a row is read, with the fixed error', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      const held = run();
      await store.insert(held);
      await rows(database.ownerUrl, `UPDATE agent_runs SET step_summary = '[{"key":"look","state":"exploded"}]'::jsonb WHERE id = '${held.id}'`);
      await expect(store.get(held.id)).rejects.toMatchObject({ code: 'AGENT_RUN_STORE_FAILED' });
    });
  });

  it('writes the summary with the wait it leaves, in the same statement, and keeps the completed calls through progress and finalize', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      const held = run();
      await store.insert(held);
      await store.release(held.id, 'owner-a');
      const wait = waitOf();
      await store.enterWait(held.id, 'owner-a', 600_000, wait);
      await store.requestDecision(held.id, wait.id, 'decline');
      const declined = [{ key: 'look', producesLeads: false, state: 'not run' as const, reason: 'declined' as const }];
      expect(await store.leaveWait(held.id, 'owner-a', 'decline', declined)).toBe(true);
      expect((await store.get(held.id))?.summary).toEqual(declined);
      await store.progress(held.id, 'owner-a', USAGE, declined);
      expect((await store.get(held.id))?.usage.completedCalls).toBe(1);
      await store.claimEnd(held.id, 'owner-a', 'limit-reached', 'steps');
      await store.finalize(held.id, 'owner-a', { state: 'limit-reached', cause: 'steps', clearRecord: false, expiresInMs: 600_000, summary: declined, usage: { ...USAGE, completedCalls: 3 } });
      expect((await store.get(held.id))?.usage.completedCalls).toBe(3);
    });
  });

  it('admits a step on one statement of the real clock, and clears the record of a run without a result only after its expiry event is stored', async () => {
    const database = await seeded();
    await withStores(database, async (store, other) => {
      const held = run();
      await store.insert(held);
      await store.release(held.id, 'owner-a');
      expect(await store.admit(held.id, 'owner-a')).toBe('ok');
      expect(await other.admit(held.id, 'owner-b')).toBe('lost');
      await rows(database.ownerUrl, `UPDATE agent_runs SET deadline_at = now() - interval '1 second' WHERE id = '${held.id}'`);
      expect(await store.admit(held.id, 'owner-a')).toBe('deadline');
      await rows(database.ownerUrl, `UPDATE agent_runs SET deadline_at = now() + interval '1 minute' WHERE id = '${held.id}'`);
      await other.requestCancel(held.id);
      expect(await store.admit(held.id, 'owner-a')).toBe('cancel');
      await store.claimEnd(held.id, 'owner-a', 'cancelled', 'cancelled-by-user');
      expect(await store.admit(held.id, 'owner-a')).toBe('lost');
      await store.appendEntry(held.id, 'owner-a', { stepId: 's1', tool: 'a_tool', kind: 'read', outcome: 'ok', coverage: [], cost: { reads: 1, pages: 1, rows: 1, timeMs: 1 }, references: [] } as never);
      await store.finalize(held.id, 'owner-a', { state: 'cancelled', cause: 'cancelled-by-user', clearRecord: false, expiresInMs: 600_000, summary: SUMMARY, usage: { ...USAGE, completedCalls: 0 } });
      expect((await store.unclearedRecords()).map((row) => row.id)).toContain(held.id);
      expect(await store.clearRecord(held.id)).toBe(false);
      expect(await Promise.all([store.logExpiry(held.id, undefined, async () => undefined), other.logExpiry(held.id, undefined, async () => undefined)])).toEqual(expect.arrayContaining(['logged', 'already']));
      expect(await store.clearRecord(held.id)).toBe(true);
      expect(await store.get(held.id)).toMatchObject({ state: 'cancelled', planVersion: '', entries: [], expiryLogged: true });
      expect((await store.unclearedRecords()).map((row) => row.id)).not.toContain(held.id);
      // a run with a result is never selected
      const done = run({ investigationId: SECOND, userId: OTHER });
      await store.insert(done);
      await store.release(done.id, 'owner-a');
      await store.claimEnd(done.id, 'owner-a', 'finished', undefined);
      await store.finalize(done.id, 'owner-a', { state: 'finished', cause: undefined, clearRecord: false, expiresInMs: 600_000, summary: SUMMARY, usage: { ...USAGE, completedCalls: 1 } });
      expect((await store.unclearedRecords()).map((row) => row.id)).not.toContain(done.id);
      expect(await store.clearRecord(done.id)).toBe(false);
    });
  });

  it('keeps the pattern list version a run was bound to and the outcomes of its steps through a progress write, and reads an older row with neither', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      const bound = run({ patternListVersion: 'patterns:abc' });
      await store.insert(bound);
      const noted = [{ key: 'look', producesLeads: false, state: 'done' as const, outcomes: [{ code: 'not-offered' as const, position: 1 }, { code: 'pattern-called' as const, position: 0, stepId: 'step-1' }, { code: 'over-plan-limit' as const, count: { quality: 'exact' as const, value: 2 } }] }];
      expect(await store.progress(bound.id, 'owner-a', USAGE, noted)).toBe(true);
      expect(await store.get(bound.id)).toMatchObject({ patternListVersion: 'patterns:abc', summary: noted });
      const older = run({ investigationId: SECOND, userId: OTHER });
      await rows(database.ownerUrl, `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, owner_id, lease_until, step_summary) VALUES ('${older.id}', '${OTHER}', '${SECOND}', 'alpha', false, 'p', 'm', 'v', 'finished', 1, 1, 1, 1, 1, now(), now(), 'o', now(), '[{"key":"look","producesLeads":false,"state":"done"}]')`);
      expect(await store.get(older.id)).toMatchObject({ patternListVersion: '', summary: [{ key: 'look', producesLeads: false, state: 'done' }] });
    });
  });

  it('keeps the names of the types hidden from the person at the start, empty lists where nothing was, and reads a row written without them as having none', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      const hidden = { entityTypes: ['Vault'], relationshipTypes: ['HOLDS'] };
      const bound = run({ hiddenTypes: hidden });
      await store.insert(bound);
      expect((await store.get(bound.id))?.hiddenTypes).toEqual(hidden);
      const open = run({ investigationId: SECOND, userId: OTHER, hiddenTypes: { entityTypes: [], relationshipTypes: [] } });
      await store.insert(open);
      expect((await store.get(open.id))?.hiddenTypes).toEqual({ entityTypes: [], relationshipTypes: [] });
      await rows(database.ownerUrl, `UPDATE agent_runs SET hidden_types = NULL WHERE id = '${open.id}'`);
      expect(await store.get(open.id)).not.toHaveProperty('hiddenTypes');
    });
  });

  it('rejects a numeric count of unknown quality in a stored step summary with the fixed error', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      const held = run();
      await store.insert(held);
      await rows(database.ownerUrl, `UPDATE agent_runs SET step_summary = '[{"key":"look","producesLeads":false,"state":"done","count":{"quality":"unknown","value":3}}]'::jsonb WHERE id = '${held.id}'`);
      await expect(store.get(held.id)).rejects.toMatchObject({ code: 'AGENT_RUN_STORE_FAILED' });
    });
  });

  it('writes the events of a run through the real dispatch into audit_events under the run trace, and the Postgres reader and the verifier tell a complete run, a duplicated step event, a restart and a crash taken over apart', async () => {
    const database = await seeded();
    const pool = new pg.Pool({ connectionString: database.appUrl, max: 2 });
    const insertEvent = 'SELECT public.audit_append($1, $2, $3, $4, $5, $6, $7, NULL, NULL, $8, $9::jsonb)';
    const sink = {
      record: async (event: AuditEvent, options?: { readonly transaction?: { query(text: string, values?: readonly unknown[]): Promise<unknown> } }) => {
        const target = options?.transaction ?? pool;
        await target.query(insertEvent, [randomUUID(), OWNER, event.actorRole, event.action, event.result, 'alpha', FIRST, event.traceId, event.detail === undefined ? null : JSON.stringify(event.detail)]);
      },
    };
    const reader = createPgRunAuditReader(contextOf(database));
    const store = createPgAgentRunStore(contextOf(database));
    const agentOf = (ownerId: string) =>
      createAgentRuns({
        store,
        durable: () => sink as never,
        queue: () => undefined,
        resolveScope: () => Promise.resolve({ status: 'ok', scope: { sourceId: 'alpha', mask: false, policyVersion: 'p1', mappingVersion: 'm1' } }),
        createDispatch: (context) => {
          const rig = hostRig({ signal: context.request.signal, traceId: context.request.traceId }, { deadline: context.deadline, runCeilings: context.runCeilings, usage: context.usage, durable: () => sink as never });
          return { run: (toolRequest, control) => rig.dispatch.run(toolRequest, control), counts: () => rig.dispatch.counts(), takeFailedStep: () => rig.dispatch.takeFailedStep() };
        },
        limits: LIMITS,
        ownerId,
        runEvents: reader.read,
      });
    const request = { principalId: OWNER, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } } as never;
    const descriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'dig', producesLeads: false }] };
    const read = { callId: 'c1', name: 'get_elements', args: { entities: [ELEMENT], relationships: [] } };
    const events = async (runId: string) => (await rows(database.ownerUrl, `SELECT action, detail FROM audit_events WHERE trace_id = '${runTraceOf(runId)}' ORDER BY at, id`)).map((row) => String(row['action']));
    try {
      const agent = agentOf('owner-a');
      const plan: RunPlan = async (handle) => {
        await handle.step('look', read);
        await handle.step('dig', read);
        return 'finished';
      };
      const started = await agent.start({ request, investigationId: FIRST, descriptor, plan });
      if (!started.ok) throw new Error(`start ${started.code}`);
      await started.settled;
      expect(await events(started.runId)).toEqual(['agent.run.started', 'assistant.turn.step', 'assistant.turn.step', 'agent.run.closed']);
      expect(await reader.read(started.runId)).toMatchObject({ steps: 2, refusedSteps: 0, duplicateSteps: 0, closed: { steps: 2, refusedSteps: 0, unconfirmedSteps: 0, state: 'finished' } });
      expect(await agent.verify(started.runId)).toBe('complete');
      // a step event stored twice reads as incomplete, one missing too
      const one = (await rows(database.ownerUrl, `SELECT id, at FROM audit_events WHERE trace_id = '${runTraceOf(started.runId)}' AND action = 'assistant.turn.step' ORDER BY at LIMIT 1`))[0];
      await rows(database.ownerUrl, `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, trace_id, detail) SELECT '${randomUUID()}', at + interval '1 millisecond', actor_id, actor_role, action, result, trace_id, detail FROM audit_events WHERE id = '${String(one?.['id'])}'`);
      expect(await reader.read(started.runId)).toMatchObject({ steps: 2, duplicateSteps: 1 });
      expect(await agent.verify(started.runId)).toBe('incomplete');

      // a run closed by a restart: its counts agree and it still reads incomplete
      const hold = new Promise<'finished'>(() => undefined);
      const second = await agent.start({ request, investigationId: FIRST, descriptor, plan: async (handle) => { await handle.step('look', read); return hold; } });
      if (!second.ok) throw new Error(`start ${second.code}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await agent.shutdown(3_000);
      expect(await reader.read(second.runId)).toMatchObject({ steps: 1, closed: { cause: 'restart', steps: 1 } });
      expect(await agent.verify(second.runId)).toBe('incomplete');

      // a crash: the row is behind the step event, and another copy closes the run with the counts of the audit
      const third = await agent.start({ request, investigationId: FIRST, descriptor, plan: async (handle) => { await handle.step('look', read); return hold; } });
      if (!third.ok) throw new Error(`start ${third.code}`);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await rows(database.ownerUrl, `UPDATE agent_runs SET usage_steps = 0, usage_reads = 0, owner_id = 'dead', lease_until = now() - interval '1 second' WHERE id = '${third.runId}'`);
      const other = agentOf('owner-b');
      expect(await other.reap()).toBe(1);
      expect(await reader.read(third.runId)).toMatchObject({ steps: 1, closed: { cause: 'restart', steps: 1 } });
      expect(await store.get(third.runId)).toMatchObject({ state: 'failed', cause: 'restart' });
      expect(await other.verify(third.runId)).toBe('incomplete');
      await agent.shutdown(1_000);
    } finally {
      await Promise.all([store.close(), reader.close(), pool.end()]);
    }
  });

  it('leaves a tombstone of the run ID and when its lease last held for every removal, and gives the wait decision and summary the row held at a takeover', async () => {
    const database = await seeded();
    await withStores(database, async (store, other) => {
      const waiting = run();
      await store.insert(waiting);
      await store.release(waiting.id, 'owner-a');
      const wait = waitOf();
      await store.enterWait(waiting.id, 'owner-a', 600_000, wait);
      await store.requestDecision(waiting.id, wait.id, 'decline');
      await store.requestCancel(waiting.id);
      await rows(database.ownerUrl, `UPDATE agent_runs SET lease_until = now() - interval '1 second' WHERE id = '${waiting.id}'`);
      const lapsed = await other.takeOver(waiting.id, 'owner-b');
      expect(lapsed).toMatchObject({ state: 'cancelled', cause: 'cancelled-by-user', waitDecision: 'decline', summary: SUMMARY });
      expect(await store.tombstone(waiting.id)).toBeUndefined();
      // the claimed row is still in progress, so its anchor is its lease; an ended row's is its end plus one lease (the finalized case below)
      const leaseUntil = Number((await rows(database.ownerUrl, `SELECT floor(extract(epoch FROM lease_until) * 1000) AS ms FROM agent_runs WHERE id = '${waiting.id}' AND state IN ('running', 'waiting')`))[0]?.['ms']);
      // an ended row leaves its end plus one lease: the anchor the verifier uses for it
      const ended = run({ userId: OTHER, investigationId: SECOND });
      await store.insert(ended);
      await store.release(ended.id, 'owner-a');
      await store.claimEnd(ended.id, 'owner-a', 'failed', 'audit');
      await store.finalize(ended.id, 'owner-a', { state: 'failed', cause: 'audit', clearRecord: false, expiresInMs: 600_000, summary: SUMMARY, usage: USAGE });
      const endedAt = Number((await rows(database.ownerUrl, `SELECT floor(extract(epoch FROM ended_at) * 1000) AS ms FROM agent_runs WHERE id = '${ended.id}'`))[0]?.['ms']);
      await rows(database.ownerUrl, `DELETE FROM agent_runs WHERE id = '${ended.id}'`);
      expect(await store.tombstone(ended.id)).toEqual({ leaseLastHeldMs: endedAt + 15_000 });
      // the cascade of a deleted investigation removes the row; the tombstone holds the ID and the lease time, nothing else
      await rows(database.ownerUrl, `DELETE FROM investigations WHERE id = '${FIRST}'`);
      expect(await store.get(waiting.id)).toBeUndefined();
      expect(await store.tombstone(waiting.id)).toEqual({ leaseLastHeldMs: leaseUntil });
      const columns = (await rows(database.ownerUrl, `SELECT column_name FROM information_schema.columns WHERE table_name = 'agent_run_tombstones' ORDER BY ordinal_position`)).map((row) => String(row['column_name']));
      expect(columns).toEqual(['run_id', 'last_held_at', 'removed_at']);
    });
  });

  it('leaves the time of the removal as the anchor of a row with neither a lease nor an end, so the verifier answers pending inside the grace period and unconfirmed only after it', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      const bare = run();
      await store.insert(bare);
      await rows(database.ownerUrl, `UPDATE agent_runs SET state = 'failed', cause = 'audit', lease_until = NULL, ended_at = NULL WHERE id = '${bare.id}'`);
      await rows(database.ownerUrl, `DELETE FROM agent_runs WHERE id = '${bare.id}'`);
      const [stone] = await rows(database.ownerUrl, `SELECT last_held_at = removed_at AS at_removal FROM agent_run_tombstones WHERE run_id = '${bare.id}'`);
      expect(stone).toEqual({ at_removal: true });
      const agent = createAgentRuns({
        store,
        durable: () => undefined,
        queue: () => undefined,
        resolveScope: () => Promise.resolve({ status: 'not-available' }),
        createDispatch: () => {
          throw new Error('no dispatch');
        },
        limits: DEFAULT_RUN_LIMITS,
        ownerId: 'owner-v',
        runEvents: async () => ({ started: { atMs: Date.now() - 1_000 }, closed: undefined, steps: 0, refusedSteps: 0, duplicateSteps: 0 }),
      });
      expect(await agent.verify(bare.id)).toBe('pending');
      // the database clock moves past the grace by moving the stored anchor back
      await rows(database.ownerUrl, `UPDATE agent_run_tombstones SET last_held_at = last_held_at - interval '70 seconds' WHERE run_id = '${bare.id}'`);
      expect(await agent.verify(bare.id)).toBe('unconfirmed');
    });
  });

  it('is removed with its investigation', async () => {
    const database = await seeded();
    await withStores(database, async (store) => {
      await store.insert(run());
    });
    expect(await count(database)).toBe(1);
    await rows(database.ownerUrl, `DELETE FROM investigations WHERE id = '${FIRST}'`);
    expect(await count(database)).toBe(0);
  });

  it('fails closed with the fixed error when the database cannot be reached', async () => {
    const store = createPgAgentRunStore({ databaseUrl: 'postgres://nobody@127.0.0.1:1/none', poolSize: 1, connectionTimeoutMs: 300, statementTimeoutMs: 300, queryTimeoutMs: 300, newId: () => randomUUID(), onConnectionError: () => undefined });
    await expect(store.insert(run())).rejects.toMatchObject({ code: 'AGENT_RUN_STORE_FAILED' });
    await store.close();
  });
});

describe('the wait a run is in, on its row', () => {
  it('loses a decision past the wait\'s expiry on the database clock, for another wait, a second one, after the wait and after the run, each with its reason, and keeps no decision', async () => {
    const database = await seeded();
    await withStores(database, async (store, other) => {
      const held = run();
      await store.insert(held);
      await store.release(held.id, 'owner-a');
      const wait = waitOf();
      await store.enterWait(held.id, 'owner-a', 600_000, wait);
      await rows(database.ownerUrl, `UPDATE agent_runs SET wait_expires_at = now() - interval '1 millisecond' WHERE id = $1`, [held.id]);
      expect(await other.requestDecision(held.id, wait.id, 'confirm')).toEqual({ won: false, reason: 'lapsed' });
      expect((await store.get(held.id))?.waitDecision).toBeUndefined();
      await rows(database.ownerUrl, `UPDATE agent_runs SET wait_expires_at = now() + interval '1 second' WHERE id = $1`, [held.id]);
      expect(await other.requestDecision(held.id, randomUUID(), 'confirm')).toEqual({ won: false, reason: 'other-wait' });
      expect((await store.get(held.id))?.waitDecision).toBeUndefined();
      expect(await other.requestDecision(held.id, wait.id, 'decline')).toEqual({ won: true });
      expect(await store.requestDecision(held.id, wait.id, 'confirm')).toEqual({ won: false, reason: 'decided' });
      expect((await store.get(held.id))?.waitDecision).toBe('decline');
      expect(await store.leaveWait(held.id, 'owner-a', 'decline')).toBe(true);
      expect(await waitColumns(database, held.id)).toEqual(NO_WAIT);
      expect(await other.requestDecision(held.id, wait.id, 'confirm')).toEqual({ won: false, reason: 'not-waiting' });
      await store.claimEnd(held.id, 'owner-a', 'finished', undefined);
      await store.finalize(held.id, 'owner-a', { state: 'finished', cause: undefined, clearRecord: false, expiresInMs: 600_000, summary: SUMMARY, usage: USAGE });
      expect(await other.requestDecision(held.id, wait.id, 'confirm')).toEqual({ won: false, reason: 'ended' });
      expect(await other.requestDecision(randomUUID(), wait.id, 'confirm')).toEqual({ won: false, reason: 'ended' });
    });
  });

  it('holds which wait it is from the statement that enters it until the one that leaves it, ends the run or takes it over, with a new ID for each wait under the same key', async () => {
    const database = await seeded();
    await withStores(database, async (store, other) => {
      const held = run();
      await store.insert(held);
      await store.release(held.id, 'owner-a');
      expect(await waitColumns(database, held.id)).toEqual(NO_WAIT);
      const first = waitOf({ readsLeft: 30 });
      await store.enterWait(held.id, 'owner-a', 600_000, first);
      expect(await waitColumns(database, held.id)).toEqual({ wait_id: first.id, wait_step_key: 'look', wait_tool: 'pack_pattern_0', wait_position: 0, wait_max_reads: 4, wait_reads_left: 30 });
      expect((await other.get(held.id))?.wait).toEqual(first);
      await rows(database.ownerUrl, `UPDATE agent_runs SET wait_expires_at = now() - interval '1 millisecond' WHERE id = $1`, [held.id]);
      expect(await store.leaveWait(held.id, 'owner-a', 'lapse')).toBe(true);
      expect(await waitColumns(database, held.id)).toEqual(NO_WAIT);
      expect((await other.get(held.id))?.wait).toBeUndefined();
      const second = waitOf({ tool: 'pack_pattern_1', position: 1, readsLeft: 26 });
      await store.enterWait(held.id, 'owner-a', 600_000, second);
      expect(second.id).not.toBe(first.id);
      expect(await waitColumns(database, held.id)).toMatchObject({ wait_id: second.id, wait_step_key: 'look', wait_position: 1, wait_reads_left: 26 });
      expect(await other.requestDecision(held.id, first.id, 'confirm')).toEqual({ won: false, reason: 'other-wait' });
      await store.claimEnd(held.id, 'owner-a', 'cancelled', 'cancelled-by-user');
      await store.finalize(held.id, 'owner-a', { state: 'cancelled', cause: 'cancelled-by-user', clearRecord: false, expiresInMs: 600_000, summary: SUMMARY, usage: USAGE });
      expect(await waitColumns(database, held.id)).toEqual(NO_WAIT);

      const lapsed = run({ userId: OTHER, investigationId: SECOND });
      await store.insert(lapsed);
      await store.release(lapsed.id, 'owner-a');
      await store.enterWait(lapsed.id, 'owner-a', 600_000, waitOf({ stepKey: 'look', maxReads: undefined, position: undefined, tool: undefined }));
      expect(await waitColumns(database, lapsed.id)).toMatchObject({ wait_step_key: 'look', wait_tool: null, wait_position: null, wait_max_reads: null });
      await rows(database.ownerUrl, `UPDATE agent_runs SET lease_until = now() - interval '1 second' WHERE id = $1`, [lapsed.id]);
      expect(await other.takeOver(lapsed.id, 'owner-b')).toBeDefined();
      expect(await waitColumns(database, lapsed.id)).toEqual(NO_WAIT);
    });
  });

  it('keeps a wait decidable on the database clock after the run\'s time limit has passed, until its own window, and lapses it there', async () => {
    const database = await seeded();
    await withStores(database, async (store, other) => {
      const held = run();
      await store.insert(held);
      await store.release(held.id, 'owner-a');
      const wait = waitOf();
      await store.enterWait(held.id, 'owner-a', 600_000, wait);
      // the run's time limit passes while it waits: what the route reads still shows the wait open, and the decision wins
      await rows(database.ownerUrl, `UPDATE agent_runs SET deadline_at = now() - interval '1 second' WHERE id = $1`, [held.id]);
      const open = await other.get(held.id);
      const now = await other.now();
      expect(open?.state).toBe('waiting');
      expect(open?.deadlineAtMs).toBeLessThan(now);
      expect(open?.waitExpiresAtMs).toBeGreaterThan(now);
      expect(await other.requestDecision(held.id, wait.id, 'confirm')).toEqual({ won: true });
      expect(await store.leaveWait(held.id, 'owner-a', 'confirm')).toBe(true);
      // leaving the wait gives the run back the time it waited: its deadline moves by that time
      expect((await store.get(held.id))?.deadlineAtMs).toBeGreaterThanOrEqual(open?.deadlineAtMs ?? Infinity);

      const lapsing = run({ userId: OTHER, investigationId: SECOND });
      await store.insert(lapsing);
      await store.release(lapsing.id, 'owner-a');
      const next = waitOf();
      await store.enterWait(lapsing.id, 'owner-a', 600_000, next);
      await rows(database.ownerUrl, `UPDATE agent_runs SET deadline_at = now() - interval '1 second', wait_expires_at = now() - interval '1 millisecond' WHERE id = $1`, [lapsing.id]);
      expect((await other.get(lapsing.id))?.waitExpiresAtMs).toBeLessThanOrEqual(await other.now());
      expect(await other.requestDecision(lapsing.id, next.id, 'confirm')).toEqual({ won: false, reason: 'lapsed' });
      expect(await store.leaveWait(lapsing.id, 'owner-a', 'lapse')).toBe(true);
      expect(await waitColumns(database, lapsing.id)).toEqual(NO_WAIT);
      expect(await other.requestDecision(lapsing.id, next.id, 'confirm')).toEqual({ won: false, reason: 'not-waiting' });
    });
  });

  it('writes a decision and its event in one transaction: the event\'s write sees the decision, and a write that fails rolls the decision back', async () => {
    const database = await seeded();
    await withStores(database, async (store, other) => {
      const held = run();
      await store.insert(held);
      await store.release(held.id, 'owner-a');
      const wait = waitOf();
      await store.enterWait(held.id, 'owner-a', 600_000, wait);
      await expect(other.requestDecision(held.id, wait.id, 'confirm', () => Promise.reject(new Error('the audit store refused the write')))).rejects.toBeInstanceOf(DecisionNotRecordedError);
      expect((await store.get(held.id))?.waitDecision).toBeUndefined();
      const seen: unknown[] = [];
      const outside: unknown[] = [];
      const written = await other.requestDecision(held.id, wait.id, 'decline', async (transaction) => {
        seen.push(((await transaction?.query('SELECT wait_decision FROM agent_runs WHERE id = $1', [held.id])) as { rows: unknown[] } | undefined)?.rows[0]);
        outside.push((await rows(database.ownerUrl, `SELECT wait_decision FROM agent_runs WHERE id = $1`, [held.id]))[0]);
      });
      expect(written).toEqual({ won: true });
      expect(seen).toEqual([{ wait_decision: 'decline' }]);
      expect(outside).toEqual([{ wait_decision: null }]);
      expect((await store.get(held.id))?.waitDecision).toBe('decline');
      expect(await store.requestDecision(held.id, wait.id, 'confirm', () => Promise.resolve())).toEqual({ won: false, reason: 'decided' });
    });
  });

  it('takes a decision or a refusal on a copy that does not own the run, audited once, and leaves the run to its owner: applied at the owner\'s heartbeat, ended access-lost by it, or settled with Cancel and the reaper by one winner', async () => {
    const database = await seeded();
    const pool = new pg.Pool({ connectionString: database.appUrl, max: 4 });
    const insertEvent = 'SELECT public.audit_append($1, $2, $3, $4, $5, $6, $7, NULL, NULL, $8, $9::jsonb)';
    const sink = {
      record: async (event: AuditEvent, options?: { readonly transaction?: { query(text: string, values?: readonly unknown[]): Promise<unknown> } }) => {
        await (options?.transaction ?? pool).query(insertEvent, [randomUUID(), OWNER, event.actorRole, event.action, event.result, 'alpha', FIRST, event.traceId, event.detail === undefined ? null : JSON.stringify(event.detail)]);
      },
    };
    const reader = createPgRunAuditReader(contextOf(database));
    const store = createPgAgentRunStore(contextOf(database));
    const bound = { sourceId: 'alpha', mask: false, policyVersion: 'p1', mappingVersion: 'm1' };
    const now = { scope: bound };
    const agentOf = (ownerId: string) =>
      createAgentRuns({
        store,
        durable: () => sink as never,
        queue: () => undefined,
        resolveScope: () => Promise.resolve({ status: 'ok', scope: now.scope }),
        createDispatch: (context) => {
          const rig = hostRig({ signal: context.request.signal, traceId: context.request.traceId }, { deadline: context.deadline, runCeilings: context.runCeilings, usage: context.usage, durable: () => sink as never });
          return { run: (toolRequest, control) => rig.dispatch.run(toolRequest, control), counts: () => rig.dispatch.counts(), takeFailedStep: () => rig.dispatch.takeFailedStep() };
        },
        limits: LIMITS,
        ownerId,
        runEvents: reader.read,
      });
    const request = { principalId: OWNER, principalRole: 'investigator', previewOn: true, traceId: 't', audit: { record: () => undefined } } as never;
    const descriptor = { version: 'plan.1', steps: [{ key: 'look', producesLeads: false }, { key: 'dig', producesLeads: false }] };
    const read = { callId: 'c1', name: 'get_elements', args: { entities: [ELEMENT], relationships: [] } };
    const plan: RunPlan = async (handle) => {
      await handle.step('look', read);
      await handle.wait('dig', { call: { ...read, callId: 'c2' }, fits: () => true, description: { reads: 'get_elements', maxReads: 1 } });
      return 'finished';
    };
    const actions = async (runId: string) => (await rows(database.ownerUrl, `SELECT action FROM audit_events WHERE trace_id = '${runTraceOf(runId)}' ORDER BY at, id`)).map((row) => String(row['action']));
    const times = (list: readonly string[], action: string) => list.filter((each) => each === action).length;
    const owner = agentOf('owner-a');
    const other = agentOf('owner-b');
    const third = agentOf('owner-c');
    const waitingRun = async () => {
      const started = await owner.start({ request, investigationId: FIRST, descriptor, plan });
      if (!started.ok) throw new Error(`start ${started.code}`);
      for (let turn = 0; turn < 200 && (await store.get(started.runId))?.state !== 'waiting'; turn += 1) await new Promise((resolve) => setTimeout(resolve, 25));
      const waitId = (await store.get(started.runId))?.wait?.id;
      if (waitId === undefined) throw new Error('the run never waited');
      return { runId: started.runId, waitId, settled: started.settled };
    };
    /** The decision's event, written as the route writes it: in the transaction of the compare-and-set. */
    const decisionEvent = (runId: string, waitId: string, decision: 'confirm' | 'decline') => (transaction?: never) =>
      sink.record({ actorId: OWNER, actorRole: 'investigator', action: 'agent.run.decision', result: 'success', sourceId: 'alpha', investigationId: FIRST, traceId: runTraceOf(runId), detail: { run: { phase: 'decision', runId, waitId, stepKey: 'dig', decision } } }, transaction === undefined ? undefined : { transaction });
    try {
      // a stale binding found on the copy that does not own the run: it records the refusal and ends nothing; the owner ends the run at its heartbeat
      const stale = await waitingRun();
      now.scope = { ...bound, mappingVersion: 'm2' };
      await sink.record({ actorId: OWNER, actorRole: 'investigator', action: 'agent.run.decision-refused', result: 'denied', sourceId: 'alpha', investigationId: FIRST, traceId: runTraceOf(stale.runId), detail: { run: { phase: 'decision-refused', runId: stale.runId, cause: 'binding' } } });
      expect(await other.accessLost(stale.runId)).toBe(false);
      expect(await store.get(stale.runId)).toMatchObject({ state: 'waiting', ownerId: 'owner-a' });
      await stale.settled;
      now.scope = bound;
      expect(await store.get(stale.runId)).toMatchObject({ state: 'cancelled', cause: 'access-lost' });
      expect(await actions(stale.runId)).toEqual(['agent.run.started', 'assistant.turn.step', 'agent.run.decision-refused', 'agent.run.closed', 'agent.run.expired']);

      // a decision against Cancel on a third copy, the decision's compare-and-set first and then Cancel's first
      for (const first of ['decision', 'cancel'] as const) {
        const run = await waitingRun();
        const decide = () => other.decide(run.runId, run.waitId, 'confirm', decisionEvent(run.runId, run.waitId, 'confirm') as never);
        const cancel = () => third.cancel(run.runId);
        const won = first === 'decision' ? (await decide()).won : (await cancel(), (await decide()).won);
        if (first === 'decision') await cancel();
        expect(won, first).toBe(first === 'decision');
        await run.settled;
        const events = await actions(run.runId);
        expect((await store.get(run.runId))?.state, first).toBe('cancelled');
        expect(times(events, 'agent.run.decision'), first).toBe(won ? 1 : 0);
        expect(times(events, 'agent.run.closed'), first).toBe(1);
        expect(times(events, 'assistant.turn.step'), first).toBeLessThanOrEqual(won ? 2 : 1);
      }

      // a decision against the reaper on a third copy once the owner is gone: one end, no read of the waiting step
      for (const first of ['decision', 'reaper'] as const) {
        const run = await waitingRun();
        await rows(database.ownerUrl, `UPDATE agent_runs SET owner_id = 'dead', lease_until = now() - interval '1 second' WHERE id = $1`, [run.runId]);
        const decide = () => other.decide(run.runId, run.waitId, 'confirm', decisionEvent(run.runId, run.waitId, 'confirm') as never);
        const [answer] = first === 'decision' ? [await decide(), await third.reap()] : (await third.reap(), [await decide()]);
        expect(answer.won, first).toBe(first === 'decision');
        const events = await actions(run.runId);
        expect(await store.get(run.runId), first).toMatchObject({ state: 'failed', cause: 'restart' });
        expect(times(events, 'agent.run.decision'), first).toBe(answer.won ? 1 : 0);
        expect(times(events, 'agent.run.closed'), first).toBe(1);
        expect(times(events, 'assistant.turn.step'), first).toBe(1);
      }

      // a confirm and a decline taken by the copy that does not own the run: one event each in the decision's transaction, applied by the owner at its heartbeat
      for (const decision of ['confirm', 'decline'] as const) {
        const run = await waitingRun();
        expect(await other.decide(run.runId, run.waitId, decision, decisionEvent(run.runId, run.waitId, decision) as never), decision).toEqual({ won: true });
        expect(await store.get(run.runId), decision).toMatchObject({ state: 'waiting', waitDecision: decision, ownerId: 'owner-a' });
        await run.settled;
        const ended = await store.get(run.runId);
        expect(ended?.state, decision).toBe('finished');
        expect(ended?.summary.find((step) => step.key === 'dig'), decision).toMatchObject(decision === 'confirm' ? { state: 'done' } : { state: 'not run', reason: 'declined' });
        expect(await actions(run.runId), decision).toEqual(['agent.run.started', 'assistant.turn.step', 'agent.run.decision', ...(decision === 'confirm' ? ['assistant.turn.step'] : []), 'agent.run.closed']);
      }
      const stored = JSON.stringify(await rows(database.ownerUrl, `SELECT detail FROM audit_events WHERE action LIKE 'agent.run.%'`));
      expect(stored).not.toContain(JSON.stringify(ELEMENT.stableId));
    } finally {
      await Promise.all([owner.shutdown(1_000), other.shutdown(1_000), third.shutdown(1_000)]);
      await Promise.all([store.close(), reader.close(), pool.end()]);
    }
  });

  it('adds the wait\'s columns nullable, with no default and no index, and an upgrade from the folder before them keeps the existing runs', async () => {
    const before = readdirSync(PREVIEW_MIGRATIONS).filter((name) => name.endsWith('.sql') && name < '0019').sort();
    const folder = mkdtempSync(join(tmpdir(), 'agent-wait-'));
    for (const name of before) copyFileSync(join(PREVIEW_MIGRATIONS, name), join(folder, name));
    const database = await seeded(undefined, loaderOf(folder));
    const kept = run();
    await insertBefore(database, kept);
    const old = await rows(database.ownerUrl, `SELECT * FROM agent_runs ORDER BY id`);
    const upgrade = await migrateOn(database, loader);
    expect([upgrade.code, upgrade.stderr]).toEqual([0, '']);
    const after = await rows(database.ownerUrl, `SELECT * FROM agent_runs ORDER BY id`);
    // the later columns come with the upgrade, empty on a row from before them
    expect(after).toEqual(old.map((row) => ({ ...row, ...NO_WAIT, patterns_considered: null, hidden_types: null })));
    const columns = await rows(database.ownerUrl, `SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'agent_runs' AND column_name LIKE 'wait\\_%' AND column_name NOT IN ('wait_started_at', 'wait_expires_at', 'wait_decision') ORDER BY column_name`);
    expect(columns).toEqual([...WAIT_COLUMNS].sort().map((column) => ({ column_name: column, is_nullable: 'YES', column_default: null })));
    const indexes = await rows(database.ownerUrl, `SELECT indexdef FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'agent_runs'`);
    expect(indexes.filter((index) => WAIT_COLUMNS.some((column) => String(index['indexdef']).includes(column)))).toEqual([]);
  });
  it('adds the count of the patterns considered nullable, keeps it with the shell, and an upgrade from the folder before it keeps the existing runs with none', async () => {
    const before = readdirSync(PREVIEW_MIGRATIONS).filter((name) => name.endsWith('.sql') && name < '0020').sort();
    const folder = mkdtempSync(join(tmpdir(), 'agent-patterns-'));
    for (const name of before) copyFileSync(join(PREVIEW_MIGRATIONS, name), join(folder, name));
    const database = await seeded(undefined, loaderOf(folder));
    const kept = run();
    await insertBefore(database, kept);
    const old = await rows(database.ownerUrl, `SELECT * FROM agent_runs ORDER BY id`);
    const upgrade = await migrateOn(database, loader);
    expect([upgrade.code, upgrade.stderr]).toEqual([0, '']);
    expect(await rows(database.ownerUrl, `SELECT * FROM agent_runs ORDER BY id`)).toEqual(old.map((row) => ({ ...row, patterns_considered: null, hidden_types: null })));
    const columns = await rows(database.ownerUrl, `SELECT column_name, is_nullable, column_default FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'agent_runs' AND column_name IN ('patterns_considered', 'hidden_types') ORDER BY column_name`);
    expect(columns).toEqual(['hidden_types', 'patterns_considered'].map((column) => ({ column_name: column, is_nullable: 'YES', column_default: null })));
    const counted = run({ userId: OTHER, patternsConsidered: 3 });
    await withStores(database, async (store) => {
      await store.insert(counted);
      expect((await store.get(counted.id))?.patternsConsidered).toBe(3);
      expect((await store.get(kept.id))?.patternsConsidered).toBeUndefined();
    });
  });
});
