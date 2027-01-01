import { IDLE_IN_TRANSACTION_TIMEOUT_MS, SYSTEM_ACTOR_ID, auditDetailSchema, isAuditDetailOf, type AuditCounts, type AuditEvent, type AuditSink, type AuditSinkContext, type AuditTransaction, type GroupedAuditSink } from '@neburyx/contracts';
import pg from 'pg';
import { idFieldsOf } from './queue.js';

/** The only way an event is added: the function sets the time from the database clock and refuses a row behind a seal. */
const INSERT = `SELECT public.audit_append($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`;
const SYSTEM_ACTOR = 'system';
const PROBE_TRACE = 'audit-store-probe';
/** The probe's row is rolled back and never stored, so it is not an event of the inventory. */
const PROBE_NAME = 'audit.probe';

export type StoreSinkErrorCode = 'AUDIT_DETAIL_REFUSED' | 'AUDIT_WRITE_FAILED';

/** What a refused or failed write says: a fixed code and message, never the event, the driver's text or a value. */
export class StoreSinkError extends Error {
  readonly code: StoreSinkErrorCode;
  /** Whether the write may have been committed although the writer saw it fail: a connection that dropped, a deadline. A failure the database reported is definite. */
  readonly commitUnknown: boolean;

  constructor(code: StoreSinkErrorCode, commitUnknown = false) {
    super(code === 'AUDIT_DETAIL_REFUSED' ? 'the audit event detail is not one of the known shapes' : 'the audit event could not be written');
    this.code = code;
    this.commitUnknown = commitUnknown;
  }
}

/** A failure the database reported carries a five-character SQLSTATE: the statement did not commit. Any other failure (a dropped connection, a timeout) leaves the outcome unknown. */
function commitUnknownOf(error: unknown): boolean {
  if (error instanceof StoreSinkError) return error.commitUnknown;
  const code: unknown = typeof error === 'object' && error !== null ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  // a system error code such as EPIPE has five characters too, but it is not a report of the database
  return !(typeof code === 'string' && /^(?!E[A-Z]{4}$)[0-9A-Z]{5}$/.test(code));
}

/** Why the start-up probe could not write: a fixed cause, never the driver's text. */
export type StoreProbeFailure = 'missing-table' | 'missing-function' | 'no-execute-right' | 'unreachable' | 'timeout' | 'commit-not-durable';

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
  /** Where the ordinary events go (through their queue): one insert for each event, never in a group with the events of reads, not counted in the figures below, and open until the store closes. */
  readonly ordinary: AuditSink;
  /** The figures `GET /readyz` adds to its audit counts: rows written, writes refused, writes outstanding. */
  counts(): AuditCounts;
  counters(): StoreCounters;
  /** From now on a write is refused at once: nothing new starts while the process stops. Writes already in flight end as they would. */
  closeAdmission(): void;
  /** One transaction on the writer's own pool that inserts a row and rolls it back: proves the table, the function and the application's right to run it and a write within the time limit, and leaves nothing behind. */
  probe(): Promise<void>;
  /** Ends the pool; waits for the writes in flight for at most `limitMs`, then lets go of them. */
  close(limitMs?: number): Promise<void>;
}

