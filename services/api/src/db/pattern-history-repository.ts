import type pg from 'pg';

/** Removes the pattern history older than the retention through the one database function that may, which writes the event with the count in the same transaction. Gives the number removed. */
export async function purgeExpiredPatternHistory(pool: pg.Pool, retentionDays: number, eventId: string, traceId: string): Promise<number> {
  const found = await pool.query<{ removed: string }>('SELECT public.audit_purge_pattern_events($1, $2, $3)::text AS removed', [retentionDays, eventId, traceId]);
  return Number(found.rows[0]?.removed);
}
