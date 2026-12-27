import { commitTransaction } from '@neburyx/contracts';
import type pg from 'pg';

/** Who an approval is for and where; it holds no value, no subject and no payload. */
interface LookupApprovalBinding {
  readonly actorId: string;
  readonly investigationId: string;
  readonly sourceId: string;
}

export interface LookupApprovalEntry extends LookupApprovalBinding {
  readonly id: string;
  readonly expiresAtMs: number;
}

/** What a claim found: the approval is the caller's and now used (`claimed`), or why it is not. */
type LookupApprovalClaim = 'claimed' | 'unknown' | 'used' | 'expired' | 'other';

export interface LookupApprovalStore {
  /**
   * Keeps an approval and removes the person's used and expired rows first; when `limit` waiting approvals are already kept, the oldest are used up to make room.
   * `usedUp` is the identifiers of the approvals that were used up, which the caller records as expired. `beforeWrite` is asked right before the approval is kept, with the person's lock held; one that rejects keeps nothing.
   */
  addLookupApproval(entry: LookupApprovalEntry, now: number, limit: number, beforeWrite?: () => Promise<void>): Promise<{ readonly usedUp: readonly string[] }>;
  /** Claims an approval for the person and place it is bound to: exactly one claim of an identifier succeeds. An expired row is deleted when it is found. */
  claimLookupApproval(id: string, binding: LookupApprovalBinding, now: number, beforeWrite?: () => Promise<void>): Promise<LookupApprovalClaim>;
}

const at = (ms: number): Date => new Date(ms);
/** Serialises the adds of one person, so two at once cannot both find room. */
const LOCK_PERSON = 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))';
const DELETE_FINISHED = "DELETE FROM lookup_approvals WHERE actor_id = $1 AND (status = 'used' OR expires_at <= $2)";
const USE_UP_OLDEST = "UPDATE lookup_approvals SET status = 'used' WHERE id IN (SELECT id FROM lookup_approvals WHERE actor_id = $1 AND status = 'waiting' ORDER BY created_at ASC, id ASC LIMIT $2) RETURNING id";
const COUNT_WAITING = "SELECT count(*)::int AS waiting FROM lookup_approvals WHERE actor_id = $1 AND status = 'waiting'";
const INSERT = "INSERT INTO lookup_approvals (id, actor_id, investigation_id, source_id, status, created_at, expires_at) VALUES ($1, $2, $3, $4, 'waiting', $5, $6)";
const CLAIM = "UPDATE lookup_approvals SET status = 'used' WHERE id = $1 AND actor_id = $2 AND investigation_id = $3 AND source_id = $4 AND status = 'waiting' AND expires_at > $5 RETURNING id";
const FIND = 'SELECT actor_id, investigation_id, source_id, status, expires_at FROM lookup_approvals WHERE id = $1';

async function claim(client: pg.PoolClient, id: string, binding: LookupApprovalBinding, now: number): Promise<LookupApprovalClaim> {
  const claimed = await client.query(CLAIM, [id, binding.actorId, binding.investigationId, binding.sourceId, at(now)]);
  if ((claimed.rowCount ?? claimed.rows.length) > 0) return 'claimed';
  const found = (await client.query(FIND, [id])).rows[0];
  if (found === undefined) return 'unknown';
  if (found['actor_id'] !== binding.actorId || found['investigation_id'] !== binding.investigationId || found['source_id'] !== binding.sourceId) return 'other';
  if (found['status'] === 'used') return 'used';
  await client.query('DELETE FROM lookup_approvals WHERE id = $1 AND status = $2', [id, 'waiting']);
  return 'expired';
}

export function createLookupApprovalStore(pool: pg.Pool): LookupApprovalStore {
  return {
    async addLookupApproval(entry, now, limit, beforeWrite) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(LOCK_PERSON, [entry.actorId]);
        await client.query(DELETE_FINISHED, [entry.actorId, at(now)]);
        const waiting = Number((await client.query(COUNT_WAITING, [entry.actorId])).rows[0]?.['waiting'] ?? 0);
        const used = waiting >= limit ? await client.query(USE_UP_OLDEST, [entry.actorId, waiting - limit + 1]) : { rows: [] };
        await client.query(INSERT, [entry.id, entry.actorId, entry.investigationId, entry.sourceId, at(now), at(entry.expiresAtMs)]);
        await beforeWrite?.();
        await commitTransaction(client);
        return { usedUp: used.rows.map((row) => String(row['id'])) };
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
    async claimLookupApproval(id, binding, now, beforeWrite) {
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        const claimed = await claim(client, id, binding, now);
        // asked with the approval's row held, so that it is of the person as they are when the claim is kept
        await beforeWrite?.();
        await commitTransaction(client);
        return claimed;
      } catch (error) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw error;
      } finally {
        client.release();
      }
    },
  };
}
