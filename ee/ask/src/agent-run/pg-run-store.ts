import { AGENT_RUN_CAUSES, AGENT_RUN_ENDED_STATES, agentRunEntrySchema, agentRunLeadsSchema, type StoreContext } from '@neburyx/contracts';
import pg from 'pg';
import { z } from 'zod';
import type { ThreadClient, ThreadPool } from '../assistant/thread-store.js';
import { EXPIRY_BATCH, EXPIRY_HOLD_MS, LEASE_MS, type EndedState, type RunCause, type RunRow, type RunState } from './model.js';
import { AgentRunStoreError, type AgentRunStore, type RemovalHook } from './run-store.js';

/** The size of the pool the store keeps of its own: every statement is short. */
const RUN_POOL_SIZE = 2;

const IN_PROGRESS = "state IN ('running', 'waiting')";

const INSERT = `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, owner_id, lease_until, step_summary)
  SELECT $1::uuid, $2::uuid, i.id, $4::text, $5::boolean, $6::text, $7::text, $8::text, 'running', $9::int, $10::int, $11::int, $12::int, $13::int, now(), now() + $10::int * interval '1 millisecond', $14::text, now() + $15::int * interval '1 millisecond', $16::jsonb
  FROM investigations i WHERE i.id = $3::uuid AND i.status = 'open' AND i.deleted_at IS NULL
  ON CONFLICT (user_id) WHERE ${IN_PROGRESS} DO NOTHING RETURNING id`;
const FIND_BUSY = `SELECT id FROM agent_runs WHERE user_id = $1 AND ${IN_PROGRESS} LIMIT 1`;
const HELD = `id = $1 AND owner_id = $2 AND lease_until > now()`;
const RELEASE = `UPDATE agent_runs SET released = true, deadline_at = now() + limit_time_ms * interval '1 millisecond' WHERE ${HELD} AND released = false RETURNING id`;
const REMOVE = 'DELETE FROM agent_runs WHERE id = $1 AND owner_id = $2 AND released = false RETURNING id';
const PROGRESS = `UPDATE agent_runs SET usage_reads = $3, usage_steps = $4, usage_rows = $5, usage_refused_steps = $6, usage_model_calls = $7, step_summary = $8::jsonb WHERE ${HELD} AND closing_state IS NULL AND ${IN_PROGRESS} RETURNING id`;
const REQUEST_CANCEL = `UPDATE agent_runs SET cancel_requested = true, wait_decision = CASE WHEN state = 'waiting' AND wait_decision IS NULL THEN 'cancel' ELSE wait_decision END
  WHERE id = $1 AND ${IN_PROGRESS} AND closing_state IS NULL RETURNING id`;
const REQUEST_DECISION = `UPDATE agent_runs SET wait_decision = $2 WHERE id = $1 AND state = 'waiting' AND closing_state IS NULL AND wait_decision IS NULL RETURNING id`;
const APPEND = `UPDATE agent_runs SET steps = steps || $3::jsonb WHERE ${HELD} AND closing_state IS NULL AND ${IN_PROGRESS} RETURNING id`;
const SET_LEADS = `UPDATE agent_runs SET leads = $3::jsonb WHERE ${HELD} AND closing_state IS NULL AND ${IN_PROGRESS} RETURNING id`;
const RENEW = `UPDATE agent_runs SET lease_until = now() + $3::int * interval '1 millisecond' WHERE ${HELD} AND ${IN_PROGRESS} RETURNING id`;
const CLAIM = `UPDATE agent_runs SET closing_state = $3, closing_cause = $4 WHERE ${HELD} AND closing_state IS NULL AND ${IN_PROGRESS} RETURNING id`;
const FINALIZE = `UPDATE agent_runs SET state = $3, cause = $4, closing_state = NULL, closing_cause = NULL, ended_at = now(), expires_at = now() + $5::int * interval '1 millisecond',
  steps = CASE WHEN $6 THEN '[]'::jsonb ELSE steps END, leads = CASE WHEN $6 THEN NULL ELSE leads END, plan_version = CASE WHEN $6 THEN '' ELSE plan_version END,
  waited_ms = waited_ms + CASE WHEN wait_started_at IS NULL THEN 0 ELSE floor(extract(epoch FROM now() - wait_started_at) * 1000)::bigint END, wait_started_at = NULL, wait_expires_at = NULL,
  usage_reads = $7, usage_steps = $8, usage_rows = $9, usage_refused_steps = $10, usage_model_calls = $11, step_summary = $12::jsonb, expiry_logged = $13
  WHERE id = $1 AND owner_id = $2 AND closing_state IS NOT NULL RETURNING id`;
