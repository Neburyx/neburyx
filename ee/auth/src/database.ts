import { auditTransaction, commitTransaction, IDLE_IN_TRANSACTION_TIMEOUT_MS, type AuditTransaction, type StoreContext } from '@neburyx/contracts';
import pg from 'pg';

export function openPool(context: StoreContext, size: number = context.poolSize): pg.Pool {
  const pool = new pg.Pool({
    connectionString: context.databaseUrl,
    max: size,
    ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
    connectionTimeoutMillis: context.connectionTimeoutMs,
    statement_timeout: context.statementTimeoutMs,
    query_timeout: context.queryTimeoutMs,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
  });
  pool.on('error', context.onConnectionError);
  // the pool stops listening to a client it hands out, and an error nobody hears ends the process
  pool.on('connect', (client) => client.on('error', context.onConnectionError));
  return pool;
}

/**
 * Commits what `work` did, or rolls it back where it throws or `keep` wants none of the result. A COMMIT that answers anything else is a failure: an aborted transaction answers `ROLLBACK` without an
 * error. What an audit event recorded through `transaction` leaves outside the database is sent only after the commit.
 */
export async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient, transaction: AuditTransaction) => Promise<T>, keep: (result: T) => boolean = () => true): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    // what waits for a lock must then see what was committed while it waited, whatever the database's default is
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const { transaction, committed } = auditTransaction((text, values) => client.query(text, values as unknown[] | undefined));
    const result = await work(client, transaction);
    if (!keep(result)) {
      await client.query('ROLLBACK');
      return result;
    }
    await commitTransaction(client);
    committed('COMMIT');
    return result;
  } catch (error) {
    await client.query('ROLLBACK').catch(() => (broken = true));
    throw error;
  } finally {
    client.release(broken);
  }
}
