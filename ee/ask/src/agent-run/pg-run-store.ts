import { IDLE_IN_TRANSACTION_TIMEOUT_MS, AGENT_RUN_CAUSES, AGENT_RUN_ENDED_STATES, auditTransaction, agentRunEntrySchema, agentRunLeadsSchema, agentRunStepSchema, type StoreContext, commitTransaction } from '@neburyx/contracts';
import pg from 'pg';
import { z } from 'zod';
import type { ThreadClient, ThreadPool } from '../assistant/thread-store.js';
import { decisionLossOf, EXPIRY_BATCH, EXPIRY_HOLD_MS, LEASE_MS, type EndedState, type RunCause, type RunRow, type RunState, type RunWait } from './model.js';
import { AgentRunStoreError, DecisionNotRecordedError, type AgentRunStore, type LogResult, type LoggedWrite, type RemovalHook } from './run-store.js';

/** The size of the pool the store keeps of its own: every statement is short. */
const RUN_POOL_SIZE = 2;

const IN_PROGRESS = "state IN ('running', 'waiting')";

const INSERT = `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, owner_id, lease_until, step_summary, pattern_list_version, patterns_considered, hidden_types)
  SELECT $1::uuid, $2::uuid, i.id, $4::text, $5::boolean, $6::text, $7::text, $8::text, 'running', $9::int, $10::int, $11::int, $12::int, $13::int, now(), now() + $10::int * interval '1 millisecond', $14::text, now() + $15::int * interval '1 millisecond', $16::jsonb, $17::text, $18::int, $19::jsonb
  FROM investigations i WHERE i.id = $3::uuid AND i.status = 'open' AND i.deleted_at IS NULL FOR SHARE OF i
  ON CONFLICT (user_id) WHERE ${IN_PROGRESS} DO NOTHING RETURNING id`;
const FIND_BUSY = `SELECT id FROM agent_runs WHERE user_id = $1 AND ${IN_PROGRESS} LIMIT 1`;
const HELD = `id = $1 AND owner_id = $2 AND lease_until > now()`;
const RELEASE = `UPDATE agent_runs SET released = true, deadline_at = now() + limit_time_ms * interval '1 millisecond' WHERE ${HELD} AND released = false RETURNING id`;
const REMOVE = 'DELETE FROM agent_runs WHERE id = $1 AND owner_id = $2 AND released = false RETURNING id';
const PROGRESS = `UPDATE agent_runs SET usage_reads = $3, usage_steps = $4, usage_rows = $5, usage_refused_steps = $6, usage_model_calls = $7, step_summary = $8::jsonb, completed_calls = $9 WHERE ${HELD} AND closing_state IS NULL AND ${IN_PROGRESS} RETURNING id`;
const REQUEST_CANCEL = `UPDATE agent_runs SET cancel_requested = true, wait_decision = CASE WHEN state = 'waiting' AND wait_decision IS NULL THEN 'cancel' ELSE wait_decision END
  WHERE id = $1 AND ${IN_PROGRESS} AND closing_state IS NULL RETURNING id`;
const REQUEST_DECISION = `UPDATE agent_runs SET wait_decision = $2 WHERE id = $1 AND state = 'waiting' AND closing_state IS NULL AND wait_decision IS NULL AND wait_id = $3 AND wait_expires_at > now() RETURNING id`;
const APPEND = `UPDATE agent_runs SET steps = steps || $3::jsonb WHERE ${HELD} AND closing_state IS NULL AND ${IN_PROGRESS} RETURNING id`;
const SET_LEADS = `UPDATE agent_runs SET leads = $3::jsonb WHERE ${HELD} AND closing_state IS NULL AND ${IN_PROGRESS} RETURNING id`;
const RENEW = `UPDATE agent_runs SET lease_until = now() + $3::int * interval '1 millisecond' WHERE ${HELD} AND ${IN_PROGRESS} RETURNING id`;
const CLAIM = `UPDATE agent_runs SET closing_state = $3, closing_cause = $4 WHERE ${HELD} AND closing_state IS NULL AND ${IN_PROGRESS} RETURNING id`;
const AMEND = `UPDATE agent_runs SET closing_state = $3, closing_cause = $4 WHERE ${HELD} AND closing_state IS NOT NULL AND ${IN_PROGRESS} RETURNING id`;
const FINALIZE = `UPDATE agent_runs SET state = $3, cause = $4, closing_state = NULL, closing_cause = NULL, ended_at = now(), expires_at = now() + $5::int * interval '1 millisecond',
  steps = CASE WHEN $6 THEN '[]'::jsonb ELSE steps END, leads = CASE WHEN $6 THEN NULL ELSE leads END, plan_version = CASE WHEN $6 THEN '' ELSE plan_version END,
  waited_ms = waited_ms + CASE WHEN wait_started_at IS NULL THEN 0 ELSE floor(extract(epoch FROM now() - wait_started_at) * 1000)::bigint END, wait_started_at = NULL, wait_expires_at = NULL, wait_id = NULL, wait_step_key = NULL, wait_tool = NULL, wait_position = NULL, wait_max_reads = NULL, wait_reads_left = NULL,
  usage_reads = $7, usage_steps = $8, usage_rows = $9, usage_refused_steps = $10, usage_model_calls = $11, step_summary = $12::jsonb, completed_calls = $13
  WHERE ${HELD} AND closing_state IS NOT NULL RETURNING id`;
