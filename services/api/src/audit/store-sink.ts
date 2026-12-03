import { SYSTEM_ACTOR_ID, auditDetailSchema, type AuditEvent, type AuditSink, type AuditSinkContext } from '@neburyx/contracts';
import pg from 'pg';

const INSERT = `INSERT INTO audit_events (id, actor_id, actor_role, action, result, source_id, investigation_id, resource_type, resource_ref, trace_id, detail)
  VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb)`;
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

/** The built-in audit store: the writer of every event that must be stored before a read is answered, and of the privileged actions. */
export interface AuditStore {
  readonly sink: AuditSink;
  /** One transaction on the writer's own pool that inserts a row and rolls it back: proves the table, the application's right to insert and a write within the time limit, and leaves nothing behind. */
  probe(): Promise<void>;
  close(): Promise<void>;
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

/** Records audit events in `audit_events` through the application's own database login, or through the transaction a caller hands it so the event commits with the caller's change; it reads no source and logs nothing. */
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
  let closing: Promise<void> | undefined;

  return {
    sink: {
      async record(event, options) {
        let detail: string | null = null;
        if (event.detail !== undefined) {
          const parsed = auditDetailSchema.safeParse(event.detail);
          if (!parsed.success) throw new StoreSinkError('AUDIT_DETAIL_REFUSED');
          detail = JSON.stringify(parsed.data);
        }
        try {
          await (options?.transaction ?? pool).query(INSERT, valuesOf(event, context, detail));
        } catch {
          // the driver's error can hold the failing row, so only a fixed code leaves the sink
          throw new StoreSinkError('AUDIT_WRITE_FAILED');
        }
      },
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
    close: () => (closing ??= pool.end()),
  };
}