const ENTER_WAIT = `UPDATE agent_runs SET state = 'waiting', wait_started_at = now(), wait_expires_at = now() + $3::int * interval '1 millisecond' WHERE ${HELD} AND state = 'running' AND closing_state IS NULL RETURNING id`;
const LEAVE_WAIT = `UPDATE agent_runs SET state = 'running', waited_ms = waited_ms + floor(extract(epoch FROM now() - wait_started_at) * 1000)::bigint, deadline_at = deadline_at + (now() - wait_started_at), wait_started_at = NULL, wait_expires_at = NULL, wait_decision = NULL
  WHERE ${HELD} AND state = 'waiting' AND closing_state IS NULL AND wait_started_at IS NOT NULL AND ($3::boolean = false OR (wait_expires_at <= now() AND wait_decision IS NULL)) RETURNING id`;
const LAPSED = `SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms
  FROM agent_runs WHERE ${IN_PROGRESS} AND lease_until <= now() AND ($1::uuid IS NULL OR user_id = $1::uuid) ORDER BY started_at LIMIT 50`;
const TAKE_OVER = `UPDATE agent_runs SET owner_id = $2, lease_until = now() + $3::int * interval '1 millisecond',
  closing_cause = CASE WHEN closing_state IS NULL THEN (CASE WHEN cancel_requested THEN 'cancelled-by-user' ELSE 'restart' END) ELSE closing_cause END,
  closing_state = COALESCE(closing_state, CASE WHEN cancel_requested THEN 'cancelled' ELSE 'failed' END)
  WHERE id = $1 AND released = true AND ${IN_PROGRESS} AND lease_until <= now() RETURNING closing_state, closing_cause`;
const REMOVE_LAPSED = 'DELETE FROM agent_runs WHERE id = $1 AND released = false AND lease_until <= now() RETURNING id';
const UNCONFIRMED = `SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms
  FROM agent_runs WHERE state = 'failed' AND cause = 'audit' AND ended_at <= now() - $1::int * interval '1 millisecond' ORDER BY ended_at LIMIT 50`;
const REMOVE_EXPIRED = `WITH gone AS (DELETE FROM agent_runs WHERE id IN (SELECT id FROM agent_runs WHERE id = ANY($1::uuid[]) AND expires_at <= now() FOR UPDATE SKIP LOCKED) RETURNING *)
  SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms FROM gone`;
const EXPIRED = `WITH held AS (UPDATE agent_runs SET expiry_claim_until = now() + $1::int * interval '1 millisecond'
  WHERE id IN (SELECT id FROM agent_runs WHERE expires_at <= now() AND (expiry_claim_until IS NULL OR expiry_claim_until <= now()) ORDER BY expiry_claim_until NULLS FIRST, expires_at LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING *)
  SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms
  FROM held ORDER BY expires_at`;
const MARK_LOGGED = 'UPDATE agent_runs SET expiry_logged = true WHERE id = $1 AND expires_at IS NOT NULL RETURNING id';
const NOW = 'SELECT floor(extract(epoch FROM now()) * 1000) AS ms';
const GET = `SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms FROM agent_runs WHERE id = $1`;

interface Deps {
  readonly createPool: (config: pg.PoolConfig) => ThreadPool;
}

const defaultDeps: Deps = { createPool: (config) => new pg.Pool(config) };

const stateOf = z.enum(['running', 'waiting', ...AGENT_RUN_ENDED_STATES]);
const endedOf = z.enum(AGENT_RUN_ENDED_STATES);
const causeOf = z.enum(AGENT_RUN_CAUSES);
const entriesOf = z.array(agentRunEntrySchema);

const count = (value: unknown): number => Number(value);
const optionalMs = (value: unknown): number | undefined => (value === null || value === undefined ? undefined : Number(value));

