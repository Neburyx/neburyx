import { createHash } from 'node:crypto';
import { ExtensionRefusal, type AuditSink, type OpenedLink, type RedeemLinkRequest } from '@neburyx/contracts';
import type pg from 'pg';
import { lockPerson, type LockedPerson } from '../accounts/person-lock.js';
import { base32, keyUri } from '../authenticator/key-uri.js';
import { openSecret, sealSecret, type SecretContext } from '../authenticator/secret-box.js';
import { matchTotpStep, newTotpSecret } from '../authenticator/totp.js';
import { acceptTotpStep } from '../authenticator/used-step.js';
import { inTransaction } from '../database.js';
import type { Caller, Redemption } from '../invites/redeem.js';
import { countFailure, type LockedAccount, type LockoutSettings } from '../lockout/lockout.js';
import { hashPassword, verifyPassword } from '../password/password-hash.js';
import { passwordProblem } from '../password/password-rule.js';
import { revokeSessions } from '../sessions/store.js';
import type { RecoveryPurpose } from './issue.js';

const BUSY_RETRY_MS = 1000;

export interface Recovery extends Redemption {
  readonly lockout: LockoutSettings;
  readonly onLocked: (account: LockedAccount, traceId: string) => Promise<void>;
}

interface LiveLink {
  readonly id: string;
  readonly user_id: string;
  readonly expires_at: Date;
  readonly login_name: string;
  readonly role: LockedAccount['role'];
  readonly password_hash: string;
  readonly totp_secret: Buffer;
  readonly totp_last_step: string | null;
  readonly credential_version: number;
  readonly locked: boolean;
}

const deadLink = (): ExtensionRefusal => new ExtensionRefusal({ code: 'NOT_FOUND' });
const invalid = (reason: string): ExtensionRefusal => new ExtensionRefusal({ code: 'INVALID_REQUEST', reason });

/** What a wrong factor of each purpose is answered with, and what a locked account is answered with in its place. */
const WRONG_FACTOR = { password_reset: 'code-not-correct', mfa_reset: 'password-not-correct' } as const;
const REDEEM_EVENTS = { password_reset: { action: 'user.password_reset.redeem' }, mfa_reset: { action: 'user.authenticator_reset.redeem' } } as const;

/** A recovery link that can still be used, of an account that may use it, as the database's clock judges it now. */
async function liveLink(database: pg.Pool, token: string, purpose: RecoveryPurpose): Promise<LiveLink> {
  const found = await database.query<LiveLink>(
    `SELECT i.id, i.user_id, i.expires_at, u.login_name, u.role, c.password_hash, c.totp_secret, c.totp_last_step, c.credential_version,
       COALESCE(c.locked_until > clock_timestamp(), false) AS locked
     FROM user_invites i JOIN users u ON u.id = i.user_id JOIN local_credentials c ON c.user_id = u.id
     WHERE i.token_hash = $1 AND i.purpose = $2 AND i.used_at IS NULL AND i.revoked_at IS NULL AND i.expires_at > clock_timestamp()
       AND u.issuer = 'local' AND u.status = 'active' AND NOT u.break_glass`,
    [createHash('sha256').update(token).digest(), purpose],
  );
  const link = found.rows[0];
  if (link === undefined) throw deadLink();
  return link;
}

/** A ticket opens only for the link and the browser it was made for. */
const enrolment = (linkId: string, preSession: string): SecretContext => ({ use: 'enrolment', bound: [linkId, preSession] });

export async function openRecovery({ pool, totpKey, organization }: Recovery, token: string, purpose: RecoveryPurpose, caller: Caller): Promise<OpenedLink> {
  const link = await liveLink(pool, token, purpose);
  const expiresAt = link.expires_at.toISOString();
  if (purpose === 'password_reset') {
    // a link that asks for a code the key cannot read could never be used: it is answered as a dead one
    if (openSecret(totpKey, link.totp_secret, { use: 'credential', bound: [link.user_id] }) === undefined) throw deadLink();
    return { purpose, expiresAt };
  }
  const secret = newTotpSecret();
  const key = base32(secret);
  return { purpose, expiresAt, authenticator: { key, uri: keyUri(key, link.login_name, organization) }, ticket: sealSecret(totpKey, secret, enrolment(link.id, caller.preSession)).toString('base64url') };
}

const mayRecover = (person: LockedPerson | undefined): boolean => person?.status === 'active' && !person.break_glass;

/** Counts one failed factor, as sign-in does, and leaves the link to be used again. */
async function countWrong({ pool, lockout, onLocked }: Recovery, link: LiveLink, traceId: string): Promise<void> {
  const locked = await inTransaction(pool, async (client) => mayRecover(await lockPerson(client, link.user_id)) && countFailure(client, link.user_id, lockout));
  if (locked) await onLocked({ userId: link.user_id, role: link.role }, traceId);
}

/** The work runs in one of the places of the hashing queue, where the link is looked at again after the wait. */
async function inHashingPlace<T>({ pool, hashing }: Recovery, token: string, purpose: RecoveryPurpose, caller: Caller, work: (link: LiveLink) => Promise<T>): Promise<T> {
  const done = await hashing.run(async () => {
    const link = await liveLink(pool, token, purpose);
    if (link.locked) throw invalid(WRONG_FACTOR[purpose]);
    return work(link);
  }, caller.signal);
  if (!done.ok) throw new ExtensionRefusal({ code: 'RATE_LIMITED', reason: 'busy', retryAfterMs: BUSY_RETRY_MS });
  return done.value;
}

