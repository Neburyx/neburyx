import type { AuditTransaction } from '@neburyx/contracts';
import type { FastifyBaseLogger } from 'fastify';
import type { ExportStore } from '../db/exports-repository.js';
import type { PurgedInvestigation } from '../db/investigations-repository.js';
import type { PurgedPattern } from '../db/patterns-repository.js';
import { ORPHAN_FILE_AGE_MS, STALE_EXPORT_MS } from '../exports/limits.js';
import { removeReleasedFile } from '../exports/released-file.js';
import type { ExportFileStore } from '../exports/store.js';
import type { AuditSink } from '../seams/seams.js';
import { auditPartitionsTask, type AuditPartitionStore } from './audit-partitions.js';
import { patternHistoryTask, type PatternHistoryDeps, type PatternHistoryStore } from './pattern-history.js';
import type { Task } from './tasks.js';
import { threadRemovalTask, type ThreadRemovalDeps } from './thread-removal.js';

/** What the purge needs of the store: the deletion of what has passed its purge date. */
interface PurgeStore {
  purgeExpiredInvestigations(beforeDelete: (purged: PurgedInvestigation, transaction: AuditTransaction) => Promise<void>): Promise<number>;
  purgeExpiredPatterns(beforeDelete: (purged: PurgedPattern, transaction: AuditTransaction) => Promise<void>): Promise<number>;
}

export interface MaintenanceDeps {
  readonly store: PurgeStore & AuditPartitionStore;
  readonly exports: Pick<ExportStore, 'recordFileCleanup' | 'fileCleanupKeys' | 'fileCleanupAmong' | 'queueFileCleanup' | 'forgetFileCleanup' | 'listExpiredExports' | 'deleteOldAuditExports' | 'listStalePendingExports' | 'exportFilesKept' | 'expireExport' | 'failExport' | 'deleteStaleIdempotent'>;
  readonly files: ExportFileStore;
  readonly audit: AuditSink;
  readonly logger: FastifyBaseLogger;
}

/** What the whole list of tasks needs besides what the purges of the deleted need. */
export interface MaintenanceTaskDeps extends MaintenanceDeps, Omit<PatternHistoryDeps, 'store' | 'logger'>, Pick<ThreadRemovalDeps, 'pinned' | 'startedAt' | 'now'> {
  readonly store: MaintenanceDeps['store'] & PatternHistoryStore & ThreadRemovalDeps['store'];
}

const PURGE_TASK = 'purge-deleted-investigations';
/** Every day at 03:17; the minute is off the hour so copies of other products do not all start together. */
const PURGE_SCHEDULE = '17 3 * * *';
/** How many cleanup records one read takes; the backlog is worked through in batches of this size. */
const CLEANUP_BATCH = 100;
const CLEANUP_TASK = 'remove-purged-files';
/** Every ten minutes, so files left behind after the commit that dropped them (a crash, a failed removal) go soon. */
const CLEANUP_SCHEDULE = '*/10 * * * *';
const PATTERN_PURGE_TASK = 'purge-deleted-patterns';
/** Every day at 03:29, between the other two so that no two of them compete. */
const PATTERN_PURGE_SCHEDULE = '29 3 * * *';
const EXPIRE_TASK = 'expire-exports';
/** Every day at 03:41, apart from the purge so the two do not compete for the same rows. */
const EXPIRE_SCHEDULE = '41 3 * * *';

/** Removes the investigations whose purge date has passed, and what hangs off them. It is safe to run twice and at the same moment: each investigation is taken under a lock and deleted once. The event and the keys of the export files are written in the transaction that deletes the investigation, so nothing is removed for a purge that does not happen; the files go afterwards (`removePurgedFiles`). */
export async function purgeDeletedInvestigations(deps: MaintenanceDeps): Promise<number> {
  const purged = await deps.store.purgeExpiredInvestigations(async ({ id, sourceId }, transaction) => {
    await deps.audit.record({ actorId: 'system', actorRole: 'system', action: 'investigation.purge', traceId: 'purge', result: 'success', sourceId }, { transaction });
    await deps.exports.recordFileCleanup(id, transaction);
  });
  deps.logger.info({ event: 'investigation.purged', count: purged }, 'deleted investigations purged');
  return purged;
}

/** Removes the saved patterns whose purge date has passed. One system event for each, with the source and nothing of the pattern; the count goes only in the log. The pattern's own event history stays. Safe to run twice and at the same moment. */
export async function purgeDeletedPatterns(deps: MaintenanceDeps): Promise<number> {
  const purged = await deps.store.purgeExpiredPatterns(async ({ sourceId }, transaction) => {
    await deps.audit.record({ actorId: 'system', actorRole: 'system', action: 'pattern.purge', traceId: 'purge', result: 'success', sourceId }, { transaction });
  });
  deps.logger.info({ event: 'pattern.purged', count: purged }, 'deleted patterns purged');
  return purged;
}

