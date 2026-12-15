import { createHash, randomBytes } from 'node:crypto';
import { SYSTEM_ACTOR_ID, type AuditSink } from '@neburyx/contracts';
import type pg from 'pg';
import { lockPerson } from '../accounts/person-lock.js';
import { openSecret } from '../authenticator/secret-box.js';
import { inTransaction } from '../database.js';
import { revokeSessions } from '../sessions/store.js';

const TOKEN_BYTES = 32;
const LINK_HOURS = 72;

export type RecoveryPurpose = 'password_reset' | 'mfa_reset';

const ISSUE_EVENTS = { password_reset: { action: 'user.password_reset' }, mfa_reset: { action: 'user.authenticator_reset' } } as const;

export type IssuedRecovery = { readonly ok: true; readonly token: string } | { readonly ok: false; readonly refused: 'no-account' | 'break-glass' | 'key-mismatch' };

/**
 * Stores one recovery link for an active local account, with its audit event in the same transaction; only the hash of the token is kept.
 * The account's earlier recovery links and every session of it end with it, and its lockout is lifted.
 */
export function issueRecoveryLink(pool: pg.Pool, signInName: string, purpose: RecoveryPurpose, dependencies: { readonly writer: AuditSink; readonly newId: () => string; readonly totpKey: Buffer }): Promise<IssuedRecovery> {
  return inTransaction(pool, async (client, transaction): Promise<IssuedRecovery> => {
    const named = await client.query<{ id: string }>("SELECT id FROM users WHERE issuer = 'local' AND login_name = $1 AND status = 'active'", [signInName]);
    const userId = named.rows[0]?.id;
    if (userId === undefined) return { ok: false, refused: 'no-account' };
    // the person's row first: a disable or a second link waits here, and what it committed is read below
    const person = await lockPerson(client, userId);
    if (person?.status !== 'active') return { ok: false, refused: 'no-account' };
    if (person.break_glass) return { ok: false, refused: 'break-glass' };
    if (purpose === 'password_reset') {
      // a password link asks for a code of the stored authenticator, so one that the key cannot open could never be used
      const stored = await client.query<{ totp_secret: Buffer }>('SELECT totp_secret FROM local_credentials WHERE user_id = $1', [userId]);
      const sealed = stored.rows[0]?.totp_secret;
      if (sealed !== undefined && openSecret(dependencies.totpKey, sealed, { use: 'credential', bound: [userId] }) === undefined) return { ok: false, refused: 'key-mismatch' };
    }
    await client.query("UPDATE user_invites SET revoked_at = clock_timestamp() WHERE user_id = $1 AND purpose <> 'invite' AND used_at IS NULL AND revoked_at IS NULL", [userId]);
    await revokeSessions(client, userId, new Date());
    const credentials = await client.query('UPDATE local_credentials SET failed_attempts = 0, locked_until = NULL, credential_version = credential_version + 1 WHERE user_id = $1', [userId]);
    if (credentials.rowCount !== 1) throw new Error('the account has no credentials');
    const id = dependencies.newId();
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    await client.query(
      `INSERT INTO user_invites (id, purpose, user_id, token_hash, created_by, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, statement_timestamp(), statement_timestamp() + make_interval(hours => $6))`,
      [id, purpose, userId, createHash('sha256').update(token).digest(), SYSTEM_ACTOR_ID, LINK_HOURS],
    );
    await dependencies.writer.record({ actorId: 'system', actorRole: 'system', ...ISSUE_EVENTS[purpose], result: 'success', resourceType: 'user_invite', resourceRef: id, traceId: dependencies.newId() }, { transaction });
    return { ok: true, token };
  }, (issued) => issued.ok);
}
