import type { AuditSink, InviteRevoked } from '@neburyx/contracts';
import type pg from 'pg';
import { inTransaction } from '../database.js';
import type { Issuer } from './issue.js';

class NotRecorded extends Error {}

/** Takes back one invite that can still be accepted, with its audit event in the same transaction. */
export function revokeInviteById(pool: pg.Pool, id: string, writer: AuditSink, by: Issuer): Promise<InviteRevoked> {
  return inTransaction(pool, async (client, transaction): Promise<InviteRevoked> => {
    // the account is held before the invite, the order in which disabling a person takes them
    const standing = await client.query("SELECT 1 FROM users WHERE id = $1 AND status = 'active' AND role = 'administrator' FOR SHARE", [by.id]);
    if (standing.rowCount !== 1) return 'not-allowed';
    await by.confirm();
    // a link being accepted holds this row: what it did is read once it is done
    const found = await client.query<{ used: boolean; open: boolean }>(
      "SELECT used_at IS NOT NULL AS used, revoked_at IS NULL AND expires_at > clock_timestamp() AS open FROM user_invites WHERE id = $1 AND purpose = 'invite' FOR UPDATE",
      [id],
    );
    const [invite] = found.rows;
    if (invite === undefined) return 'unknown';
    if (invite.used) return 'used';
    if (!invite.open) return 'closed';
    await client.query('UPDATE user_invites SET revoked_at = clock_timestamp() WHERE id = $1', [id]);
    try {
      await writer.record({ actorId: by.id, actorRole: 'administrator', traceId: by.traceId, action: 'user.invite.revoke', result: 'success', resourceType: 'user_invite', resourceRef: id }, { transaction });
    } catch (error) {
      throw new NotRecorded('the revocation could not be recorded', { cause: error });
    }
    return 'revoked';
  }).catch((error: unknown): InviteRevoked => {
    if (error instanceof NotRecorded) return 'not-recorded';
    throw error;
  });
}
