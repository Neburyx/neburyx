import { SYSTEM_ACTOR_ID, type AuditSink, type ExtensionLogger } from '@neburyx/contracts';
import type pg from 'pg';
import type { SignInThrottle } from '../sign-in-limits/throttle.js';

export interface FailureAlert {
  readonly throttle: Pick<SignInThrottle, 'countBreakGlassFailure'>;
  /** What `breakGlassEpoch` gave as the attempt began. */
  readonly since: number;
  readonly pool: pg.Pool;
  /** The queued handle: the alert holds no answer back. */
  readonly audit: AuditSink;
  readonly logger: ExtensionLogger | undefined;
}

/** Counts one failure and, when there have been too many, says so in the log and the audit log. It never fails: the refusal it follows is given all the same. */
export async function countBreakGlassFailure({ throttle, since, pool, audit, logger }: FailureAlert, traceId: string): Promise<void> {
  const failures = await throttle.countBreakGlassFailure(since).catch(() => {
    logger?.warn({ event: 'identity.break_glass_uncounted' }, 'a failure of the break-glass sign-in could not be counted');
    return undefined;
  });
  if (failures === undefined) return;
  const unrecorded = (): void => logger?.warn({ event: 'identity.audit_failed' }, 'the alert of the break-glass sign-in could not be recorded');
  let accountUnread = false;
  const userId = await pool.query<{ id: string }>('SELECT id FROM users WHERE break_glass').then(
    (found) => found.rows[0]?.id,
    () => void (accountUnread = true),
  );
  // a line with no ID means there is no account, so one that could not be asked says so
  logger?.warn({ event: 'identity.break_glass_alert', failures, ...(userId === undefined ? {} : { userId }), ...(accountUnread ? { accountUnread } : {}) }, 'the break-glass sign-in failed repeatedly');
  await audit
    .record({ actorId: SYSTEM_ACTOR_ID, actorRole: 'system', action: 'auth.break_glass.alert', result: 'success', ...(userId === undefined ? {} : { resourceType: 'user', resourceRef: userId }), traceId })
    .catch(unrecorded);
}