function rowOf(found: Readonly<Record<string, unknown>>): RunRow {
  const closingState = found['closing_state'];
  return {
    id: String(found['id']),
    userId: String(found['user_id']),
    investigationId: String(found['investigation_id']),
    sourceId: String(found['source_id']),
    mask: found['mask'] === true,
    policyVersion: String(found['policy_version']),
    mappingVersion: String(found['mapping_version']),
    planVersion: String(found['plan_version']),
    state: stateOf.parse(found['state']),
    cause: found['cause'] === null ? undefined : causeOf.parse(found['cause']),
    closing: closingState === null ? undefined : { state: endedOf.parse(closingState), cause: found['closing_cause'] === null ? undefined : causeOf.parse(found['closing_cause']) },
    limits: { reads: count(found['limit_reads']), timeMs: count(found['limit_time_ms']), steps: count(found['limit_steps']), rows: count(found['limit_rows']), references: count(found['limit_references']) },
    usage: { reads: count(found['usage_reads']), steps: count(found['usage_steps']), rows: count(found['usage_rows']), refusedSteps: count(found['usage_refused_steps']), modelCalls: count(found['usage_model_calls']) },
    released: found['released'] === true,
    startedAtMs: count(found['started_ms']),
    deadlineAtMs: count(found['deadline_ms']),
    endedAtMs: optionalMs(found['ended_ms']),
    expiresAtMs: optionalMs(found['expires_ms']),
    ownerId: String(found['owner_id']),
    leaseUntilMs: count(found['lease_ms']),
    cancelRequested: found['cancel_requested'] === true,
    waitStartedAtMs: optionalMs(found['wait_started_ms']),
    waitExpiresAtMs: optionalMs(found['wait_expires_ms']),
    waitedMs: count(found['waited_ms']),
    waitDecision: found['wait_decision'] === null || found['wait_decision'] === undefined ? undefined : (String(found['wait_decision']) as RunRow['waitDecision']),
    summary: found['step_summary'] as RunRow['summary'],
    entries: entriesOf.parse(found['steps'] ?? []),
    leads: found['leads'] === null || found['leads'] === undefined ? [] : agentRunLeadsSchema.parse(found['leads']),
    recordCleared: Array.isArray(found['steps']) && (found['steps'] as unknown[]).length === 0 && found['state'] !== 'running' && found['state'] !== 'waiting' && found['state'] !== 'finished' && found['state'] !== 'found-nothing',
    expiryLogged: found['expiry_logged'] === true,
  };
}

