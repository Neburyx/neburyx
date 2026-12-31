import pg from 'pg';
import { expect } from 'vitest';
import type { Installation } from './installation.js';

/**
 * Holds the row of one person while `act` starts the requests that then wait, and lets them go once `waiting` of them do. With `change` the row is
 * not only held: that statement runs first, and commits as the others are let go.
 */
export async function held<Answer>(site: Installation, userId: string, waiting: number, act: () => Promise<Answer>[], change?: string): Promise<Answer[]> {
  const holder = new pg.Client({ connectionString: site.database.ownerUrl });
  const watcher = new pg.Client({ connectionString: site.database.adminUrl });
  await Promise.all([holder.connect(), watcher.connect()]);
  try {
    await holder.query('BEGIN');
    await holder.query(change ?? 'SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [userId]);
    const pending = act();
    await expect.poll(async () => (await watcher.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount, { timeout: 10_000 }).toBe(waiting);
    await holder.query('COMMIT');
    return await Promise.all(pending);
  } finally {
    await Promise.all([holder.end(), watcher.end()]);
  }
}
