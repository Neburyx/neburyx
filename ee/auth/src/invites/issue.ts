import { createHash, randomBytes } from 'node:crypto';
import { SYSTEM_ACTOR_ID, type AuditSink } from '@neburyx/contracts';
import type pg from 'pg';
import { lockSignInName } from '../accounts/sign-in-name.js';
import { inTransaction } from '../database.js';

const TOKEN_BYTES = 32;
const INVITE_HOURS = 24;

export interface NewInvite {
  /** As `signInNameOf` gives it. */
  readonly signInName: string;
  readonly displayName: string;
  readonly email: string | undefined;
  readonly role: string;
}

export type Issued = { readonly ok: true; readonly token: string } | { readonly ok: false; readonly taken: 'name-in-use' | 'invite-open' };

/** Stores one invite for a free name, with its audit event in the same transaction; only the hash of the token is kept. */
export function issueInvite(pool: pg.Pool, invite: NewInvite, dependencies: { readonly writer: AuditSink; readonly newId: () => string }): Promise<Issued> {
  return inTransaction(pool, async (client, transaction): Promise<Issued> => {
    await lockSignInName(client, invite.signInName);
    const account = await client.query("SELECT 1 FROM users WHERE issuer = 'local' AND login_name = $1 AND status = 'active'", [invite.signInName]);
    if (account.rowCount !== 0) return { ok: false, taken: 'name-in-use' };
    // an expired invite gives its name back here; the clock is read after the lock, which may have been waited for
    await client.query("UPDATE user_invites SET revoked_at = clock_timestamp() WHERE purpose = 'invite' AND login_name = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at <= clock_timestamp()", [invite.signInName]);
    const outstanding = await client.query("SELECT 1 FROM user_invites WHERE purpose = 'invite' AND login_name = $1 AND used_at IS NULL AND revoked_at IS NULL", [invite.signInName]);
    if (outstanding.rowCount !== 0) return { ok: false, taken: 'invite-open' };
    const id = dependencies.newId();
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    await client.query(
      `INSERT INTO user_invites (id, purpose, login_name, display_name, email, role, token_hash, created_by, created_at, expires_at)
       VALUES ($1, 'invite', $2, $3, $4, $5, $6, $7, statement_timestamp(), statement_timestamp() + make_interval(hours => $8))`,
      [id, invite.signInName, invite.displayName, invite.email ?? null, invite.role, createHash('sha256').update(token).digest(), SYSTEM_ACTOR_ID, INVITE_HOURS],
    );
    await dependencies.writer.record({ actorId: 'system', actorRole: 'system', action: 'user.invite', result: 'success', resourceType: 'user_invite', resourceRef: id, traceId: dependencies.newId() }, { transaction });
    return { ok: true, token };
  });
}
