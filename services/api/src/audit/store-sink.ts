import { SYSTEM_ACTOR_ID, auditDetailSchema, type AuditCounts, type AuditEvent, type AuditSink, type AuditSinkContext } from '@neburyx/contracts';
import pg from 'pg';

const INSERT = `INSERT INTO audit_events (id, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`;
const COLUMN_COUNT = 11;
const SYSTEM_ACTOR = 'system';
const PROBE_TRACE = 'audit-store-probe';
/** The probe's row is rolled back and never stored, so it is not an event of the inventory. */
const PROBE_NAME = 'audit.probe';

export type StoreSinkErrorCode = 'AUDIT_DETAIL_REFUSED' | 'AUDIT_WRITE_FAILED';

/** What a refused or failed write says: a fixed code and message, never the event, the driver's text or a value. */
export class StoreSinkError extends Error {
  readonly code: StoreSinkErrorCode;

  constructor(code: StoreSinkErrorCode) {
    super(code === 'AUDIT_DETAIL_REFUSED' ? 'the audit event detail is not one of the known shapes' : 'the audit event could not be written');
    this.code = code;
  }
}

/** Why the start-up probe could not write: a fixed cause, never the driver's text. */
export type StoreProbeFailure = 'missing-table' | 'no-insert-right' | 'unreachable' | 'timeout';

export class StoreProbeError extends Error {
  readonly cause_: StoreProbeFailure;

  constructor(cause: StoreProbeFailure) {
    super(`the audit store cannot take a write (${cause})`);
    this.cause_ = cause;
  }
}

interface ProbeClient {
  query(text: string, values?: readonly unknown[]): Promise<unknown>;
  release(error?: boolean): void;
}

/** The part of a connection pool the store uses, so a test can stand in for it. */
export interface StorePool {
  query(text: string, values: readonly unknown[]): Promise<unknown>;
  connect(): Promise<ProbeClient>;
  end(): Promise<void>;
  on(event: 'error', listener: () => void): unknown;
}

export interface StoreSinkDeps {
  readonly createPool: (config: pg.PoolConfig) => StorePool;
}

const defaultDeps: StoreSinkDeps = { createPool: (config) => new pg.Pool(config) as unknown as StorePool };

/** What the writer counts beyond the figures `GET /readyz` shows: how a write that was refused was refused, and the writes whose end the caller did not see. */
interface StoreCounters {
  /** Rows the store acknowledged inside the deadline. */
  readonly written: number;
  /** Writes refused for any cause: a failed statement, the deadline, a full queue of writes, a stopped writer, a caller that gave up. */
  readonly refused: number;
  /** Refused because the writes in flight and waiting were already at the bound. */
  readonly saturated: number;
  /** Refused because the deadline came before an acknowledgement. */
  readonly timedOut: number;
  /** Writes that were acknowledged after the caller had been told they were refused: the row exists, the read was not answered. */
  readonly lateAcknowledged: number;
  /** Writes whose deadline came and whose outcome has not been seen yet: the row may or may not exist. */
  readonly unknownCommit: number;
  /** Writes in flight or waiting for a connection now. */
  readonly outstanding: number;
  /** Grouped statements sent: each holds the events of one or more reads and ends in one commit. */
  readonly batches: number;
}

/** The built-in audit store: the writer of every event that must be stored before a read is answered, and of the privileged actions. */
export interface AuditStore {
  readonly sink: AuditSink;
  /** The figures `GET /readyz` adds to its audit counts: rows written, writes refused, writes outstanding. */
  counts(): AuditCounts;
  counters(): StoreCounters;
  /** From now on a write is refused at once: nothing new starts while the process stops. Writes already in flight end as they would. */
  closeAdmission(): void;
  /** One transaction on the writer's own pool that inserts a row and rolls it back: proves the table, the application's right to insert and a write within the time limit, and leaves nothing behind. */
  probe(): Promise<void>;
  /** Ends the pool; waits for the writes in flight for at most `limitMs`, then lets go of them. */
  close(limitMs?: number): Promise<void>;
}

function valuesOf(event: AuditEvent, context: AuditSinkContext, detail: string | null): readonly unknown[] {
  return [
    context.newId(),
    event.actorId === SYSTEM_ACTOR ? SYSTEM_ACTOR_ID : event.actorId,
    event.actorRole ?? SYSTEM_ACTOR,
    event.action,
    event.result,
    event.sourceId ?? null,
    event.investigationId ?? null,
    event.resourceType ?? null,
    event.resourceRef ?? null,
    event.traceId,
    detail,
  ];
}