/** Keeps the runs through the application's own database login, on a pool of its own. Any failure is the fixed error, so the caller can fail closed. */
export function createPgAgentRunStore(context: StoreContext, deps: Deps = defaultDeps): AgentRunStore & { close(): Promise<void> } {
  const pool = deps.createPool({
    connectionString: context.databaseUrl,
    max: RUN_POOL_SIZE,
    ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
    connectionTimeoutMillis: context.connectionTimeoutMs,
    statement_timeout: context.statementTimeoutMs,
    query_timeout: context.queryTimeoutMs,
  });
  pool.on('error', context.onConnectionError);
  let closing: Promise<void> | undefined;

  async function withClient<T>(work: (client: ThreadClient, discard: () => void) => Promise<T>): Promise<T> {
    let client: ThreadClient;
    try {
      client = await pool.connect();
    } catch {
      throw new AgentRunStoreError();
    }
    let broken = false;
    try {
      return await work(client, () => {
        broken = true;
      });
    } catch {
      throw new AgentRunStoreError();
    } finally {
      // a connection whose transaction could not be rolled back is destroyed, never returned to the pool with a transaction open
      (client as { release(destroy?: boolean): void }).release(broken);
    }
  }

  const changed = (text: string, values: readonly unknown[]): Promise<boolean> => withClient(async (client) => ((await client.query(text, values)).rows.length > 0));

  return {
    insert: (run) =>
      withClient(async (client) => {
        const values = [run.id, run.userId, run.investigationId, run.sourceId, run.mask, run.policyVersion, run.mappingVersion, run.planVersion, run.limits.reads, run.limits.timeMs, run.limits.steps, run.limits.rows, run.limits.references, run.ownerId, LEASE_MS, JSON.stringify(run.summary)];
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if ((await client.query(INSERT, values)).rows.length > 0) return { status: 'inserted' as const };
          const busy = (await client.query(FIND_BUSY, [run.userId])).rows[0];
          if (busy !== undefined) return { status: 'busy' as const, runId: String(busy['id']) };
          if (attempt === 1 || (await client.query('SELECT 1 FROM investigations WHERE id = $1 AND status = $2 AND deleted_at IS NULL', [run.investigationId, 'open'])).rows.length === 0) return { status: 'unavailable' as const };
        }
        throw new AgentRunStoreError();
      }),
    release: (id, ownerId) => changed(RELEASE, [id, ownerId]),
    remove: (id, ownerId) => changed(REMOVE, [id, ownerId]),
    progress: (id, ownerId, usage, summary) => changed(PROGRESS, [id, ownerId, usage.reads, usage.steps, usage.rows, usage.refusedSteps, usage.modelCalls, JSON.stringify(summary)]),
    requestCancel: (id) => changed(REQUEST_CANCEL, [id]),
    requestDecision: (id, decision) => changed(REQUEST_DECISION, [id, decision]),
    appendEntry: (id, ownerId, entry) => changed(APPEND, [id, ownerId, JSON.stringify([entry])]),
    setLeads: (id, ownerId, leads) => changed(SET_LEADS, [id, ownerId, JSON.stringify(leads)]),
    renew: (id, ownerId) => changed(RENEW, [id, ownerId, LEASE_MS]),
    claimEnd: (id, ownerId, state, cause) => changed(CLAIM, [id, ownerId, state, cause ?? null]),
    finalize: (id, ownerId, outcome) => changed(FINALIZE, [id, ownerId, outcome.state, outcome.cause ?? null, outcome.expiresInMs, outcome.clearRecord, outcome.usage.reads, outcome.usage.steps, outcome.usage.rows, outcome.usage.refusedSteps, outcome.usage.modelCalls, JSON.stringify(outcome.summary), outcome.expiryLogged]),
    enterWait: (id, ownerId, expiresInMs) => changed(ENTER_WAIT, [id, ownerId, expiresInMs]),
    leaveWait: (id, ownerId, onlyIfExpired = false) => changed(LEAVE_WAIT, [id, ownerId, onlyIfExpired]),
    lapsed: (userId) => withClient(async (client) => (await client.query(LAPSED, [userId ?? null])).rows.map((found) => rowOf(found))),
    takeOver: (id, ownerId) =>
      withClient(async (client) => {
        const found = (await client.query(TAKE_OVER, [id, ownerId, LEASE_MS])).rows[0];
        return found === undefined ? undefined : { state: String(found['closing_state']) as EndedState, cause: found['closing_cause'] === null ? undefined : (String(found['closing_cause']) as RunCause) };
      }),
    removeLapsed: (id) => changed(REMOVE_LAPSED, [id]),
    unconfirmed: (olderThanMs) => withClient(async (client) => (await client.query(UNCONFIRMED, [olderThanMs])).rows.map((found) => rowOf(found))),
    now: () => withClient(async (client) => Number((await client.query(NOW)).rows[0]?.['ms'])),
    expired: () => withClient(async (client) => (await client.query(EXPIRED, [EXPIRY_HOLD_MS, EXPIRY_BATCH])).rows.map((found) => rowOf(found))),
    markExpiryLogged: (id) => changed(MARK_LOGGED, [id]),
    removeExpired: (ids: readonly string[], hook?: RemovalHook) =>
      withClient(async (client, discard) => {
        await client.query('BEGIN');
        try {
          const removed = (await client.query(REMOVE_EXPIRED, [ids])).rows.map((found) => rowOf(found));
          if (removed.length > 0) await hook?.(removed.map((row) => row.id), (text, values) => client.query(text, values));
          await client.query('COMMIT');
          return removed;
        } catch (error) {
          await client.query('ROLLBACK').catch(discard);
          throw error;
        }
      }),
    get: (id) =>
      withClient(async (client) => {
        const found = (await client.query(GET, [id])).rows[0];
        return found === undefined ? undefined : rowOf(found);
      }),
    close: () => (closing ??= pool.end()),
  };
}
