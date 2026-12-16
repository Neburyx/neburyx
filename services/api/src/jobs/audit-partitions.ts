import type { FastifyBaseLogger } from 'fastify';
import type { Task } from './tasks.js';

/** How many months after the current one have a partition once the task has run (a working figure: the task runs every day, so it is a margin of weeks, not a promise). */
const MONTHS_AHEAD = 2;
const TASK = 'audit-partitions';
/** Every day at 02:23, away from the purges that start at 03:17 and after. */
const SCHEDULE = '23 2 * * *';
/** The code the log line carries for a month that could not be made: the driver's own text is never logged. */
const FAILURE_CODE = 'AUDIT_PARTITION_CREATE_FAILED';

export class AuditPartitionsError extends Error {
  constructor(readonly months: readonly string[]) {
    super(`${FAILURE_CODE}: ${months.length} month(s)`);
  }
}

/** What the task needs of the store. */
export interface AuditPartitionStore {
  ensureAuditPartition(month: string): Promise<void>;
}

export interface AuditPartitionDeps {
  readonly store: AuditPartitionStore;
  readonly logger: FastifyBaseLogger;
  readonly clock?: () => Date;
}

/** The first day of the current UTC month and of the months after it, as `2026-12-01`: the month is the UTC one whatever the zone of the process. */
export function monthsToKeep(now: Date, ahead: number = MONTHS_AHEAD): readonly string[] {
  return Array.from({ length: ahead + 1 }, (_unused, offset) => {
    const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
    return `${month.getUTCFullYear()}-${String(month.getUTCMonth() + 1).padStart(2, '0')}-01`;
  });
}

/** Makes the partitions of the current month and the next two. A month that fails does not stop the others, and the task then fails so the queue tries again; running it twice changes nothing. */
export async function ensureAuditPartitions(deps: AuditPartitionDeps): Promise<void> {
  const failed: string[] = [];
  for (const month of monthsToKeep((deps.clock ?? (() => new Date()))())) {
    try {
      await deps.store.ensureAuditPartition(month);
    } catch {
      failed.push(month);
      deps.logger.error({ event: 'audit.partition_failed', month, code: FAILURE_CODE }, 'an audit partition could not be made');
    }
  }
  if (failed.length > 0) throw new AuditPartitionsError(failed);
}

export function auditPartitionsTask(deps: AuditPartitionDeps): Task {
  return { name: TASK, schedule: SCHEDULE, runAtStart: true, run: async () => ensureAuditPartitions(deps) };
}
