import { createHash, randomBytes } from 'node:crypto';
import { SYSTEM_ACTOR_ID, type AuditSink } from '@neburyx/contracts';
import type pg from 'pg';
import { accountsOfMode } from '../accounts/listed-accounts.js';
import { lockPerson } from '../accounts/person-lock.js';
import { openSecret } from '../authenticator/secret-box.js';
import { inTransaction } from '../database.js';
import type { Issuer } from '../invites/issue.js';
import { revokeSessions } from '../sessions/store.js';

const TOKEN_BYTES = 32;
const LINK_HOURS = 72;

export type RecoveryPurpose = 'password_reset' | 'mfa_reset';

const ISSUE_EVENTS = { password_reset: { action: 'user.password_reset' }, mfa_reset: { action: 'user.authenticator_reset' } } as const;

export type IssuedRecovery = { readonly ok: true; readonly token: string } | { readonly ok: false; readonly refused: 'no-account' | 'break-glass' | 'key-mismatch' };

interface Dependencies {
  readonly writer: AuditSink;
  readonly newId: () => string;
  readonly totpKey: Buffer;
}

/** A password link asks for a code of the stored authenticator, so one that the key cannot open could never be used. */
async function keyOpens(client: pg.PoolClient, userId: string, totpKey: Buffer): Promise<boolean> {
  const stored = await client.query<{ totp_secret: Buffer }>('SELECT totp_secret FROM local_credentials WHERE user_id = $1', [userId]);
  const sealed = stored.rows[0]?.totp_secret;
  return sealed === undefined || openSecret(totpKey, sealed, { use: 'credential', bound: [userId] }) !== undefined;
}

/** Ends what the new link replaces and stores it; the person's row is held by the caller. */
async function replaceLink(client: pg.PoolClient, userId: string, purpose: RecoveryPurpose, createdBy: string, newId: () => string): Promise<{ readonly id: string; readonly token: string; readonly expiresAt: Date }> {
  await client.query("UPDATE user_invites SET revoked_at = clock_timestamp() WHERE user_id = $1 AND purpose <> 'invite' AND used_at IS NULL AND revoked_at IS NULL", [userId]);
  await revokeSessions(client, userId, new Date());
  const credentials = await client.query('UPDATE local_credentials SET failed_attempts = 0, locked_until = NULL, credential_version = credential_version + 1 WHERE user_id = $1', [userId]);
  if (credentials.rowCount !== 1) throw new Error('the account has no credentials');
  const id = newId();
  const token = randomBytes(TOKEN_BYTES).toString('base64url');
  const stored = await client.query<{ expires_at: Date }>(
    `INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at)
     VALUES ($1, $2, $3, $4, $5, statement_timestamp(), statement_timestamp() + make_interval(hours => $6))
     RETURNING expires_at`,
    [id, purpose, userId, createHash('sha256').update(token).digest(), createdBy, LINK_HOURS],
  );
  return { id, token, expiresAt: (stored.rows[0] as { expires_at: Date }).expires_at };
}

/**
 * Stores one recovery link for an active local account, with its audit event in the same transaction; only the hash of the token is kept.
 * The account's earlier recovery links and every session of it end with it, and its lockout is lifted.
 */
export function issueRecoveryLink(pool: pg.Pool, signInName: string, purpose: RecoveryPurpose, dependencies: Dependencies): Promise<IssuedRecovery> {
  return inTransaction(pool, async (client, transaction): Promise<IssuedRecovery> => {
    const named = await client.query<{ id: string }>("SELECT id FROM users WHERE issuer = 'local' AND login_name = $1 AND status = 'active'", [signInName]);
    const userId = named.rows[0]?.id;
    if (userId === undefined) return { ok: false, refused: 'no-account' };
    // the person's row first: a disable or a second link waits here, and what it committed is read below
    const person = await lockPerson(client, userId);
    if (person?.status !== 'active') return { ok: false, refused: 'no-account' };
    if (person.break_glass) return { ok: false, refused: 'break-glass' };
    if (purpose === 'password_reset' && !(await keyOpens(client, userId, dependencies.totpKey))) return { ok: false, refused: 'key-mismatch' };
    const { id, token } = await replaceLink(client, userId, purpose, SYSTEM_ACTOR_ID, dependencies.newId);
    await dependencies.writer.record({ actorId: 'system', actorRole: 'system', ...ISSUE_EVENTS[purpose], result: 'success', resourceType: 'user_invite', resourceRef: id, traceId: dependencies.newId() }, { transaction });
    return { ok: true, token };
  }, (issued) => issued.ok);
}

class NotRecorded extends Error {}

export type PersonRecovery =
  | { readonly ok: true; readonly token: string; readonly expiresAt: Date }
  | { readonly ok: false; readonly refused: 'unknown-person' | 'not-editable' | 'account-disabled' | 'key-mismatch' | 'not-allowed' | 'not-recorded' };

/** The same link as the host command makes, asked for by an Administrator of a user-based deployment for one account the Users page lists. */
export function issuePersonRecoveryLink(pool: pg.Pool, personId: string, purpose: RecoveryPurpose, dependencies: Dependencies, by: Issuer): Promise<PersonRecovery> {
  const refused = (refusal: Extract<PersonRecovery, { ok: false }>['refused']): PersonRecovery => ({ ok: false, refused: refusal });
  return inTransaction(pool, async (client, transaction): Promise<PersonRecovery> => {
    // the caller's row and the person's in the order of their ids, as a change of a role or status takes them; the links after both
    for (const id of [...new Set([by.id, personId])].sort()) await lockPerson(client, id);
    await by.confirm();
    const standing = await client.query("SELECT 1 FROM users WHERE id = $1 AND status = 'active' AND role = 'administrator'", [by.id]);
    if (standing.rowCount !== 1) return refused('not-allowed');
    const listed = await client.query<{ status: 'active' | 'disabled' }>(`SELECT u.status FROM users u WHERE u.id = $3::uuid AND ${accountsOfMode(1, 2)}`, ['user_based', null, personId]);
    const status = listed.rows[0]?.status;
    if (status === undefined) return refused('unknown-person');
    // their own sessions would end before the link could be shown
    if (personId === by.id) return refused('not-editable');
    if (status !== 'active') return refused('account-disabled');
    if (purpose === 'password_reset' && !(await keyOpens(client, personId, dependencies.totpKey))) return refused('key-mismatch');
    const { id, token, expiresAt } = await replaceLink(client, personId, purpose, by.id, dependencies.newId);
    try {
      await dependencies.writer.record({ actorId: by.id, actorRole: 'administrator', ...ISSUE_EVENTS[purpose], result: 'success', resourceType: 'user_invite', resourceRef: id, traceId: by.traceId }, { transaction });
    } catch (error) {
      throw new NotRecorded('the link could not be recorded', { cause: error });
    }
    return { ok: true, token, expiresAt };
  }, (issued) => issued.ok).catch((error: unknown): PersonRecovery => {
    if (error instanceof NotRecorded) return refused('not-recorded');
    throw error;
  });
}