const ENTER_WAIT = `UPDATE agent_runs SET state = 'waiting', wait_started_at = now(), wait_expires_at = now() + $3::int * interval '1 millisecond',
  wait_id = $4, wait_step_key = $5, wait_tool = $6, wait_position = $7, wait_max_reads = $8, wait_reads_left = $9 WHERE ${HELD} AND state = 'running' AND closing_state IS NULL RETURNING id`;
const LEAVE_WAIT = `UPDATE agent_runs SET state = 'running', waited_ms = waited_ms + floor(extract(epoch FROM now() - wait_started_at) * 1000)::bigint, deadline_at = deadline_at + (now() - wait_started_at), wait_started_at = NULL, wait_expires_at = NULL, wait_decision = NULL, wait_id = NULL, wait_step_key = NULL, wait_tool = NULL, wait_position = NULL, wait_max_reads = NULL, wait_reads_left = NULL, step_summary = COALESCE($4::jsonb, step_summary)
  WHERE ${HELD} AND state = 'waiting' AND closing_state IS NULL AND wait_started_at IS NOT NULL
  AND (($3 = 'lapse' AND wait_expires_at <= now() AND wait_decision IS NULL) OR ($3 <> 'lapse' AND wait_decision = $3)) RETURNING id`;
const LAPSED = `SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms
  FROM agent_runs WHERE ${IN_PROGRESS} AND lease_until <= now() AND ($1::uuid IS NULL OR user_id = $1::uuid) ORDER BY started_at LIMIT 50`;
const TAKE_OVER = `UPDATE agent_runs SET owner_id = $2, lease_until = now() + $3::int * interval '1 millisecond', wait_id = NULL, wait_step_key = NULL, wait_tool = NULL, wait_position = NULL, wait_max_reads = NULL, wait_reads_left = NULL,
  closing_cause = CASE WHEN closing_state IS NULL THEN (CASE WHEN cancel_requested THEN 'cancelled-by-user' ELSE 'restart' END) ELSE closing_cause END,
  closing_state = COALESCE(closing_state, CASE WHEN cancel_requested THEN 'cancelled' ELSE 'failed' END)
  WHERE id = $1 AND released = true AND ${IN_PROGRESS} AND lease_until <= now() RETURNING closing_state, closing_cause, close_logged, expiry_logged, wait_decision, step_summary`;
const TOMBSTONE = 'SELECT floor(extract(epoch FROM last_held_at) * 1000) AS lease_ms FROM agent_run_tombstones WHERE run_id = $1';
const REMOVE_LAPSED = 'DELETE FROM agent_runs WHERE id = $1 AND released = false AND lease_until <= now() RETURNING id';
const UNCONFIRMED = `SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms
  FROM agent_runs WHERE state = 'failed' AND cause = 'audit' AND close_logged = false AND ended_at <= now() - $1::int * interval '1 millisecond' ORDER BY ended_at LIMIT 50`;
const REMOVE_EXPIRED = `WITH gone AS (DELETE FROM agent_runs WHERE id IN (SELECT id FROM agent_runs WHERE id = ANY($1::uuid[]) AND expires_at <= now() FOR UPDATE SKIP LOCKED) RETURNING *)
  SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms FROM gone`;
