import { agentRunAuditDetailSchema, assistantStepAuditDetailSchema, type StoreContext } from '@neburyx/contracts';
import { STEP_ACTION } from '@neburyx/ee-assistant-agent';
import pg from 'pg';
import type { ThreadClient, ThreadPool } from '../assistant/thread-store.js';
import { AgentRunStoreError } from './run-store.js';

/** Every event of a run, its start, its steps and its end, carries this trace, so the audit can be read by run ID. */
export const runTraceOf = (runId: string): string => `run-${runId}`;

/** What the durable audit holds of one run: the times are the audit store's own clock, in milliseconds. */
export interface RunAuditEvidence {
  readonly started: { readonly atMs: number } | undefined;
  readonly closed: { readonly atMs: number; readonly state: string; readonly cause: string | undefined; readonly steps: number; readonly refusedSteps: number; readonly unconfirmedSteps: number } | undefined;
  /** Distinct step IDs with an event whose outcome was not a refusal before dispatch. */
  readonly steps: number;
  /** Distinct step IDs with an event whose outcome was a refusal before dispatch. */
  readonly refusedSteps: number;
  /** Step events beyond the first of a step ID: a step has exactly one event, so any is a defect of the record. */
  readonly duplicateSteps: number;
}

export type RunAuditReader = (runId: string) => Promise<RunAuditEvidence>;

const REFUSED_OUTCOMES: ReadonlySet<string> = new Set(['refused', 'denied', 'not-offered', 'over-ceiling', 'invalid-arguments']);
const RUN_ACTIONS = ['agent.run.started', 'agent.run.closed'];
const READ = `SELECT action, detail, floor(extract(epoch FROM at) * 1000) AS at_ms FROM audit_events WHERE trace_id = $1 AND action = ANY($2::text[]) ORDER BY at`;
const READER_POOL_SIZE = 1;

interface Deps {
  readonly createPool: (config: pg.PoolConfig) => ThreadPool;
}

const defaultDeps: Deps = { createPool: (config) => new pg.Pool(config) };

/** Reads the events of a run from the durable audit by its trace; a failure is the fixed error, so a caller never takes the absence of an answer for the absence of events. */
export function createPgRunAuditReader(context: StoreContext, deps: Deps = defaultDeps): { readonly read: RunAuditReader; close(): Promise<void> } {
  const pool = deps.createPool({
    connectionString: context.databaseUrl,
    max: READER_POOL_SIZE,
    ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
    connectionTimeoutMillis: context.connectionTimeoutMs,
    statement_timeout: context.statementTimeoutMs,
    query_timeout: context.queryTimeoutMs,
  });
  pool.on('error', context.onConnectionError);
  let closing: Promise<void> | undefined;
  return {
    read: async (runId) => {
      let client: ThreadClient;
      try {
        client = await pool.connect();
      } catch {
        throw new AgentRunStoreError();
      }
      try {
        const found = (await client.query(READ, [runTraceOf(runId), [...RUN_ACTIONS, STEP_ACTION]])).rows;
        let started: RunAuditEvidence['started'];
        let closed: RunAuditEvidence['closed'];
        const steps = new Set<string>();
        const refused = new Set<string>();
        let stepRows = 0;
        for (const row of found) {
          const detail: unknown = row['detail'];
          const atMs = Number(row['at_ms']);
          if (row['action'] === 'agent.run.started') started = { atMs };
          else if (row['action'] === 'agent.run.closed') {
            const parsed = agentRunAuditDetailSchema.parse((detail as { run?: unknown } | null)?.run);
            if (parsed.phase === 'closed' && parsed.runId === runId) closed = { atMs, state: parsed.state, cause: parsed.cause, steps: parsed.steps, refusedSteps: parsed.refusedSteps, unconfirmedSteps: parsed.unconfirmedSteps ?? 0 };
          } else {
            const step = assistantStepAuditDetailSchema.parse((detail as { step?: unknown } | null)?.step);
            stepRows += 1;
            (REFUSED_OUTCOMES.has(step.outcome) ? refused : steps).add(step.stepId);
          }
        }
        return { started, closed, steps: steps.size, refusedSteps: refused.size, duplicateSteps: stepRows - new Set([...steps, ...refused]).size };
      } catch {
        throw new AgentRunStoreError();
      } finally {
        client.release();
      }
    },
    close: () => (closing ??= pool.end()),
  };
}
