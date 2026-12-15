import { ExtensionRefusal, type AuditSink, type ChangePasswordRequest, type MeResponse } from '@neburyx/contracts';
import type pg from 'pg';
import { openSecret } from '../authenticator/secret-box.js';
import { matchTotpStep } from '../authenticator/totp.js';
import { acceptTotpStep } from '../authenticator/used-step.js';
import { inTransaction } from '../database.js';
import { accountOfId, type LocalAccount, type LocalAccounts } from '../local-sign-in/accounts.js';
import { clearFailures, countFailure, type LockedAccount, type LockoutSettings } from '../lockout/lockout.js';
import type { HashingQueue } from '../password/hashing-queue.js';
import { hashPassword, verifyPassword } from '../password/password-hash.js';
import { passwordProblem } from '../password/password-rule.js';
import type { SessionStore } from '../sessions/store.js';

const CHANGE_ACTION = 'user.password.change';
const BUSY_RETRY_MS = 1000;

export interface PasswordChange {
  readonly pool: pg.Pool;
  readonly accounts: LocalAccounts;
  /** How long the break-glass account has to wait before its next change; undefined admits this one. */
  readonly paced?: (userId: string) => Promise<number | undefined>;
  /** Asked as an attempt begins where it is on the break-glass account; gives what to tell of its failure. */
  readonly breakGlassAttempt?: () => Promise<(traceId: string) => Promise<void>>;
  readonly totpKey: Buffer;
  readonly common: ReadonlySet<string>;
  readonly hashing: HashingQueue;
  readonly sessions: Pick<SessionStore, 'issue' | 'endBy' | 'revokeAll' | 'expiryOf' | 'standingOf'>;
  readonly writer: AuditSink;
  readonly lockout: LockoutSettings;
  readonly onLocked: (account: LockedAccount, traceId: string) => Promise<void>;
}

export interface ChangeCaller {
  readonly userId: string;
  readonly role: MeResponse['principal']['role'];
  readonly sessionToken: string;
  readonly traceId: string;
  /** Aborted when the caller has gone: a call still waiting is then not hashed. */
  readonly signal?: AbortSignal;
}

type Factor = 'password-not-correct' | 'code-not-correct';

const ended = (): ExtensionRefusal => new ExtensionRefusal({ code: 'UNAUTHENTICATED' });
const locked = (retryAfterMs: number): ExtensionRefusal => new ExtensionRefusal({ code: 'RATE_LIMITED', reason: 'locked', retryAfterMs });

/** Thrown inside the change's transaction, which must end before the failure is counted. */
class CodeUsed extends Error {}

/**
 * Holds the credentials and the session, then looks again at what the factors were judged against, as it is after every
 * wait. The person's row is held by the caller. Gives when the session ends.
 */
async function judgedStill(client: pg.PoolClient, { sessions, accounts }: PasswordChange, account: LocalAccount, caller: ChangeCaller): Promise<Date> {
  await client.query('SELECT 1 FROM local_credentials WHERE user_id = $1 FOR NO KEY UPDATE', [caller.userId]);
  const expiresAt = await sessions.expiryOf(client, caller.sessionToken);
  if (expiresAt === undefined) throw ended();
  const current = await accountOfId(client, caller.userId, accounts);
  if (current === undefined || current.credentialVersion !== account.credentialVersion) throw ended();
  if (current.locked) throw locked(current.lockedForMs);
  return expiresAt;
}

/**
 * Counts a wrong factor and refuses with it. A call that lost its session or account to another counts nothing and is
 * told so, and one whose account was locked meanwhile is told only that.
 */
async function refuseFactor(change: PasswordChange, account: LocalAccount, caller: ChangeCaller, factor: Factor, failed: ((traceId: string) => Promise<void>) | undefined): Promise<never> {
  const { pool, lockout, onLocked } = change;
  const locks = await inTransaction(pool, async (client) => {
    await client.query('SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [caller.userId]);
    await judgedStill(client, change, account, caller);
    return countFailure(client, caller.userId, lockout);
  });
  if (locks) await onLocked({ userId: caller.userId, role: caller.role }, caller.traceId);
  await failed?.(caller.traceId);
  throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: factor });
}

/**
 * What may have changed while a call waited to hash, read in one statement and holding nothing: no factor is checked for
 * a session, account or lock that no longer allows the change. The transaction that follows judges all of it again.
 */
