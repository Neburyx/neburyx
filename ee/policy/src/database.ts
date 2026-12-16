import { auditTransaction, commitTransaction, IDLE_IN_TRANSACTION_TIMEOUT_MS, type AuditTransaction, type StoreContext } from '@neburyx/contracts';
import pg from 'pg';

export function openPool(context: StoreContext): pg.Pool {
  const pool = new pg.Pool({
    connectionString: context.databaseUrl,
    max: context.poolSize,
    ...(context.connectionStream === undefined ? {} : { stream: context.connectionStream }),
    connectionTimeoutMillis: context.connectionTimeoutMs,
    statement_timeout: context.statementTimeoutMs,
    query_timeout: context.queryTimeoutMs,
    idle_in_transaction_session_timeout: IDLE_IN_TRANSACTION_TIMEOUT_MS,
  });
  pool.on('error', context.onConnectionError);
  pool.on('connect', (client) => client.on('error', context.onConnectionError));
  return pool;
}

/** Commits what `work` did, or rolls it back where it throws. What an audit event recorded through `transaction` leaves outside the database is sent only after the commit. */
export async function inTransaction<T>(pool: pg.Pool, work: (client: pg.PoolClient, transaction: AuditTransaction) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  let broken = false;
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    const { transaction, committed } = auditTransaction((text, values) => client.query(text, values as unknown[] | undefined));
    const result = await work(client, transaction);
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
