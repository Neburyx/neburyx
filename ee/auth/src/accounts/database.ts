import type { StoreContext } from '@neburyx/contracts';
import pg from 'pg';

export function openAccountPool(database: StoreContext): pg.Pool {
  const pool = new pg.Pool({
    connectionString: database.databaseUrl,
    max: database.poolSize,
    ...(database.connectionStream === undefined ? {} : { stream: database.connectionStream }),
    connectionTimeoutMillis: database.connectionTimeoutMs,
    statement_timeout: database.statementTimeoutMs,
    query_timeout: database.queryTimeoutMs,
  });
  pool.on('error', database.onConnectionError);
  // the pool stops listening to a client it hands out, and an error nobody hears ends the process
  pool.on('connect', (client) => client.on('error', database.onConnectionError));
  return pool;
}

export async function inTransaction<Result>(pool: pg.Pool, work: (client: pg.PoolClient) => Promise<Result>): Promise<Result> {
  const client = await pool.connect();
  let broken = false;
  try {
    // the guard counts after it has the lock, which needs each statement to see what was committed before it, whatever the database's default is
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const result = await work(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      broken = true;
    });
    throw error;
  } finally {
    client.release(broken);
  }
}
