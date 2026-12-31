import type { AdminLimitKey, SavedLimits, SavedLimitsVersion, SourceLimitsStore } from '@neburyx/contracts';
import pg from 'pg';
import { inTransaction } from '../database.js';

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

const newestOf = async (db: Pick<pg.Pool, 'query'>, sourceIds: readonly string[]): Promise<ReadonlyMap<string, SavedLimits>> => {
  const { rows } = await db.query<Row>(`SELECT DISTINCT ON (l.source_id) l.source_id, l.version, ${VALUES} FROM source_limits l WHERE l.source_id = ANY($1) ORDER BY l.source_id, l.version DESC`, [sourceIds]);
  return new Map(rows.map((row) => [row.source_id, savedOf(row)]));
};

const INSERT = `INSERT INTO source_limits (source_id, version, updated_by, ${Object.values(COLUMNS).join(', ')}) VALUES (${[...Array(3 + Object.keys(COLUMNS).length).keys()].map((index) => `$${index + 1}`).join(', ')})`;

/** Two saves of one version: the primary key lets one in, and the other waits for it and is then refused here. */
const isTaken = (error: unknown): boolean => error instanceof pg.DatabaseError && error.code === '23505' && error.constraint === 'source_limits_pkey';

export function createSourceLimitsStore(pool: pg.Pool): SourceLimitsStore {
  return {
    current: (sourceIds) => newestOf(pool, sourceIds),
    save: ({ sourceId, expectedVersion, userId, next, beforeCommit }) =>
      inTransaction(pool, async (client, transaction) => {
        const current = (await newestOf(client, [sourceId])).get(sourceId);
        if ((current?.version ?? 0) !== expectedVersion) return { outcome: 'stale' } as const;
        const values = next(current);
        if (values === undefined) return { outcome: 'unchanged', version: expectedVersion } as const;
        const version = expectedVersion + 1;
        await client.query(INSERT, [sourceId, version, userId, ...(Object.keys(COLUMNS) as AdminLimitKey[]).map((key) => values[key])]);
        await beforeCommit(transaction);
        return { outcome: 'saved', version } as const;
      }).catch((error: unknown) => {
        if (isTaken(error)) return { outcome: 'stale' } as const;
        throw error;
      }),
    versions: async (sourceId, { limit, before }) => {
      const { rows } = await pool.query<Row>(
        `SELECT l.source_id, l.version, l.updated_at, u.display_name, ${VALUES} FROM source_limits l LEFT JOIN users u ON u.id = l.updated_by WHERE l.source_id = $1 AND ($2::int IS NULL OR l.version < $2) ORDER BY l.version DESC LIMIT $3`,
        [sourceId, before ?? null, limit],
      );
      return rows.map((row): SavedLimitsVersion => ({ ...savedOf(row), updatedBy: typeof row['display_name'] === 'string' ? row['display_name'] : null, updatedAt: (row['updated_at'] as Date).toISOString() }));
    },
  };
}