const EXPIRED = `WITH held AS (UPDATE agent_runs SET expiry_claim_until = now() + $1::int * interval '1 millisecond'
  WHERE id IN (SELECT id FROM agent_runs WHERE expires_at <= now() AND (expiry_claim_until IS NULL OR expiry_claim_until <= now()) ORDER BY expiry_claim_until NULLS FIRST, expires_at LIMIT $2 FOR UPDATE SKIP LOCKED) RETURNING *)
  SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms
  FROM held ORDER BY expires_at`;
const MARK_CLOSE = `UPDATE agent_runs SET close_logged = true WHERE ${HELD} AND closing_state IS NOT NULL AND close_logged = false RETURNING id`;
const MARK_EXPIRY_CLAIMED = `UPDATE agent_runs SET expiry_logged = true WHERE ${HELD} AND closing_state IS NOT NULL AND expiry_logged = false RETURNING id`;
const MARK_EXPIRY_ENDED = 'UPDATE agent_runs SET expiry_logged = true WHERE id = $1 AND closing_state IS NULL AND expires_at IS NOT NULL AND expiry_logged = false RETURNING id';
const ADMIT = `SELECT (owner_id = $2 AND lease_until > now() AND state = 'running' AND closing_state IS NULL) AS held, cancel_requested, deadline_at <= now() AS late FROM agent_runs WHERE id = $1`;
const UNCLEARED = `SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms
  FROM agent_runs WHERE (state IN ('cancelled', 'failed') OR (state = 'limit-reached' AND completed_calls = 0)) AND plan_version <> '' AND closing_state IS NULL AND ended_at IS NOT NULL ORDER BY ended_at LIMIT 50`;
const CLEAR_RECORD = `UPDATE agent_runs SET steps = '[]'::jsonb, leads = NULL, plan_version = '' WHERE id = $1 AND closing_state IS NULL AND (state IN ('cancelled', 'failed') OR (state = 'limit-reached' AND completed_calls = 0)) AND expiry_logged = true RETURNING id`;
const IS_MARKED = 'SELECT close_logged, expiry_logged FROM agent_runs WHERE id = $1';
const NOW = 'SELECT floor(extract(epoch FROM now()) * 1000) AS ms';
const GET_COLUMNS = `SELECT *, floor(extract(epoch FROM started_at) * 1000) AS started_ms, floor(extract(epoch FROM deadline_at) * 1000) AS deadline_ms, floor(extract(epoch FROM ended_at) * 1000) AS ended_ms,
  floor(extract(epoch FROM expires_at) * 1000) AS expires_ms, floor(extract(epoch FROM lease_until) * 1000) AS lease_ms, floor(extract(epoch FROM wait_started_at) * 1000) AS wait_started_ms, floor(extract(epoch FROM wait_expires_at) * 1000) AS wait_expires_ms`;
const GET = `${GET_COLUMNS} FROM agent_runs WHERE id = $1`;
const DECISION_LOST = `${GET_COLUMNS}, floor(extract(epoch FROM now()) * 1000) AS now_ms FROM agent_runs WHERE id = $1`;

interface Deps {
  readonly createPool: (config: pg.PoolConfig) => ThreadPool;
}

const defaultDeps: Deps = { createPool: (config) => new pg.Pool(config) };

const stateOf = z.enum(['running', 'waiting', ...AGENT_RUN_ENDED_STATES]);
const endedOf = z.enum(AGENT_RUN_ENDED_STATES);
const causeOf = z.enum(AGENT_RUN_CAUSES);
const entriesOf = z.array(agentRunEntrySchema);
const summaryOf = z.array(agentRunStepSchema);
const hiddenOf = z.strictObject({ entityTypes: z.array(z.string()), relationshipTypes: z.array(z.string()) });

const count = (value: unknown): number => Number(value);
const optionalNumber = (value: unknown): number | undefined => (value === null || value === undefined ? undefined : Number(value));

