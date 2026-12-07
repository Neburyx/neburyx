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

/** One step event of a run as its checked list reads it: the step, its tool, kind and outcome and its completion codes. No value, no reference, no count. */
export interface RunStepEvent {
  readonly stepId: string;
  readonly tool: string;
  readonly kind?: string;
  readonly outcome: string;
  readonly codes?: readonly string[];
}

/** What the durable audit holds of a run for its checked list: the plan version it started under, how it closed and its step events in order, the first of each step ID. */
export interface RunEvents {
  readonly started: { readonly planVersion: string } | undefined;
  readonly closed: { readonly state: string; readonly cause: string | undefined; readonly steps: number; readonly refusedSteps: number } | undefined;
  readonly steps: readonly RunStepEvent[];
}

/** Reads the events of one run, at most `max` of them, oldest first; the caller has already found the run to be the viewer's own. */
export type RunEventsReader = (runId: string, max: number) => Promise<RunEvents>;

const REFUSED_OUTCOMES: ReadonlySet<string> = new Set(['refused', 'denied', 'not-offered', 'over-ceiling', 'invalid-arguments']);
const RUN_ACTIONS = ['agent.run.started', 'agent.run.closed'];
const READ = `SELECT action, detail, floor(extract(epoch FROM at) * 1000) AS at_ms FROM audit_events WHERE trace_id = $1 AND action = ANY($2::text[]) ORDER BY at`;
const READ_BOUNDED = `SELECT action, detail FROM audit_events WHERE trace_id = $1 AND action = ANY($2::text[]) ORDER BY at LIMIT $3`;
const READER_POOL_SIZE = 1;

interface Deps {
  readonly createPool: (config: pg.PoolConfig) => ThreadPool;
}

const defaultDeps: Deps = { createPool: (config) => new pg.Pool(config) };

/** The run's events as its checked list reads them, from the rows of the audit table in their order: a malformed row is the fixed error, never skipped. */
export function runEventsOf(runId: string, found: readonly Readonly<Record<string, unknown>>[]): RunEvents {
  let started: RunEvents['started'];
  let closed: RunEvents['closed'];
  const steps: RunStepEvent[] = [];
  const seen = new Set<string>();
  for (const row of found) {
    const detail: unknown = row['detail'];
    if (row['action'] === 'agent.run.started' || row['action'] === 'agent.run.closed') {
      const parsed = agentRunAuditDetailSchema.parse((detail as { run?: unknown } | null)?.run);
      if (!('runId' in parsed) || parsed.runId !== runId) continue;
      if (parsed.phase === 'started') started = { planVersion: parsed.planVersion };
      else if (parsed.phase === 'closed') closed = { state: parsed.state, cause: parsed.cause, steps: parsed.steps, refusedSteps: parsed.refusedSteps };
      continue;
    }
    const step = assistantStepAuditDetailSchema.parse((detail as { step?: unknown } | null)?.step);
    if (seen.has(step.stepId)) continue;
    seen.add(step.stepId);
    steps.push({ stepId: step.stepId, tool: step.tool, ...(step.kind === undefined ? {} : { kind: step.kind }), outcome: step.outcome, ...(step.codes === undefined ? {} : { codes: [...step.codes] }) });
  }
  return { started, closed, steps };
}

/** Reads the events of a run from the durable audit by its trace; a failure is the fixed error, so a caller never takes the absence of an answer for the absence of events. */
export function createPgRunAuditReader(context: StoreContext, deps: Deps = defaultDeps): { readonly read: RunAuditReader; readonly events: RunEventsReader; close(): Promise<void> } {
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
    events: async (runId, max) => {
      let client: ThreadClient;
      try {
        client = await pool.connect();
      } catch {
        throw new AgentRunStoreError();
      }
      try {
        return runEventsOf(runId, (await client.query(READ_BOUNDED, [runTraceOf(runId), [...RUN_ACTIONS, STEP_ACTION], max])).rows);
      } catch {
        throw new AgentRunStoreError();
      } finally {
        client.release();
      }
    },
    close: () => (closing ??= pool.end()),
  };
}