/** Removes the files left to remove (of purged investigations and of expired or failed exports), each key only when its file is gone: a file already missing counts as gone, a second run changes nothing, and a file that cannot be removed keeps its key and fails the run so the runner tries again after the others are done. */
export async function removePurgedFiles(deps: MaintenanceDeps): Promise<number> {
  let removed = 0;
  let failure: unknown;
  let after: string | undefined;
  for (;;) {
    const keys = await deps.exports.fileCleanupKeys(after, CLEANUP_BATCH);
    for (const key of keys) {
      try {
        await removeReleasedFile(deps.files, deps.exports, key);
        removed += 1;
      } catch (error) {
        failure ??= error;
      }
    }
    // the next batch starts after this one's last key, so a key that cannot be removed does not hold the others back
    after = keys.at(-1);
    if (keys.length < CLEANUP_BATCH) break;
  }
  deps.logger.info({ event: 'export.purged_files_removed', count: removed }, 'files waiting for cleanup removed');
  if (failure !== undefined) throw failure;
  return removed;
}

export interface ExpiredExports {
  readonly expired: number;
  readonly failed: number;
  readonly temporaryFiles: number;
  readonly orphanedFiles: number;
  readonly idempotencyKeys: number;
}

/** Marks the exports past their expiry expired and fails the rows of calls that never finished, removing each one's file after that commits; removes leftover temporary files, old idempotency keys and the old files no export keeps. A file that cannot be removed fails the run, and the cleanup task or the next run tries it again. Safe to run twice. */
export async function expireExports(deps: MaintenanceDeps): Promise<ExpiredExports> {
  let failure: unknown;
  const remove = async (key: string): Promise<void> => {
    try {
      await removeReleasedFile(deps.files, deps.exports, key);
    } catch (error) {
      failure ??= error;
    }
  };
  let expired = 0;
  for (const { id } of await deps.exports.listExpiredExports()) {
    // a row a purge already took, or deleted since the list was read, is left to the purge's cleanup
    if (!(await deps.exports.expireExport(id))) continue;
    expired += 1;
    await remove(id);
  }
  const stale = await deps.exports.listStalePendingExports(STALE_EXPORT_MS);
  let failed = 0;
  for (const id of stale) {
    // a call killed after its file was written leaves the file under the export's ID with the row still pending
    if (!(await deps.exports.failExport(id, 'EXPORT_FAILED', 'pending'))) continue;
    failed += 1;
    await remove(id);
  }
  // the rows of audit exports are kept a while past their expiry and then removed: no investigation's purge ever takes them
  await deps.exports.deleteOldAuditExports();
  const temporaryFiles = await deps.files.sweepTemporary(STALE_EXPORT_MS);
  // the files are listed before the database is asked, and a row is written before its file, so the row of every listed file is there to be seen
  const old = await deps.files.listOlderThan(ORPHAN_FILE_AGE_MS);
  const kept = new Set([...(await deps.exports.exportFilesKept(old)), ...(await deps.exports.fileCleanupAmong(old))]);
  let orphanedFiles = 0;
  for (const name of old.filter((candidate) => !kept.has(candidate))) {
    try {
      await deps.files.remove(name);
      orphanedFiles += 1;
    } catch (error) {
      failure ??= error;
    }
  }
  const idempotencyKeys = await deps.exports.deleteStaleIdempotent();
  const result = { expired, failed, temporaryFiles, orphanedFiles, idempotencyKeys };
  deps.logger.info({ event: 'export.expired', ...result }, 'expired exports removed');
  if (failure !== undefined) throw failure;
  return result;
}

export function maintenanceTasks(deps: MaintenanceTaskDeps): readonly Task[] {
  return [
    {
      name: PURGE_TASK,
      schedule: PURGE_SCHEDULE,
      run: async () => {
        await purgeDeletedInvestigations(deps);
        await removePurgedFiles(deps);
      },
    },
    { name: CLEANUP_TASK, schedule: CLEANUP_SCHEDULE, run: async () => void (await removePurgedFiles(deps)) },
    { name: PATTERN_PURGE_TASK, schedule: PATTERN_PURGE_SCHEDULE, run: async () => void (await purgeDeletedPatterns(deps)) },
    { name: EXPIRE_TASK, schedule: EXPIRE_SCHEDULE, run: async () => void (await expireExports(deps)) },
    auditPartitionsTask({ store: deps.store, logger: deps.logger }),
    patternHistoryTask({ store: deps.store, logger: deps.logger, retention: deps.retention, newId: deps.newId }),
    threadRemovalTask({ store: deps.store, pinned: deps.pinned, audit: deps.audit, logger: deps.logger, startedAt: deps.startedAt, now: deps.now }),
  ];
}
