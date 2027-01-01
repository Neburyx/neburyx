import type { OwnerTransfer } from '@neburyx/contracts';
import { z } from 'zod';

const lockedRows = z.object({ rows: z.array(z.object({ id: z.string(), source_id: z.string() })) });

/**
 * Gives every investigation of `from`, soft-deleted ones too, and its draft to `to`, in the caller's transaction. The investigations are
 * locked in ID order before any draft, as every writer of them does. The counts stored with a draft were taken under the access of the
 * former owner, so they are marked as taken under no policy version and are shown to nobody.
 */
export function investigationMove(from: string, to: string): OwnerTransfer['move'] {
  return async (transaction) => {
    const { rows } = lockedRows.parse(await transaction.query('SELECT id, source_id FROM investigations WHERE owner_id = $1 ORDER BY id FOR UPDATE', [from]));
    if (rows.length === 0) return [];
    const ids = rows.map((row) => row.id);
    await transaction.query('UPDATE investigations SET owner_id = $2, version = version + 1 WHERE id = ANY($1::uuid[])', [ids, to]);
    await transaction.query("UPDATE saved_views SET created_by = $3, counts_policy_version = '' WHERE investigation_id = ANY($1::uuid[]) AND created_by = $2 AND kind = 'draft'", [ids, from, to]);
    return rows.map((row) => ({ id: row.id, sourceId: row.source_id }));
  };
}
