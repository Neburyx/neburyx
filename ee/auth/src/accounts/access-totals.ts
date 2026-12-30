import type pg from 'pg';

/** Counts permissions, independent of sessions and temporary login throttling. A grant is unique per person and source. */
export async function accessTotals(pool: pg.Pool, sourceIds: readonly string[], mode: 'user_based' | 'sso', issuer: string | undefined): Promise<ReadonlyMap<string, number>> {
  if (sourceIds.length === 0) return new Map();
  const answer = await pool.query<{ source_id: string; total: number }>(
    `SELECT g.source_id, COUNT(DISTINCT g.user_id)::integer AS total
       FROM source_grants g JOIN users u ON u.id = g.user_id
      WHERE g.source_id = ANY($1::text[])
        AND u.status = 'active' AND u.role IS NOT NULL
        AND (u.issuer, u.subject) <> ('local', 'local')
        AND (($2::text = 'user_based' AND u.issuer = 'local' AND NOT u.break_glass)
          OR ($2::text = 'sso' AND (u.issuer = $3 OR u.break_glass)))
      GROUP BY g.source_id`,
    [sourceIds, mode, issuer ?? null],
  );
  const totals = new Map(sourceIds.map((sourceId) => [sourceId, 0]));
  for (const row of answer.rows) totals.set(row.source_id, row.total);
  return totals;
}
