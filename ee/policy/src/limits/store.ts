import type { AdminLimitKey, SavedLimits, SavedLimitsVersion, SourceLimitsStore } from '@neburyx/contracts';
import type pg from 'pg';

const COLUMNS: Readonly<Record<AdminLimitKey, string>> = {
  maxPage: 'max_page',
  maxHops: 'max_hops',
  timeoutMs: 'timeout_ms',
  pathResultsCap: 'path_results_cap',
  userConcurrency: 'user_concurrency',
  sourceConcurrency: 'source_concurrency',
  queueWaitMs: 'queue_wait_ms',
  heavyOpThreshold: 'heavy_op_threshold',
};

const VALUES = Object.values(COLUMNS).map((column) => `l.${column}`).join(', ');

type Row = Readonly<Record<string, unknown>> & { readonly source_id: string; readonly version: number };

const savedOf = (row: Row): SavedLimits => ({ version: row.version, values: Object.fromEntries(Object.entries(COLUMNS).map(([key, column]) => [key, Number(row[column])])) as Record<AdminLimitKey, number> });

export function createSourceLimitsStore(pool: Pick<pg.Pool, 'query'>): SourceLimitsStore {
  return {
    current: async (sourceIds) => {
      const { rows } = await pool.query<Row>(`SELECT DISTINCT ON (l.source_id) l.source_id, l.version, ${VALUES} FROM source_limits l WHERE l.source_id = ANY($1) ORDER BY l.source_id, l.version DESC`, [sourceIds]);
      return new Map(rows.map((row) => [row.source_id, savedOf(row)]));
    },
    versions: async (sourceId, { limit, before }) => {
      const { rows } = await pool.query<Row>(
        `SELECT l.source_id, l.version, l.updated_at, u.display_name, ${VALUES} FROM source_limits l LEFT JOIN users u ON u.id = l.updated_by WHERE l.source_id = $1 AND ($2::int IS NULL OR l.version < $2) ORDER BY l.version DESC LIMIT $3`,
        [sourceId, before ?? null, limit],
      );
      return rows.map((row): SavedLimitsVersion => ({ ...savedOf(row), updatedBy: typeof row['display_name'] === 'string' ? row['display_name'] : null, updatedAt: (row['updated_at'] as Date).toISOString() }));
    },
  };
}
