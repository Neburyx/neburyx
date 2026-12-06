import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAgentRuns, createPgAgentRunStore, createPgRunAuditReader, runTraceOf, DEFAULT_RUN_LIMITS, type AgentRunStore } from '@neburyx/ee-ask';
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

/** A migrated database holding two people, a source and two open investigations of the first person. */
async function seeded(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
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
      'released', 'started_at', 'deadline_at', 'ended_at', 'expires_at', 'owner_id', 'lease_until', 'cancel_requested', 'wait_started_at', 'wait_expires_at', 'waited_ms', 'wait_decision', 'step_summary', 'steps', 'leads', 'close_logged', 'expiry_logged', 'expiry_claim_until',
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
      await rows(database.ownerUrl, `UPDATE agent_runs SET lease_until = now() - interval '1 second' WHERE id = '${held.id}'`);
      expect(await store.renew(held.id, 'owner-a')).toBe(false);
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
      const ended = run();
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
      expect(await store.requestDecision(waiting.id, 'confirm')).toBe(false);
      expect(await store.enterWait(waiting.id, 'owner-a', 600_000)).toBe(true);
      const winners = await Promise.all([store.requestDecision(waiting.id, 'confirm'), other.requestDecision(waiting.id, 'decline')]);
      expect(winners.filter(Boolean)).toHaveLength(1);
      expect((await store.get(waiting.id))?.waitDecision).toBe(winners[0] ? 'confirm' : 'decline');
      expect(await store.requestCancel(waiting.id)).toBe(true);
      expect((await store.get(waiting.id))?.waitDecision).toBe(winners[0] ? 'confirm' : 'decline');
      expect(await store.leaveWait(waiting.id, 'owner-a', winners[0] ? 'confirm' : 'decline')).toBe(true);
      expect((await store.get(waiting.id))?.waitDecision).toBeUndefined();
      const cancelled = run({ investigationId: SECOND, userId: OTHER });
      await store.insert(cancelled);
      await store.release(cancelled.id, 'owner-a');
      await store.enterWait(cancelled.id, 'owner-a', 600_000);
      expect(await store.requestCancel(cancelled.id)).toBe(true);
      expect(await store.requestDecision(cancelled.id, 'confirm')).toBe(false);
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
const agent = createAgentRuns({ store, durable: () => ({ record: async (event) => void events.push(event) }), queue: () => undefined, resolveScope: async () => ({ status: 'not-available' }), createDispatch: () => { throw new Error('no dispatch'); }, limits: DEFAULT_RUN_LIMITS, ownerId: process.env.OWNER });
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
      const agent = createAgentRuns({ store, durable: () => ({ record: async (event: { detail?: unknown }) => void events.push((event.detail as { run: unknown }).run) }) as never, queue: () => undefined, resolveScope: () => Promise.resolve({ status: 'not-available' }), createDispatch: () => { throw new Error('no dispatch'); }, limits: DEFAULT_RUN_LIMITS, ownerId: 'owner-c' });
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
      await transaction?.query("INSERT INTO audit_events (id, actor_id, actor_role, action, result, trace_id) VALUES ($1, $2, 'system', $3, 'success', 't')", [randomUUID(), OWNER, event]);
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
      expect(await reader.read(id)).toEqual({ started: undefined, closed: undefined, steps: 0, refusedSteps: 0 });
      await insert('agent.run.started', { run: { phase: 'started', runId: id, planVersion: 'plan.1', limits: LIMITS, versions: { policy: 'p1', mapping: 'm1', mask: false } } });
      await insert('assistant.turn.step', step('s1', 'ok'));
      await insert('assistant.turn.step', step('s1', 'ok'));
      await insert('assistant.turn.step', step('s2', 'ok'));
      await insert('assistant.turn.step', step('s3', 'refused', 0));
      await insert('assistant.turn.step', step('other', 'ok'), runTraceOf(randomUUID()));
      expect(await reader.read(id)).toMatchObject({ started: { atMs: expect.any(Number) }, closed: undefined, steps: 2, refusedSteps: 1 });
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
      await store.enterWait(held.id, 'owner-a', 600_000);
      await store.requestDecision(held.id, 'decline');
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