async function stillAllowed({ sessions }: PasswordChange, account: LocalAccount, caller: ChangeCaller): Promise<void> {
  const standing = await sessions.standingOf(caller.sessionToken);
  if (standing === undefined || standing.credentialVersion !== account.credentialVersion) throw ended();
  if (standing.lockedForMs > 0) throw locked(standing.lockedForMs);
}

/** The step the code belongs to, judged as the request arrives so a wait for hashing does not lapse it. */
function stepOf(totpKey: Buffer, account: LocalAccount, code: string, at: Date): number | undefined {
  if (!account.enrolled) return undefined;
  const secret = openSecret(totpKey, account.totpSecret, { use: 'credential', bound: [account.userId] });
  return secret === undefined ? undefined : matchTotpStep(secret, code, at);
}

/**
 * Changes the password of the person asking and gives the token of the new session that replaces every one they had.
 * Checked in order: the new password's rule, the lock, the current password, then the code, which only a change that
 * goes through uses up.
 */
export async function changePassword(change: PasswordChange, account: LocalAccount, request: ChangePasswordRequest, caller: ChangeCaller): Promise<string> {
  const { pool, totpKey, common, hashing, sessions, writer } = change;
  const arrived = new Date();
  // before anything is judged, so that an unlock during the change leaves its failure out of the count
  const failed = change.accounts === 'break-glass' ? await change.breakGlassAttempt?.() : undefined;
  const problem = passwordProblem(request.newPassword, common);
  if (problem !== undefined) throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: problem });
  if (account.locked) throw locked(account.lockedForMs);
  // it is never locked, so the attempts on it are slowed instead
  const retryAfterMs = change.accounts === 'break-glass' ? await change.paced?.(caller.userId) : undefined;
  if (retryAfterMs !== undefined) throw new ExtensionRefusal({ code: 'RATE_LIMITED', reason: 'throttled', retryAfterMs });
  const hashed = await hashing.run(async () => {
    await stillAllowed(change, account, caller);
    // the queue stops listening once it gives a place, and the read above takes a moment
    if (caller.signal?.aborted === true) return 'gone' as const;
    if (!(await verifyPassword(request.currentPassword, account.passwordHash))) return { wrong: 'password-not-correct' } as const;
    const step = stepOf(totpKey, account, request.code, arrived);
    return step === undefined ? ({ wrong: 'code-not-correct' } as const) : ({ step, newHash: await hashPassword(request.newPassword) } as const);
  }, caller.signal);
  if (!hashed.ok || hashed.value === 'gone') {
    // what ended or locked while the call waited is told instead of the wait
    await stillAllowed(change, account, caller);
    throw new ExtensionRefusal({ code: 'RATE_LIMITED', reason: 'busy', retryAfterMs: BUSY_RETRY_MS });
  }
  if (hashed.value.wrong !== undefined) return refuseFactor(change, account, caller, hashed.value.wrong, failed);
  const { step, newHash } = hashed.value;
  let token: string | undefined;
  try {
    token = await sessions.issue(caller.userId, async (client, transaction, issued) => {
      const expiresAt = await judgedStill(client, change, account, caller);
      // the credentials' row is held since it was read unlocked, so no failure can have locked it
      await clearFailures(client, caller.userId);
      if (!(await acceptTotpStep(client, caller.userId, step, account.credentialVersion, account.passwordHash))) throw new CodeUsed();
      await client.query('UPDATE local_credentials SET password_hash = $2, password_changed_at = statement_timestamp(), credential_version = credential_version + 1 WHERE user_id = $1', [caller.userId, newHash]);
      // the session this one replaces reached its end while it was made
      if (!(await sessions.endBy(client, issued, expiresAt))) return false;
      await sessions.revokeAll(client, caller.userId, { keep: issued });
      await client.query('UPDATE user_invites SET revoked_at = clock_timestamp() WHERE user_id = $1 AND used_at IS NULL AND revoked_at IS NULL', [caller.userId]);
      try {
        await writer.record({ actorId: caller.userId, actorRole: caller.role, action: CHANGE_ACTION, result: 'success', resourceType: 'user', resourceRef: caller.userId, traceId: caller.traceId }, { transaction });
      } catch {
        throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
      }
      return true;
    });
  } catch (error) {
    if (error instanceof CodeUsed) return refuseFactor(change, account, caller, 'code-not-correct', failed);
    throw error;
  }
  if (token === undefined) throw ended();
  return token;
}
