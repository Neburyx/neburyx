import { createHash, randomBytes } from 'node:crypto';
import { SYSTEM_ACTOR_ID, type AuditSink, type AuditTransaction } from '@neburyx/contracts';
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

/** The signed-in Administrator who invites; with none, the host command does and the system is the issuer. */
export interface Issuer {
  readonly id: string;
  readonly traceId: string;
  /** Called once the issuer's account is held: it rejects when the caller may no longer invite. */
  readonly confirm: () => Promise<void>;
}

export type Issued =
  | { readonly ok: true; readonly id: string; readonly token: string; readonly expiresAt: Date }
  | { readonly ok: false; readonly taken: 'name-in-use' | 'invite-open' | 'not-allowed' | 'not-recorded' };

class NotRecorded extends Error {}

async function record(writer: AuditSink, event: Parameters<AuditSink['record']>[0], transaction: AuditTransaction): Promise<void> {
  try {
    await writer.record(event, { transaction });
  } catch (error) {
    throw new NotRecorded('the invite could not be recorded', { cause: error });
  }
}

/** Stores one invite for a free name, with its audit event in the same transaction; only the hash of the token is kept. */
export function issueInvite(pool: pg.Pool, invite: NewInvite, dependencies: { readonly writer: AuditSink; readonly newId: () => string }, issuer?: Issuer): Promise<Issued> {
  return inTransaction(pool, async (client, transaction): Promise<Issued> => {
    await lockSignInName(client, invite.signInName);
    if (issuer !== undefined) {
      // held to the commit, so that disabling the issuer waits for this invite and then takes it back, or comes first and refuses it
      const standing = await client.query("SELECT 1 FROM users WHERE id = $1 AND status = 'active' AND role = 'administrator' FOR SHARE", [issuer.id]);
      if (standing.rowCount !== 1) return { ok: false, taken: 'not-allowed' };
      await issuer.confirm();
    }
    const account = await client.query("SELECT 1 FROM users WHERE issuer = 'local' AND login_name = $1 AND status = 'active'", [invite.signInName]);
    if (account.rowCount !== 0) return { ok: false, taken: 'name-in-use' };
    // an expired invite gives its name back here; the clock is read after the lock, which may have been waited for
    await client.query("UPDATE user_invites SET revoked_at = clock_timestamp() WHERE purpose = 'invite' AND login_name = $1 AND used_at IS NULL AND revoked_at IS NULL AND expires_at <= clock_timestamp()", [invite.signInName]);
    const outstanding = await client.query("SELECT 1 FROM user_invites WHERE purpose = 'invite' AND login_name = $1 AND used_at IS NULL AND revoked_at IS NULL", [invite.signInName]);
    if (outstanding.rowCount !== 0) return { ok: false, taken: 'invite-open' };
    const id = dependencies.newId();
    const token = randomBytes(TOKEN_BYTES).toString('base64url');
    const stored = await client.query<{ expires_at: Date }>(
      `INSERT INTO user_invites (id, purpose, login_name, display_name, email, role, token_hash, created_by, created_at, expires_at)
       VALUES ($1, 'invite', $2, $3, $4, $5, $6, $7, statement_timestamp(), statement_timestamp() + make_interval(hours => $8))
       RETURNING expires_at`,
      [id, invite.signInName, invite.displayName, invite.email ?? null, invite.role, createHash('sha256').update(token).digest(), issuer?.id ?? SYSTEM_ACTOR_ID, INVITE_HOURS],
    );
    const by = issuer === undefined ? ({ actorId: 'system', actorRole: 'system', traceId: dependencies.newId() } as const) : ({ actorId: issuer.id, actorRole: 'administrator', traceId: issuer.traceId } as const);
    await record(dependencies.writer, { ...by, action: 'user.invite', result: 'success', resourceType: 'user_invite', resourceRef: id }, transaction);
    return { ok: true, id, token, expiresAt: (stored.rows[0] as { expires_at: Date }).expires_at };
  }).catch((error: unknown): Issued => {
    if (error instanceof NotRecorded && issuer !== undefined) return { ok: false, taken: 'not-recorded' };
    throw error;
  });
}
