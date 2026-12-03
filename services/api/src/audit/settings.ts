export interface AuditSettings {
  readonly queueSize: number;
  readonly retryLimit: number;
  readonly retryWaitMs: number;
  readonly writeTimeoutMs: number;
}

interface Bounds {
  readonly default: number;
  readonly min: number;
  readonly max: number;
}

export const AUDIT_QUEUE_SIZE_BOUNDS: Bounds = { default: 1000, min: 1, max: 100_000 };
export const AUDIT_RETRY_LIMIT_BOUNDS: Bounds = { default: 3, min: 0, max: 10 };
export const AUDIT_RETRY_WAIT_BOUNDS: Bounds = { default: 500, min: 10, max: 60_000 };
export const AUDIT_WRITE_TIMEOUT_BOUNDS: Bounds = { default: 5000, min: 100, max: 60_000 };
/** How long the store holds the events of reads to group them into one write: 0 writes at the next turn of the loop. */
export const AUDIT_BATCH_WAIT_BOUNDS: Bounds = { default: 2, min: 0, max: 100 };
/** The most rows of one grouped write; a full group is written at once. */
export const AUDIT_BATCH_ROWS_BOUNDS: Bounds = { default: 64, min: 1, max: 500 };

/** The default for an absent or empty setting; `undefined` for a value that is not a whole number within the bounds. */
export function parseAuditNumber(value: string | undefined, bounds: Bounds): number | undefined {
  if (value === undefined || value === '') return bounds.default;
  if (!/^\d+$/.test(value)) return undefined;
  const number = Number(value);
  return number >= bounds.min && number <= bounds.max ? number : undefined;
}

/** How long a graceful stop waits for the queues to empty and for the writes in flight to end; what is still queued after it is lost. It starts after the grace period of the stop (2000 ms), inside its deadline (4000 ms): `serve.ts`. */
export const AUDIT_STOP_LIMIT_MS = 1500;

export function auditSettingsOf(config: { readonly auditQueueSize: number; readonly auditRetryLimit: number; readonly auditRetryWaitMs: number; readonly auditWriteTimeoutMs: number }): AuditSettings {
  return { queueSize: config.auditQueueSize, retryLimit: config.auditRetryLimit, retryWaitMs: config.auditRetryWaitMs, writeTimeoutMs: config.auditWriteTimeoutMs };
}

export const AUDIT_SINK_NAMES = ['postgres', 'stdout'] as const;
export type AuditSinkName = (typeof AUDIT_SINK_NAMES)[number];

/** The sinks named by `NEBURYX_AUDIT_SINKS`, a comma separated list; absent or empty is the built-in store. `undefined` for a name that is not a sink, a repeated name, an empty entry or a list without `postgres`: the built-in store takes every event of a read, and `stdout` is only an extra copy of it. */
export function parseAuditSinks(value: string | undefined): readonly AuditSinkName[] | undefined {
  if (value === undefined || value.trim() === '') return ['postgres'];
  const names: AuditSinkName[] = [];
  for (const raw of value.split(',')) {
    const name = AUDIT_SINK_NAMES.find((known) => known === raw.trim());
    if (name === undefined || names.includes(name)) return undefined;
    names.push(name);
  }
  return names.includes('postgres') ? names : undefined;
}