function probeFailureOf(error: unknown): StoreProbeFailure {
  const code: unknown = typeof error === 'object' && error !== null ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  if (code === '42P01') return 'missing-table';
  if (code === '42501') return 'no-insert-right';
  if (code === '57014') return 'timeout';
  const message = error instanceof Error ? error.message : '';
  return /timeout|timed out/i.test(message) ? 'timeout' : 'unreachable';
}

/** The writes in flight and waiting for a connection are bounded at sixteen times the pool (80 on the default pool of 5): a source lets 32 reads run at once and each read awaits its own event, so a lower bound would refuse reads the product admits; the write deadline bounds the wait itself. */
const WAIT_QUEUE_FACTOR = 16;
const DEFAULT_BATCH_WAIT_MS = 2;
const DEFAULT_BATCH_MAX_ROWS = 64;

/** One statement that inserts every row: a statement ends in one commit, so the rows of a group are stored together or not at all. */
function groupedInsert(rows: number): string {
  const tuples = Array.from({ length: rows }, (_, row) => `(${Array.from({ length: COLUMN_COUNT }, (_, column) => `$${String(row * COLUMN_COUNT + column + 1)}${column === COLUMN_COUNT - 1 ? '::jsonb' : ''}`).join(', ')})`);
  return `${INSERT.slice(0, INSERT.indexOf('\n'))}\n  VALUES ${tuples.join(', ')}`;
}

/**
 * Records audit events in `audit_events` through the application's own database login, or through the transaction a caller hands it so the event commits with the caller's change; it reads no source and logs nothing.
 * A write ends at `context.queryTimeoutMs` from the moment it is asked for, the wait for a connection included, and is refused at once when the writes outstanding are already at the bound.
 */