function valuesOf(event: AuditEvent, context: AuditSinkContext, detail: string | null): readonly unknown[] {
  return [
    context.newId(),
    event.actorId === SYSTEM_ACTOR ? SYSTEM_ACTOR_ID : event.actorId,
    // the principal of the product's own reads has no role: it is still the system, and only it is
    event.actorRole ?? (event.actorId === SYSTEM_ACTOR || event.actorId === SYSTEM_ACTOR_ID ? SYSTEM_ACTOR : null),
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

/** The rows of `GROUPED_INSERT`: one array for each column. */
function columnsOf(rows: readonly (readonly unknown[])[]): readonly unknown[] {
  return Array.from({ length: 11 }, (_, column) => rows.map((values) => values[column] ?? null));
}

/** What `audit_append` raises for the state of the store: a time not after the last seal, a lock that was not free in time. */
const APPEND_REFUSAL_CODES: readonly string[] = ['AU001', '55P03'];
const CHECK_VIOLATION = '23514';

function propertyOf(error: unknown, name: string): unknown {
  return typeof error === 'object' && error !== null ? Object.getOwnPropertyDescriptor(error, name)?.value : undefined;
}

/** A month with no partition raises a check violation that names no constraint; a violation of a constraint of the table names it, and is a broken store, not a state to report. */
function isAppendRefusal(error: unknown): boolean {
  const code = propertyOf(error, 'code');
  if (code === CHECK_VIOLATION) return propertyOf(error, 'constraint') === undefined;
  return typeof code === 'string' && APPEND_REFUSAL_CODES.includes(code);
}

function probeFailureOf(error: unknown): StoreProbeFailure {
  const code: unknown = typeof error === 'object' && error !== null ? Object.getOwnPropertyDescriptor(error, 'code')?.value : undefined;
  if (code === '42P01') return 'missing-table';
  if (code === '42883') return 'missing-function';
  if (code === '42501') return 'no-execute-right';
  if (code === '57014') return 'timeout';
  const message = error instanceof Error ? error.message : '';
  return /timeout|timed out/i.test(message) ? 'timeout' : 'unreachable';
}

/** The writes in flight and waiting for a connection are bounded at sixteen times the pool (80 on the default pool of 5): a source lets 32 reads run at once and each read awaits its own event, so a lower bound would refuse reads the product admits; the write deadline bounds the wait itself. */
const WAIT_QUEUE_FACTOR = 16;
const DEFAULT_BATCH_WAIT_MS = 2;
const DEFAULT_BATCH_MAX_ROWS = 64;

/** One fixed statement that inserts every row of a group, one array for each column: a statement ends in one commit, so the rows of a group are stored together or not at all. */
const GROUPED_INSERT = `SELECT public.audit_append(id, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail)
  FROM unnest($1::uuid[], $2::uuid[], $3::text[], $4::text[], $5::text[], $6::text[], $7::uuid[], $8::text[], $9::text[], $10::text[], $11::jsonb[])
  WITH ORDINALITY AS events (id, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail, position)
  ORDER BY position`;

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
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
    // every connection of the pool waits for the log before it acknowledges a commit, whatever the login's default says
    options: '-c synchronous_commit=on',
    // the setting is made on the session itself, after any option of the connection string, which would take precedence over the pool's own; the pool waits for it before it hands the session out, and closes a session that cannot be set, so no write is ever sent on one
    onConnect: async (client) => {
      await client.query('SET synchronous_commit = on');
    },
  });
  pool.on('error', context.onConnectionError);
  const deadlineMs = context.queryTimeoutMs;
  const bound = Math.max(1, context.poolSize) * WAIT_QUEUE_FACTOR;
  const counted = { written: 0, refused: 0, saturated: 0, timedOut: 0, lateAcknowledged: 0, unknownCommit: 0, outstanding: 0, batches: 0 };
  // a wait of a quarter of the deadline at most, so a read always has time left for the statement
  const batchWaitMs = Math.min(Math.max(0, context.batchWaitMs ?? DEFAULT_BATCH_WAIT_MS), Math.floor(deadlineMs / 4));
  const batchMaxRows = Math.max(1, context.batchMaxRows ?? DEFAULT_BATCH_MAX_ROWS);
  interface Member {
    readonly values: readonly unknown[];
    readonly signal: AbortSignal | undefined;
    /** When the read's own deadline ends: a member that is still held then is not written. */
    readonly expiresAt: number;
    readonly stored: () => void;
    readonly failed: (commitUnknown: boolean) => void;
    /** The reader stops waiting for the outcome of a statement already sent; the outcome is still counted when it comes. */
    readonly fence: () => void;
  }
  const held: Member[] = [];
  /** The members of the statements sent and not yet answered. */
  const submitted = new Set<Member>();
  let flushTimer: NodeJS.Timeout | undefined;
  let admitting = true;
  let ordinaryAdmitting = true;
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
    const now = Date.now();
    const members = group.filter((member) => {
      if (member.signal?.aborted !== true && member.expiresAt > now) return true;
      // nothing of it was sent
      member.failed(false);
      return false;
    });
    if (members.length === 0) return;
    counted.batches += 1;
    // the driver's error can hold the failing rows, so no member sees it
    const columns = columnsOf(members.map((member) => member.values));
    for (const member of members) submitted.add(member);
    const write = (async () => pool.query(GROUPED_INSERT, columns))();
    void write.then(
      () => members.forEach((member) => (submitted.delete(member), member.stored())),
      (error: unknown) => {
        const unknown = commitUnknownOf(error);
        members.forEach((member) => (submitted.delete(member), member.failed(unknown)));
      },
    );
  }

  /** Holds the event for the group that the next flush sends; a full group goes at once. */
  function hold(values: readonly unknown[], signal: AbortSignal | undefined): { readonly write: Promise<void>; readonly fenced: Promise<void> } {
    let fence: () => void = () => undefined;
    const fenced = new Promise<void>((resolve) => (fence = resolve));
    const write = new Promise<void>((resolve, reject) => {
      held.push({ values, signal, expiresAt: Date.now() + deadlineMs, stored: resolve, failed: (commitUnknown) => reject(new StoreSinkError('AUDIT_WRITE_FAILED', commitUnknown)), fence });
      if (held.length >= batchMaxRows) flush();
      else flushTimer ??= setTimeout(flush, batchWaitMs);
    });
    return { write, fenced };
  }

  /** Waits for the write, the deadline or the caller's signal, whichever comes first; a write that ends after the caller stopped waiting is counted, never lost. */
  function waitFor(write: Promise<unknown>, signal: AbortSignal | undefined, counting = true, fenced?: Promise<void>): Promise<void> {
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
        if (counting) {
          counted.timedOut += 1;
          counted.unknownCommit += 1;
        }
        end(true);
      }, deadlineMs);
      const onAbort = (): void => {
        if (over) return;
        if (counting) counted.unknownCommit += 1;
        end(true);
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      void fenced?.then(onAbort);
      write.then(
        () => {
          if (over) {
            if (counting) {
              counted.lateAcknowledged += 1;
              counted.unknownCommit -= 1;
            }
            return;
          }
          end(false);
        },
        (error: unknown) => {
          if (over) {
            // a failure the database reported settles the question; a dropped connection does not
            if (counting && !commitUnknownOf(error)) counted.unknownCommit -= 1;
            return;
          }
          end(true);
        },
      );
    });
  }

  /** The detail of an event as the text the database takes, refused when it is not one of the known shapes. */
  function detailOf(event: AuditEvent): string | null {
    if (event.detail === undefined) return null;
    const parsed = auditDetailSchema.safeParse(event.detail);
    if (!parsed.success || !isAuditDetailOf(event.action, event.detail)) throw new StoreSinkError('AUDIT_DETAIL_REFUSED');
    return JSON.stringify(parsed.data);
  }

  interface Sent {
    readonly write: Promise<unknown>;
    /** Resolves when the reader must stop waiting for a statement already sent. */
    readonly fenced?: Promise<void>;
    /** Stops a statement not yet sent from being sent. */
    readonly giveUp?: () => void;
  }

  /**
   * Writes the event through the caller's transaction, which commits with the setting the event needs, whatever the login's default says. Once the writer gives up, its caller queues a rollback on the same
   * connection, so an INSERT not yet sent must never be: it would run after the rollback, on its own, and commit an event of a change that was not made.
   */
  function insertInside(transaction: AuditTransaction, statement: string, values: readonly unknown[]): Sent {
    let givenUp = false;
    const write = (async () => {
      // until the INSERT is sent nothing is stored, so a failure here is definite and settles a commit counted as unknown
      try {
        await transaction.query('SET LOCAL synchronous_commit = on');
      } catch {
        throw new StoreSinkError('AUDIT_WRITE_FAILED');
      }
      if (givenUp) throw new StoreSinkError('AUDIT_WRITE_FAILED');
      return transaction.query(statement, values);
    })();
    return { write, giveUp: () => (givenUp = true) };
  }

  const store: AuditStore & { readonly sink: GroupedAuditSink } = {
    sink: {
      async record(event, options) {
        const detail = detailOf(event);
        if (!admitting || options?.signal?.aborted === true) return refuse();
        const inTransaction = options?.transaction !== undefined;
        // a write in the caller's transaction takes no connection of the pool, so the bound does not count it
        if (!inTransaction && counted.outstanding >= bound) {
          counted.saturated += 1;
          return refuse();
        }
        if (!inTransaction) counted.outstanding += 1;
        const values = valuesOf(event, context, detail);
        const transaction = options?.transaction;
        // the driver's error can hold the failing row, so only a fixed code leaves the sink
        const sent: Sent = transaction === undefined ? hold(values, options?.signal) : insertInside(transaction, INSERT, values);
        const { write } = sent;
        void write.then(
          () => {
            if (!inTransaction) counted.outstanding -= 1;
          },
          () => {
            if (!inTransaction) counted.outstanding -= 1;
          },
        );
        try {
          await waitFor(write, options?.signal, true, sent.fenced);
        } catch {
          sent.giveUp?.();
          counted.refused += 1;
          throw new StoreSinkError('AUDIT_WRITE_FAILED');
        }
        counted.written += 1;
      },
      async recordAll(events, options) {
        const rows = events.map((event) => valuesOf(event, context, detailOf(event)));
        if (!admitting || options.signal?.aborted === true) return refuse();
        if (rows.length === 0) return;
        const sent = insertInside(options.transaction, GROUPED_INSERT, columnsOf(rows));
        try {
          await waitFor(sent.write, options.signal);
        } catch {
          sent.giveUp?.();
          counted.refused += rows.length;
          throw new StoreSinkError('AUDIT_WRITE_FAILED');
        }
        counted.written += rows.length;
      },
    },
    ordinary: {
      async record(event, options) {
        const detail = detailOf(event);
        if (!ordinaryAdmitting || options?.signal?.aborted === true) throw new StoreSinkError('AUDIT_WRITE_FAILED');
        const values = valuesOf(event, context, detail);
        const inside = options?.transaction === undefined ? undefined : insertInside(options.transaction, INSERT, values);
        const write = inside?.write ?? (async () => pool.query(INSERT, values))();
        try {
          await waitFor(write, options?.signal, false);
        } catch {
          inside?.giveUp?.();
          throw new StoreSinkError('AUDIT_WRITE_FAILED');
        }
      },
    },
    counts: () => ({ written: counted.written, failed: counted.refused, dropped: 0, queued: counted.outstanding }),
    counters: () => ({ ...counted }),
    closeAdmission: () => {
      admitting = false;
      // the reads that wait for their group are refused now: nothing is sent after the cut-off
      for (const member of held.splice(0)) member.failed(false);
      // a statement already sent may commit, but its readers are not answered after the cut-off
      for (const member of [...submitted]) {
        submitted.delete(member);
        member.fence();
      }
      if (flushTimer !== undefined) clearTimeout(flushTimer);
      flushTimer = undefined;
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
        // a database that acknowledges a commit before its log is on disk could lose an event after the read was answered
        const setting = (await client.query('SHOW synchronous_commit')) as { readonly rows?: readonly Record<string, unknown>[] } | undefined;
        if (setting?.rows?.[0]?.['synchronous_commit'] === 'off') throw new StoreProbeError('commit-not-durable');
        await client.query(INSERT, valuesOf({ actorId: SYSTEM_ACTOR, actorRole: SYSTEM_ACTOR, action: PROBE_NAME, result: 'success', traceId: PROBE_TRACE }, context, null));
      } catch (error) {
        // a store that refuses an append for its own state (the clock behind a seal, the lock, no partition) is reachable: `GET /readyz` reports that state, and a start that refused it could not
        if (!(error instanceof StoreProbeError) && isAppendRefusal(error)) return;
        broken = true;
        throw error instanceof StoreProbeError ? error : new StoreProbeError(probeFailureOf(error));
      } finally {
        await client.query('ROLLBACK').catch(() => {
          broken = true;
        });
        client.release(broken);
      }
    },
    close: (limitMs) => {
      admitting = false;
      ordinaryAdmitting = false;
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
  // ids and the fixed code only: never the detail, the row or the driver's text
  const told = async (event: AuditEvent | undefined, write: Promise<void>): Promise<void> => {
    try {
      await write;
    } catch (error) {
      if (event !== undefined) context.onWriteRefused?.({ ...idFieldsOf(event), code: error instanceof StoreSinkError ? error.code : 'AUDIT_WRITE_FAILED' });
      throw error;
    }
  };
  const sink: GroupedAuditSink = {
    record: (event, options) => told(event, store.sink.record(event, options)),
    recordAll: (events, options) => told(events[0], store.sink.recordAll(events, options)),
  };
  return { ...store, sink };
}
