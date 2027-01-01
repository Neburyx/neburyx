import { commitTransaction, type AuditTransaction } from '@neburyx/contracts';
import type pg from 'pg';

export type RebindOutcome =
  | { readonly outcome: 'rebound'; readonly count: number }
  | { readonly outcome: 'unknown-source' }
  | { readonly outcome: 'not-synced' }
  | { readonly outcome: 'not-tested' };

/** The most identity hashes of before a rebind that are handed on; how many there were is handed on whole. */
export const MAX_REPORTED_OLD_HASHES = 10;

/** What a rebind changes, when it changes something. */
interface RebindChange {
  readonly investigations: number;
  readonly oldIdentityHashes: readonly string[];
  readonly oldIdentityHashCount: number;
}

/** Called inside the transaction of a rebind that changes something; when it rejects, nothing is changed. */
export type BeforeRebindCommit = (change: RebindChange, transaction: AuditTransaction) => Promise<void>;

/** The update and what it replaced in one statement: each row is one old hash, the first few in their own order, with the totals over all of them. */
const REBIND = `WITH held AS (SELECT id, source_identity_hash AS old_hash FROM investigations WHERE source_id = $1 AND source_identity_hash <> $2 ORDER BY id FOR UPDATE),
     changed AS (UPDATE investigations SET source_identity_hash = $2 FROM held WHERE investigations.id = held.id RETURNING held.old_hash)
   SELECT old_hash, (sum(count(*)) OVER ())::int AS investigations, (count(*) OVER ())::int AS old_hashes FROM changed GROUP BY old_hash ORDER BY old_hash LIMIT $3`;

/**
 * Sets the stored identity hash of every investigation of the source whose hash differs from `identityHash`. In one transaction under a lock on the source's row it first proves that the
 * source is active, that the row holds this identity hash (the API has synced the connection) and that a stored check reached the source on this connection; it writes nothing otherwise.
 * It reads Postgres only and writes nothing but `source_identity_hash`, and what `beforeCommit` writes in the same transaction.
 */
export async function rebindSource(db: pg.Pool, sourceId: string, identityHash: string, beforeCommit: BeforeRebindCommit): Promise<RebindOutcome> {
  const client = await db.connect();
  try {
    await client.query('BEGIN');
    const locked = await client.query<{ identity_hash: string }>('SELECT identity_hash FROM sources WHERE id = $1 AND removed_at IS NULL FOR UPDATE', [sourceId]);
    const row = locked.rows[0];
    if (row === undefined) {
      await client.query('ROLLBACK');
      return { outcome: 'unknown-source' };
    }
    if (row.identity_hash !== identityHash) {
      await client.query('ROLLBACK');
      return { outcome: 'not-synced' };
    }
    const tested = await client.query(
      `SELECT 1 FROM source_checks WHERE source_id = $1 AND identity_hash = $2 AND jsonb_typeof(report -> 'server') = 'object' LIMIT 1`,
      [sourceId, identityHash],
    );
    if ((tested.rowCount ?? 0) === 0) {
      await client.query('ROLLBACK');
      return { outcome: 'not-tested' };
    }
    const replaced = await client.query<{ old_hash: string; investigations: number; old_hashes: number }>(REBIND, [sourceId, identityHash, MAX_REPORTED_OLD_HASHES]);
    const [first] = replaced.rows;
    if (first !== undefined) await beforeCommit({ investigations: first.investigations, oldIdentityHashes: replaced.rows.map((entry) => entry.old_hash), oldIdentityHashCount: first.old_hashes }, client);
    await commitTransaction(client);
    return { outcome: 'rebound', count: first?.investigations ?? 0 };
  } catch (error) {
    // A failed rollback must not hide the error that caused it; the connection is released either way.
    await client.query('ROLLBACK').catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}
