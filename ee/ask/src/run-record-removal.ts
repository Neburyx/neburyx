import { DEFAULT_RUN_LIMITS, RUN_REMOVAL_FAILED_ACTION, createAgentRuns, createPgAgentRunStore, createPgRunAuditReader, AgentRunStoreError, type AgentRunStore, type RunAuditReader } from './agent-run/index.js';
import { createPgAssistantRunStore, type AssistantRunStore } from './assistant/run-store.js';
import { readAssistantRunRetentionDays } from './assistant/settings.js';
import { createPgSummaryRunStore, type SummaryRunStore } from './case-summary/run-store.js';
import { readSummaryRetentionDays } from './case-summary/settings.js';
import { IDLE_IN_TRANSACTION_TIMEOUT_MS, type AuditEvent, type RunRecordRemoval, type RunRecordRemovalContext, type StoreContext } from '@neburyx/contracts';
import pg from 'pg';

const MILLISECONDS_A_DAY = 24 * 60 * 60 * 1000;
/** The retention is in days, so an hour is fine. */
const RETENTION_INTERVAL_MS = 60 * 60 * 1000;

type RecordTable = 'summary_runs' | 'assistant_runs' | 'agent_runs';
const TABLES: readonly RecordTable[] = ['summary_runs', 'assistant_runs', 'agent_runs'];
const PRESENT_TABLES = 'SELECT name FROM unnest($1::text[]) AS name WHERE to_regclass(name) IS NOT NULL';

export interface RunRecordRemovalOptions {
  /** Only a test sets this: the clock the age is measured by. */
  readonly now?: () => number;
  /** Only a test sets this: how often the removal runs, in milliseconds. */
  readonly intervalMs?: number;
  /** Only a test sets these, to stores that open no connection. */
  readonly tables?: () => Promise<readonly string[]>;
  readonly summaryRunStore?: (context: StoreContext) => SummaryRunStore;
  readonly assistantRunStore?: (context: StoreContext) => AssistantRunStore;
  readonly agentRunStore?: (context: StoreContext) => AgentRunStore & { close(): Promise<void> };
  readonly auditReader?: (context: StoreContext) => { readonly read: RunAuditReader; close(): Promise<void> };
}

function tablesOf(context: StoreContext): { readonly present: () => Promise<readonly string[]>; readonly close: () => Promise<void> } {
  const pool = new pg.Pool({
    connectionString: context.databaseUrl,
    max: 1,
    ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
    connectionTimeoutMillis: context.connectionTimeoutMs,
    statement_timeout: context.statementTimeoutMs,
    query_timeout: context.queryTimeoutMs,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
  });
  pool.on('error', context.onConnectionError);
  return { present: async () => (await pool.query<{ name: string }>(PRESENT_TABLES, [TABLES])).rows.map((row) => row.name), close: () => pool.end() };
}

/**
 * Removes the records of summary runs, assistant turns and agent runs that are past their age, at once and then every hour. It reads none of the AI switches and needs no provider key: a record can hold values of the source, so it goes
 * when its time is up whether or not the feature that wrote it is still on. A record of an agent run goes by the run's own expiry, with its audit events, exactly as a run of the agent removes it.
 */
export function openRunRecordRemoval(context: RunRecordRemovalContext, options: RunRecordRemovalOptions = {}): RunRecordRemoval {
  const { logger, env } = context;
  const now = options.now ?? Date.now;
  const tables = options.tables === undefined ? tablesOf(context) : { present: options.tables, close: () => Promise.resolve() };
  const summaries = (options.summaryRunStore ?? createPgSummaryRunStore)(context);
  const turns = (options.assistantRunStore ?? createPgAssistantRunStore)(context);
  const agentStore = (options.agentRunStore ?? createPgAgentRunStore)(context);
  const reader = (options.auditReader ?? createPgRunAuditReader)(context);
  // the same lifecycle the agent uses, for its removal alone: nothing here starts a run, so a scope or a dispatch is never asked for
  const agent = createAgentRuns({
    store: agentStore,
    durable: () => context.durable,
    queue: (event: AuditEvent) => {
      // the pass of the agent's records reports its own failure as an event alone, so it is logged here too
      if (event.action === RUN_REMOVAL_FAILED_ACTION) logger.warn({ event: 'agent-runs.removal_failed' }, 'the removal of old agent run records failed');
      context.queued.record(event).catch(() => logger.warn({ event: 'agent.queued_event_failed' }, 'a loss-tolerant event of an agent run could not be queued'));
    },
    resolveScope: () => Promise.resolve({ status: 'not-available' }),
    createDispatch: () => {
      throw new AgentRunStoreError();
    },
    limits: DEFAULT_RUN_LIMITS,
    runEvents: reader.read,
    ...(context.auditWriteTimeoutMs === undefined ? {} : { auditWriteTimeoutMs: context.auditWriteTimeoutMs }),
    now,
  });

  const removeByAge = async (kind: 'summary-runs' | 'assistant-runs', what: string, days: number | undefined, remove: (cutoff: Date) => Promise<number>): Promise<void> => {
    if (days === undefined) {
      logger.warn({ event: `${kind}.retention_unreadable` }, `the retention setting of ${what} cannot be read, so none are removed`);
      return;
    }
    await remove(new Date(now() - days * MILLISECONDS_A_DAY)).catch(() => logger.warn({ event: `${kind}.removal_failed` }, `the removal of ${what} failed`));
  };

  let stopped = false;
  const removeAll = async (): Promise<void> => {
    // a database made without a kind's files has none of its records
    const present = new Set(await tables.present());
    if (present.has('summary_runs')) await removeByAge('summary-runs', 'old case summary records', readSummaryRetentionDays(env), (cutoff) => summaries.removeStartedBefore(cutoff));
    if (present.has('assistant_runs')) await removeByAge('assistant-runs', 'old assistant turn records', readAssistantRunRetentionDays(env), (cutoff) => turns.removeStartedBefore(cutoff));
    // one call of the agent's pass takes a bounded batch, so a backlog is taken batch after batch
    while (present.has('agent_runs') && !stopped && (await agent.expire()) > 0);
  };

  let running: Promise<void> | undefined;
  const pass = (): void => {
    running ??= removeAll()
      .catch(() => logger.warn({ event: 'run-records.removal_failed' }, 'the removal of old run records failed'))
      .finally(() => {
        running = undefined;
      });
  };
  pass();
  const timer = setInterval(pass, options.intervalMs ?? RETENTION_INTERVAL_MS);
  timer.unref();

  let closing: Promise<void> | undefined;
  return {
    close: () =>
      (closing ??= (async () => {
        stopped = true;
        clearInterval(timer);
        await running;
        const ended = await Promise.allSettled([tables.close(), summaries.close(), turns.close(), agentStore.close(), reader.close()]);
        const failed = ended.find((result) => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
      })()),
  };
}
