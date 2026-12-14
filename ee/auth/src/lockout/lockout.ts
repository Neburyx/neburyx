import type { AuditSink, ExtensionLogger, MeResponse } from '@neburyx/contracts';
import type pg from 'pg';

export interface LockoutSettings {
  /** The failures that lock an account. */
  readonly attempts: number;
  readonly minutes: number;
}

export interface LockedAccount {
  readonly userId: string;
  readonly role: MeResponse['principal']['role'];
}

// the break-glass account is throttled and never locked: its failures are only counted
const COUNT = `UPDATE local_credentials c SET
  failed_attempts = CASE WHEN c.failed_attempts + 1 >= $2 AND NOT u.break_glass THEN 0 ELSE c.failed_attempts + 1 END,
  locked_until = CASE WHEN c.failed_attempts + 1 >= $2 AND NOT u.break_glass THEN clock_timestamp() + make_interval(mins => $3) ELSE c.locked_until END
  FROM users u
  WHERE u.id = c.user_id AND c.user_id = $1 AND (c.locked_until IS NULL OR c.locked_until <= clock_timestamp())
  RETURNING c.failed_attempts = 0 AS locked`;
// a write that happens whether or not an account was counted, so the time of an answer does not say which
const WRITE_ALWAYS = `INSERT INTO sign_in_commits AS held (only_row) VALUES (true)
  ON CONFLICT (only_row) DO UPDATE SET written = held.written + 1`;

/**
 * Counts one failed factor of an account, and locks the account when it is the one too many: true then, and only then.
 * A locked account is not counted. An ID nobody has costs the same and counts nothing. Call it in a READ COMMITTED
 * transaction: failures that arrive together then wait for one another instead of failing.
 */
export async function countFailure(client: pg.PoolClient, userId: string, { attempts, minutes }: LockoutSettings): Promise<boolean> {
  const counted = await client.query<{ locked: boolean }>(COUNT, [userId, attempts, minutes]);
  // after the account's row: every transaction takes this one row last, so none waits for another in a circle
  await client.query(WRITE_ALWAYS);
  return counted.rows[0]?.locked === true;
}

/** Starts the count again after a success; false, and nothing changes, when the account is locked. */
export async function clearFailures(client: pg.PoolClient, userId: string): Promise<boolean> {
  const cleared = await client.query('UPDATE local_credentials SET failed_attempts = 0 WHERE user_id = $1 AND (locked_until IS NULL OR locked_until <= clock_timestamp())', [userId]);
  return cleared.rowCount === 1;
}

/** Says that an account was locked, once its lock is committed; a record that cannot be written leaves the lock. */
export async function announceLockout(audit: AuditSink, logger: ExtensionLogger | undefined, { userId, role }: LockedAccount, traceId: string): Promise<void> {
  logger?.warn({ event: 'identity.account_locked', userId }, 'an account was locked after repeated failures');
  await audit
    .record({ actorId: userId, actorRole: role, action: 'auth.lockout', result: 'success', traceId })
    .catch(() => logger?.warn({ event: 'identity.audit_failed' }, 'a lockout could not be recorded'));
}
