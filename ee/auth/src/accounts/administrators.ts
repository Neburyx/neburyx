import type pg from 'pg';

const KEY = JSON.stringify(['active-administrators']);

/**
 * Changes that could leave no Administrator run one after another. The order of the locks: the sign-in name, this one, the rows of the caller and of
 * the person in the order of their ids, then invites and links.
 */
export async function lockAdministrators(client: pg.PoolClient): Promise<void> {
  await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [KEY]);
}
