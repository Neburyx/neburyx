import type { AuditCounts, AuditPartitions, AuditRetention, ReadyChecks, ReadyResponse, SourceReachability } from '@neburyx/contracts';
import type { AuditStoreState } from '../db/readiness-repository.js';

export const READINESS_LIMIT_KEY = 'NEBURYX_READINESS_LIMIT_MS';
/** A load balancer needs a dead database reported in seconds, so the default stays short; a database name that takes longer to resolve than this is looked up once at start and not per probe. */
export const READINESS_LIMIT_MS = 2000;
export const MIN_READINESS_LIMIT_MS = 500;
export const MAX_READINESS_LIMIT_MS = 60_000;
/** The part of the limit kept for the query after the connection is open. A hypothesis: 500 ms makes the connection step 1 500 ms at the 2 000 ms default, as it was. */
const PROBE_QUERY_RESERVE_MS = 500;
const MIN_PROBE_STEP_MS = 250;

/** The readiness limit from the setting: absent or empty is the default; `undefined` is a value that is not a whole number of milliseconds in range. */
export function parseReadinessLimit(value: string | undefined): number | undefined {
  if (value === undefined || value === '') return READINESS_LIMIT_MS;
  if (!/^\d+$/.test(value)) return undefined;
  const milliseconds = Number(value);
  return milliseconds >= MIN_READINESS_LIMIT_MS && milliseconds <= MAX_READINESS_LIMIT_MS ? milliseconds : undefined;
}

/** How long the probe pool waits for a connection, and for a statement, within a readiness limit. */
export function probeStepMs(limitMs: number): number {
  return Math.max(MIN_PROBE_STEP_MS, limitMs - PROBE_QUERY_RESERVE_MS);
}

/** What a probe finds: the checks, which decide the status, and the audit partitions and retention, which are information beside them. */
export interface ReadinessReport {
  readonly checks: ReadyChecks;
  readonly auditPartitions: AuditPartitions;
  readonly auditRetention: AuditRetention;
}

/** The status depends on the checks only; the source counts, the audit counts, the partitions and the retention are information beside them. No month is removed without a sign-in mode, so there the retention is `off`. */
export function readinessResponse(report: ReadinessReport, sources: SourceReachability, audit: AuditCounts, signIn: boolean): { readonly statusCode: 200 | 503; readonly body: ReadyResponse } {
  const ready = Object.values(report.checks).every((state) => state === 'ok');
  const auditRetention: AuditRetention = signIn ? report.auditRetention : { status: 'off', blockedMonths: null };
  return { statusCode: ready ? 200 : 503, body: { status: ready ? 'ready' : 'not_ready', checks: report.checks, sources, audit, auditPartitions: report.auditPartitions, auditRetention } };
}

export interface ReadinessSteps {
  ping(): Promise<void>;
  migrations(): Promise<ReadyChecks['migrations']>;
  auditStore(): Promise<AuditStoreState>;
  /** What the last removal of old months left; asked for after the checks, so a slow answer changes no status. */
  auditRetention(): Promise<AuditRetention>;
}

export async function runReadiness(steps: ReadinessSteps, limitMs: number): Promise<ReadinessReport> {
  const progress: { database: ReadyChecks['database']; migrations: ReadyChecks['migrations']; audit: AuditStoreState; retention: AuditRetention } = {
    database: 'unreachable',
    migrations: 'unknown',
    audit: { append: 'unknown', partitions: { usable: null, status: 'unknown' } },
    retention: { status: 'unknown', blockedMonths: null },
  };
  const reported = (): ReadinessReport => ({
    checks: { database: progress.database, migrations: progress.migrations, auditAppend: progress.audit.append },
    auditPartitions: progress.audit.partitions,
    auditRetention: progress.retention,
  });
  const work = (async (): Promise<ReadinessReport> => {
    try {
      await steps.ping();
    } catch {
      return reported();
    }
    progress.database = 'ok';
    try {
      progress.migrations = await steps.migrations();
      progress.audit = await steps.auditStore();
      progress.retention = await steps.auditRetention();
    } catch {
      return reported();
    }
    return reported();
  })();
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<ReadinessReport>((resolve) => {
    timer = setTimeout(() => resolve(reported()), limitMs);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}
