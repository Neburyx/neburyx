import type { ExtensionLogger, ExtensionTask, ReadRetention } from '@neburyx/contracts';
import { isoOfMicros } from './event-lines.js';
import type { RetentionPool, RetentionStore } from './retention-store.js';
import { removeExpiredMonths } from './retention.js';
import { verifyAuditRange } from './verify-audit.js';

export const RETENTION_TASK_NAME = 'audit-retention';
/** Every day at 02:47, apart from the purges that start at 03:17 and after. */
const RETENTION_SCHEDULE = '47 2 * * *';

export interface RetentionTaskDeps {
  readonly logger: ExtensionLogger;
  /** The retention in force, read through the run. */
  readonly retention: ReadRetention;
  /** The keys a seal's signature is checked against, none where no signing key is configured, and the signing date. */
  readonly signatures: () => { readonly publicKeys: readonly string[]; readonly signedFromMicros?: bigint };
  /** What a run works with; `undefined` while the store is not open. */
  readonly run: () => { readonly pool: RetentionPool; readonly store: RetentionStore; readonly newId: () => string } | undefined;
}

/** The daily removal of the audit months past the retention. Not run at start, so a changed retention can be taken back before anything is removed. */
export function createRetentionTask({ logger, retention, signatures: signatureSettings, run }: RetentionTaskDeps): ExtensionTask {
  return {
    name: RETENTION_TASK_NAME,
    schedule: RETENTION_SCHEDULE,
    queue: RETENTION_TASK_NAME,
    jobKey: RETENTION_TASK_NAME,
    maxAttempts: 1,
    run: async () => {
      const held = run();
      if (held === undefined) return;
      try {
        const runId = held.newId();
        // a run that cannot say it has started removes nothing
        await held.store.recordStart(runId);
        const { dropped, kept, stopped } = await removeExpiredMonths(held.store, {
          retention,
          ...signatureSettings(),
          verify: (range) => verifyAuditRange(held.pool, range),
          newId: held.newId,
          onLeft: (month, now) => logger.info?.({ event: 'audit.partition_left', month, retentionDays: now.days, retentionOrigin: now.origin }, 'the audit month announced for removal is within the retention now and is left'),
          onRemoving: ({ month, reference, signatures, retention: by }) =>
            logger.info?.(
              { event: 'audit.partition_removing', month, seq: Number(reference.seq), sealHash: reference.sealHash.toString('hex'), windowEnd: reference.endMicros === null ? null : isoOfMicros(reference.endMicros), signatures, retentionDays: by.days, retentionOrigin: by.origin },
              'an audit month past the retention is about to be removed',
            ),
        });
        for (const { month, events } of dropped) logger.info?.({ event: 'audit.partition_removed', month, events }, 'an audit month past the retention was removed');
        for (const { month, reason } of kept) logger.error?.({ event: 'audit.partition_kept', month, reason }, 'an audit month past the retention was kept');
        // a run that ended early records no end, so readiness says the state is unknown
        if (stopped) throw new RetentionError();
        await held.store.recordEnd(runId, kept.length);
      } catch {
        logger.error?.({ event: 'audit.retention_failed', code: 'RETENTION_FAILED' }, 'the audit retention could not be run');
        throw new RetentionError();
      }
    },
  };
}

/** What a failed run says: a fixed message, never the driver's text. */
class RetentionError extends Error {
  constructor() {
    super('the audit retention could not be run');
  }
}