/**
 * Uses the link up and replaces a factor in one transaction with its event, or does neither: the person's row first, then the link,
 * then the credentials, each read as it is now. Every session of the person ends with it. Where `replace` changes nothing and says
 * so, nothing of this is kept and the answer is false.
 */
function finish({ pool, writer }: Recovery, link: LiveLink, purpose: RecoveryPurpose, caller: Caller, replace: (client: pg.PoolClient) => Promise<boolean>): Promise<boolean> {
  return inTransaction(pool, async (client, transaction) => {
    if (!mayRecover(await lockPerson(client, link.user_id))) throw deadLink();
    // of two that finish one link, one claims it
    const claimed = await client.query('UPDATE user_invites SET used_at = clock_timestamp() WHERE id = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at > clock_timestamp()', [link.id]);
    if (claimed.rowCount !== 1) throw deadLink();
    const credentials = await client.query<{ locked: boolean }>('SELECT COALESCE(locked_until > clock_timestamp(), false) AS locked FROM local_credentials WHERE user_id = $1 FOR NO KEY UPDATE', [link.user_id]);
    if (credentials.rows[0]?.locked !== false) throw invalid(WRONG_FACTOR[purpose]);
    if (!(await replace(client))) return false;
    await revokeSessions(client, link.user_id, new Date());
    try {
      await writer.record({ actorId: link.user_id, actorRole: link.role, ...REDEEM_EVENTS[purpose], result: 'success', resourceType: 'user_invite', resourceRef: link.id, traceId: caller.traceId }, { transaction });
    } catch {
      throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
    }
    return true;
  }, (replaced) => replaced);
}

/** The count of failures and the lockout start again, and nothing that saw the old credentials can use them. */
const CHANGED = 'credential_version = credential_version + 1, failed_attempts = 0, locked_until = NULL';

type PasswordReset = Extract<RedeemLinkRequest, { readonly password: string }>;

export async function resetPassword(recovery: Recovery, { token, password, code }: PasswordReset, caller: Caller): Promise<void> {
  const { totpKey, common } = recovery;
  const link = await liveLink(recovery.pool, token, 'password_reset');
  // first, as at opening: a key that cannot read the authenticator leaves nothing to judge a code by, and nothing is counted
  const secret = openSecret(totpKey, link.totp_secret, { use: 'credential', bound: [link.user_id] });
  if (secret === undefined) throw deadLink();
  if (link.locked) throw invalid(WRONG_FACTOR.password_reset);
  const problem = passwordProblem(password, common);
  if (problem !== undefined) throw invalid(problem);
  // judged as the request arrives, so a wait for hashing does not lapse the code
  const step = matchTotpStep(secret, code, new Date());
  if (step === undefined || (link.totp_last_step !== null && step <= Number(link.totp_last_step))) {
    await countWrong(recovery, link, caller.traceId);
    throw invalid(WRONG_FACTOR.password_reset);
  }
  const hashed = await inHashingPlace(recovery, token, 'password_reset', caller, () => hashPassword(password));
  const replaced = await finish(recovery, link, 'password_reset', caller, async (client) => {
    // a sign-in may have used the step since it was looked at
    if (!(await acceptTotpStep(client, link.user_id, step, link.credential_version))) return false;
    await client.query(`UPDATE local_credentials SET password_hash = $2, password_changed_at = statement_timestamp(), ${CHANGED} WHERE user_id = $1`, [link.user_id, hashed]);
    return true;
  });
  if (!replaced) {
    await countWrong(recovery, link, caller.traceId);
    throw invalid(WRONG_FACTOR.password_reset);
  }
}

type AuthenticatorReset = Extract<RedeemLinkRequest, { readonly currentPassword: string }>;

export async function replaceAuthenticator(recovery: Recovery, { token, currentPassword, code, ticket }: AuthenticatorReset, caller: Caller): Promise<void> {
  const { pool, totpKey } = recovery;
  const link = await liveLink(pool, token, 'mfa_reset');
  if (link.locked) throw invalid(WRONG_FACTOR.mfa_reset);
  const secret = openSecret(totpKey, Buffer.from(ticket, 'base64url'), enrolment(link.id, caller.preSession));
  if (secret === undefined) throw invalid('enrolment-expired');
  // a code of the new authenticator is no factor of the account: nothing is counted for it
  const step = matchTotpStep(secret, code, new Date());
  if (step === undefined) throw invalid('code-not-correct');
  const right = await inHashingPlace(recovery, token, 'mfa_reset', caller, async (current) => {
    if (!caller.stillValid()) throw invalid('enrolment-expired');
    return verifyPassword(currentPassword, current.password_hash);
  });
  if (!right) {
    await countWrong(recovery, link, caller.traceId);
    throw invalid(WRONG_FACTOR.mfa_reset);
  }
  await finish(recovery, link, 'mfa_reset', caller, async (client) => {
    if (!caller.stillValid()) throw invalid('enrolment-expired');
    const replaced = await client.query(
      `UPDATE local_credentials SET totp_secret = $2, totp_enrolled_at = statement_timestamp(), totp_last_step = $3, ${CHANGED} WHERE user_id = $1 AND credential_version = $4`,
      [link.user_id, sealSecret(totpKey, secret, { use: 'credential', bound: [link.user_id] }), step, link.credential_version],
    );
    // the password that was proved is no longer the one the account has
    if (replaced.rowCount !== 1) throw invalid(WRONG_FACTOR.mfa_reset);
    return true;
  });
}