export function createAuditStore(context: AuditSinkContext, deps: StoreSinkDeps = defaultDeps): AuditStore {
  const pool = deps.createPool({
    connectionString: context.databaseUrl,
    max: context.poolSize,
    ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
    connectionTimeoutMillis: context.connectionTimeoutMs,
    statement_timeout: context.statementTimeoutMs,
    query_timeout: context.queryTimeoutMs,
  });
  pool.on('error', context.onConnectionError);
  const deadlineMs = context.queryTimeoutMs;
  const bound = Math.max(1, context.poolSize) * WAIT_QUEUE_FACTOR;
  const counted = { written: 0, refused: 0, saturated: 0, timedOut: 0, lateAcknowledged: 0, unknownCommit: 0, outstanding: 0, batches: 0 };
  const batchWaitMs = Math.max(0, context.batchWaitMs ?? DEFAULT_BATCH_WAIT_MS);
  const batchMaxRows = Math.max(1, context.batchMaxRows ?? DEFAULT_BATCH_MAX_ROWS);
  interface Member {
    readonly values: readonly unknown[];
    readonly signal: AbortSignal | undefined;
    readonly stored: () => void;
    readonly failed: () => void;
  }
  const held: Member[] = [];
  let flushTimer: NodeJS.Timeout | undefined;
  let admitting = true;
  let closing: Promise<void> | undefined;

  const refuse = (): never => {
    counted.refused += 1;
    throw new StoreSinkError('AUDIT_WRITE_FAILED');
  };

  /** Sends the held events as one statement. A member whose caller has already given up is not written; the others are released only when the statement has committed, and all fail when it does not. */
  function flush(): void {
    if (flushTimer !== undefined) clearTimeout(flushTimer);
    flushTimer = undefined;
    const group = held.splice(0, batchMaxRows);
    if (held.length > 0) flushTimer = setTimeout(flush, batchWaitMs);
    const members = group.filter((member) => {
      if (member.signal?.aborted !== true) return true;
      member.failed();
      return false;
    });
    if (members.length === 0) return;
    counted.batches += 1;
    // the driver's error can hold the failing rows, so no member sees it
    const write = (async () => pool.query(groupedInsert(members.length), members.flatMap((member) => member.values)))();
    void write.then(
      () => members.forEach((member) => member.stored()),
      () => members.forEach((member) => member.failed()),
    );
  }

  /** Holds the event for the group that the next flush sends; a full group goes at once. */
  function hold(values: readonly unknown[], signal: AbortSignal | undefined): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      held.push({ values, signal, stored: resolve, failed: () => reject(new StoreSinkError('AUDIT_WRITE_FAILED')) });
      if (held.length >= batchMaxRows) flush();
      else flushTimer ??= setTimeout(flush, batchWaitMs);
    });
  }

  /** Waits for the write, the deadline or the caller's signal, whichever comes first; a write that ends after the caller stopped waiting is counted, never lost. */
  function waitFor(write: Promise<unknown>, signal: AbortSignal | undefined): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      let over = false;
      const end = (error: boolean): void => {
        if (over) return;
        over = true;
        clearTimeout(timer);
        signal?.removeEventListener('abort', onAbort);
        if (error) reject(new StoreSinkError('AUDIT_WRITE_FAILED'));
        else resolve();
      };
      const timer = setTimeout(() => {
        if (over) return;
        counted.timedOut += 1;
        counted.unknownCommit += 1;
        end(true);
      }, deadlineMs);
      const onAbort = (): void => {
        if (over) return;
        counted.unknownCommit += 1;
        end(true);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      write.then(
        () => {
          if (over) {
            counted.lateAcknowledged += 1;
            counted.unknownCommit -= 1;
            return;
          }
          end(false);
        },
        () => {
          if (over) {
            counted.unknownCommit -= 1;
            return;
          }
          end(true);
        },
      );
    });
  }

  return {
    sink: {
      async record(event, options) {
        let detail: string | null = null;
        if (event.detail !== undefined) {
          const parsed = auditDetailSchema.safeParse(event.detail);
          if (!parsed.success) throw new StoreSinkError('AUDIT_DETAIL_REFUSED');
          detail = JSON.stringify(parsed.data);
        }
        if (!admitting || options?.signal?.aborted === true) return refuse();
        const inTransaction = options?.transaction !== undefined;
        // a write in the caller's transaction takes no connection of the pool, so the bound does not count it
        if (!inTransaction && counted.outstanding >= bound) {
          counted.saturated += 1;
          return refuse();
        }
        if (!inTransaction) counted.outstanding += 1;
        // the driver's error can hold the failing row, so only a fixed code leaves the sink
        const values = valuesOf(event, context, detail);
        const transaction = options?.transaction;
        const write = transaction === undefined ? hold(values, options?.signal) : (async () => transaction.query(INSERT, values))();
        void write.then(
          () => {
            if (!inTransaction) counted.outstanding -= 1;
          },
          () => {
            if (!inTransaction) counted.outstanding -= 1;
          },
        );
        try {
          await waitFor(write, options?.signal);
        } catch {
          counted.refused += 1;
          throw new StoreSinkError('AUDIT_WRITE_FAILED');
        }
        counted.written += 1;
      },
    },
    counts: () => ({ written: counted.written, failed: counted.refused, dropped: 0, queued: counted.outstanding }),
    counters: () => ({ ...counted }),
    closeAdmission: () => {
      admitting = false;
    },
    async probe() {
      let client: ProbeClient;
      try {
        client = await pool.connect();
      } catch (error) {
        throw new StoreProbeError(probeFailureOf(error));
      }
      let broken = false;
      try {
        await client.query('BEGIN');
        await client.query(INSERT, valuesOf({ actorId: SYSTEM_ACTOR, actorRole: SYSTEM_ACTOR, action: PROBE_NAME, result: 'success', traceId: PROBE_TRACE }, context, null));
      } catch (error) {
        broken = true;
        throw new StoreProbeError(probeFailureOf(error));
      } finally {
        await client.query('ROLLBACK').catch(() => {
          broken = true;
        });
        client.release(broken);
      }
    },
    close: (limitMs) => {
      admitting = false;
      // events already held are sent now, not after the pool has ended
      while (held.length > 0) flush();
      closing ??= (async () => {
        const ended = pool.end();
        if (limitMs === undefined) return ended;
        let timer: NodeJS.Timeout | undefined;
        await Promise.race([ended, new Promise<void>((resolve) => (timer = setTimeout(resolve, limitMs)))]);
        clearTimeout(timer);
      })();
      return closing;
    },
  };
}