function waitOf(found: Readonly<Record<string, unknown>>): RunWait | undefined {
  const id = found['wait_id'];
  if (id === null || id === undefined) return undefined;
  const text = (value: unknown): string | undefined => (value === null || value === undefined ? undefined : String(value));
  return { id: String(id), stepKey: String(found['wait_step_key']), tool: text(found['wait_tool']), position: optionalNumber(found['wait_position']), maxReads: optionalNumber(found['wait_max_reads']), readsLeft: count(found['wait_reads_left']) };
}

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
    patternListVersion: String(found['pattern_list_version'] ?? ''),
    ...(found['patterns_considered'] === null || found['patterns_considered'] === undefined ? {} : { patternsConsidered: count(found['patterns_considered']) }),
    ...(found['hidden_types'] === null || found['hidden_types'] === undefined ? {} : { hiddenTypes: hiddenOf.parse(found['hidden_types']) }),
    planVersion: String(found['plan_version']),
    state: stateOf.parse(found['state']),
    cause: found['cause'] === null ? undefined : causeOf.parse(found['cause']),
    closing: closingState === null ? undefined : { state: endedOf.parse(closingState), cause: found['closing_cause'] === null ? undefined : causeOf.parse(found['closing_cause']) },
    limits: { reads: count(found['limit_reads']), timeMs: count(found['limit_time_ms']), steps: count(found['limit_steps']), rows: count(found['limit_rows']), references: count(found['limit_references']) },
    usage: { reads: count(found['usage_reads']), steps: count(found['usage_steps']), rows: count(found['usage_rows']), refusedSteps: count(found['usage_refused_steps']), modelCalls: count(found['usage_model_calls']), completedCalls: count(found['completed_calls']) },
    released: found['released'] === true,
    startedAtMs: count(found['started_ms']),
    deadlineAtMs: count(found['deadline_ms']),
    endedAtMs: optionalNumber(found['ended_ms']),
    expiresAtMs: optionalNumber(found['expires_ms']),
    ownerId: String(found['owner_id']),
    leaseUntilMs: count(found['lease_ms']),
    cancelRequested: found['cancel_requested'] === true,
    waitStartedAtMs: optionalNumber(found['wait_started_ms']),
    waitExpiresAtMs: optionalNumber(found['wait_expires_ms']),
    waitedMs: count(found['waited_ms']),
    waitDecision: found['wait_decision'] === null || found['wait_decision'] === undefined ? undefined : (String(found['wait_decision']) as RunRow['waitDecision']),
    wait: waitOf(found),
    summary: summaryOf.parse(found['step_summary']),
    entries: entriesOf.parse(found['steps'] ?? []),
    leads: found['leads'] === null || found['leads'] === undefined ? [] : agentRunLeadsSchema.parse(found['leads']),
    recordCleared: Array.isArray(found['steps']) && (found['steps'] as unknown[]).length === 0 && found['state'] !== 'running' && found['state'] !== 'waiting' && found['state'] !== 'finished' && found['state'] !== 'found-nothing',
    closeLogged: found['close_logged'] === true,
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
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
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
    } catch (error) {
      // a decision rolled back for want of its event says so; every other failure is the store's one fixed error
      throw error instanceof DecisionNotRecordedError ? error : new AgentRunStoreError();
    } finally {
      // a connection whose transaction could not be rolled back is destroyed, never returned to the pool with a transaction open
      (client as { release(destroy?: boolean): void }).release(broken);
    }
  }

  const changed = (text: string, values: readonly unknown[]): Promise<boolean> => withClient(async (client) => ((await client.query(text, values)).rows.length > 0));

  /** A write and the look that lets it stand, in one transaction: the look is made while the write holds its rows, and one that rejects keeps nothing. */
  async function looked(client: ThreadClient, discard: () => void, text: string, values: readonly unknown[], beforeWrite: (() => Promise<void>) | undefined): Promise<boolean> {
    if (beforeWrite === undefined) return (await client.query(text, values)).rows.length > 0;
    await client.query('BEGIN');
    try {
      const written = (await client.query(text, values)).rows.length > 0;
      if (written) await beforeWrite();
      await commitTransaction(client);
      return written;
    } catch (error) {
      await client.query('ROLLBACK').catch(discard);
      throw error;
    }
  }

  const changedIf = (text: string, values: readonly unknown[], beforeWrite: (() => Promise<void>) | undefined): Promise<boolean> => withClient((client, discard) => looked(client, discard, text, values, beforeWrite));

  /** One transaction: the mark is set by a compare-and-set that locks the row, the event is written through the same transaction, and both commit or neither does. A caller that finds the mark already set stores nothing. */
  const marked = (id: string, sql: string, values: readonly unknown[], column: 'close_logged' | 'expiry_logged', write: LoggedWrite): Promise<LogResult> =>
    withClient(async (client, discard) => {
      await client.query('BEGIN');
      try {
        if ((await client.query(sql, values)).rows.length === 0) {
          await client.query('ROLLBACK');
          const current = (await client.query(IS_MARKED, [id])).rows[0];
          return current !== undefined && current[column] === true ? ('already' as const) : ('lost' as const);
        }
        const held = auditTransaction((text, params) => client.query(text, params as unknown[]));
        await write(held.transaction);
        if (!held.committed((await client.query('COMMIT')).command)) throw new AgentRunStoreError();
        return 'logged' as const;
      } catch (error) {
        await client.query('ROLLBACK').catch(discard);
        throw error;
      }
    });

  return {
    insert: (run, beforeWrite) =>
      withClient(async (client, discard) => {
        const values = [run.id, run.userId, run.investigationId, run.sourceId, run.mask, run.policyVersion, run.mappingVersion, run.planVersion, run.limits.reads, run.limits.timeMs, run.limits.steps, run.limits.rows, run.limits.references, run.ownerId, LEASE_MS, JSON.stringify(run.summary), run.patternListVersion ?? '', run.patternsConsidered ?? null, run.hiddenTypes === undefined ? null : JSON.stringify(run.hiddenTypes)];
        for (let attempt = 0; attempt < 2; attempt += 1) {
          if (await looked(client, discard, INSERT, values, beforeWrite)) return { status: 'inserted' as const };
          const busy = (await client.query(FIND_BUSY, [run.userId])).rows[0];
          if (busy !== undefined) return { status: 'busy' as const, runId: String(busy['id']) };
          const found = (await client.query('SELECT status, deleted_at FROM investigations WHERE id = $1', [run.investigationId])).rows[0];
          if (found === undefined || found['deleted_at'] !== null) return { status: 'unavailable' as const, reason: 'missing' as const };
          if (found['status'] !== 'open') return { status: 'unavailable' as const, reason: 'closed' as const };
          if (attempt === 1) throw new AgentRunStoreError();
        }
        throw new AgentRunStoreError();
      }),
    release: (id, ownerId) => changed(RELEASE, [id, ownerId]),
    remove: (id, ownerId) => changed(REMOVE, [id, ownerId]),
    progress: (id, ownerId, usage, summary) => changed(PROGRESS, [id, ownerId, usage.reads, usage.steps, usage.rows, usage.refusedSteps, usage.modelCalls, JSON.stringify(summary), usage.completedCalls]),
    requestCancel: (id, beforeWrite) => changedIf(REQUEST_CANCEL, [id], beforeWrite),
    requestDecision: (id, waitId, decision, write) =>
      withClient(async (client, discard) => {
        const lost = async () => {
          const found = (await client.query(DECISION_LOST, [id])).rows[0];
          return { won: false as const, reason: decisionLossOf(found === undefined ? undefined : rowOf(found), waitId, Number(found?.['now_ms'])) };
        };
        if (write === undefined) return (await client.query(REQUEST_DECISION, [id, decision, waitId])).rows.length > 0 ? { won: true as const } : lost();
        // one transaction: the compare-and-set locks the row, the decision's event is written through the same transaction, and both commit or neither does
        await client.query('BEGIN');
        try {
          if ((await client.query(REQUEST_DECISION, [id, decision, waitId])).rows.length === 0) {
            await client.query('ROLLBACK');
            return lost();
          }
          const held = auditTransaction((text, params) => client.query(text, params as unknown[]));
          try {
            await write(held.transaction);
          } catch {
            throw new DecisionNotRecordedError();
          }
          if (!held.committed((await client.query('COMMIT')).command)) throw new AgentRunStoreError();
          return { won: true as const };
        } catch (error) {
          await client.query('ROLLBACK').catch(discard);
          throw error;
        }
      }),
    appendEntry: (id, ownerId, entry, beforeWrite) => changedIf(APPEND, [id, ownerId, JSON.stringify([entry])], beforeWrite),
    setLeads: (id, ownerId, leads, beforeWrite) => changedIf(SET_LEADS, [id, ownerId, JSON.stringify(leads)], beforeWrite),
    renew: (id, ownerId) => changed(RENEW, [id, ownerId, LEASE_MS]),
    claimEnd: (id, ownerId, state, cause) => changed(CLAIM, [id, ownerId, state, cause ?? null]),
    amendEnd: (id, ownerId, state, cause, beforeWrite) => changedIf(AMEND, [id, ownerId, state, cause ?? null], beforeWrite),
    finalize: (id, ownerId, outcome, beforeWrite) => changedIf(FINALIZE, [id, ownerId, outcome.state, outcome.cause ?? null, outcome.expiresInMs, outcome.clearRecord, outcome.usage.reads, outcome.usage.steps, outcome.usage.rows, outcome.usage.refusedSteps, outcome.usage.modelCalls, JSON.stringify(outcome.summary), outcome.usage.completedCalls], beforeWrite),
    enterWait: (id, ownerId, expiresInMs, wait) => changed(ENTER_WAIT, [id, ownerId, expiresInMs, wait.id, wait.stepKey, wait.tool ?? null, wait.position ?? null, wait.maxReads ?? null, wait.readsLeft]),
    leaveWait: (id, ownerId, mode, summary) => changed(LEAVE_WAIT, [id, ownerId, mode, summary === undefined ? null : JSON.stringify(summary)]),
    lapsed: (userId) => withClient(async (client) => (await client.query(LAPSED, [userId ?? null])).rows.map((found) => rowOf(found))),
    takeOver: (id, ownerId) =>
      withClient(async (client) => {
        const found = (await client.query(TAKE_OVER, [id, ownerId, LEASE_MS])).rows[0];
        return found === undefined ? undefined : { state: endedOf.parse(found['closing_state']), cause: found['closing_cause'] === null ? undefined : causeOf.parse(found['closing_cause']), closeLogged: found['close_logged'] === true, expiryLogged: found['expiry_logged'] === true, waitDecision: found['wait_decision'] === null || found['wait_decision'] === undefined ? undefined : (String(found['wait_decision']) as RunRow['waitDecision']), summary: summaryOf.parse(found['step_summary']) };
      }),
    tombstone: (id) =>
      withClient(async (client) => {
        const found = (await client.query(TOMBSTONE, [id])).rows[0];
        return found === undefined ? undefined : { leaseLastHeldMs: Number(found['lease_ms']) };
      }),
    admit: (id, ownerId) =>
      withClient(async (client) => {
        const found = (await client.query(ADMIT, [id, ownerId])).rows[0];
        if (found === undefined || found['held'] !== true) return 'lost' as const;
        if (found['cancel_requested'] === true) return 'cancel' as const;
        return found['late'] === true ? ('deadline' as const) : ('ok' as const);
      }),
    unclearedRecords: () => withClient(async (client) => (await client.query(UNCLEARED)).rows.map((found) => rowOf(found))),
    clearRecord: (id) => changed(CLEAR_RECORD, [id]),
    removeLapsed: (id) => changed(REMOVE_LAPSED, [id]),
    unconfirmed: (olderThanMs) => withClient(async (client) => (await client.query(UNCONFIRMED, [olderThanMs])).rows.map((found) => rowOf(found))),
    now: () => withClient(async (client) => Number((await client.query(NOW)).rows[0]?.['ms'])),
    expired: () => withClient(async (client) => (await client.query(EXPIRED, [EXPIRY_HOLD_MS, EXPIRY_BATCH])).rows.map((found) => rowOf(found))),
    logClose: (id, ownerId, write) => marked(id, MARK_CLOSE, [id, ownerId], 'close_logged', write),
    logExpiry: (id, ownerId, write) => (ownerId === undefined ? marked(id, MARK_EXPIRY_ENDED, [id], 'expiry_logged', write) : marked(id, MARK_EXPIRY_CLAIMED, [id, ownerId], 'expiry_logged', write)),
    removeExpired: (ids: readonly string[], hook?: RemovalHook) =>
      withClient(async (client, discard) => {
        await client.query('BEGIN');
        try {
          const removed = (await client.query(REMOVE_EXPIRED, [ids])).rows.map((found) => rowOf(found));
          if (removed.length > 0) await hook?.(removed.map((row) => row.id), (text, values) => client.query(text, values));
          await commitTransaction(client);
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
