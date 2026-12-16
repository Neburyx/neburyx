import { IDLE_IN_TRANSACTION_TIMEOUT_MS } from '@neburyx/contracts';
import pg from 'pg';
import { lookupStream, type AddressCache } from './lookup.js';

export const POOL_SIZE = 5;
export const CONNECTION_TIMEOUT_MS = 10_000;

export interface PoolOptions {
  readonly max?: number;
  readonly connectionTimeoutMs?: number;
  readonly statementTimeoutMs?: number;
  readonly queryTimeoutMs?: number;
  /** How long a connection may stay idle inside a transaction; absent, the product's limit. */
  readonly idleInTransactionTimeoutMs?: number;
  /** Where the database name is looked up; absent, each connection does its own lookup. */
  readonly addresses?: AddressCache;
}

export function createPool(url: string, onConnectionError: () => void, options: PoolOptions = {}): pg.Pool {
  const pool = new pg.Pool({
    connectionString: url,
    max: options.max ?? POOL_SIZE,
    ...(options.addresses === undefined ? {} : { stream: lookupStream(options.addresses) }),
    connectionTimeoutMillis: options.connectionTimeoutMs ?? CONNECTION_TIMEOUT_MS,
    idle_in_transaction_session_timeout: options.idleInTransactionTimeoutMs ?? IDLE_IN_TRANSACTION_TIMEOUT_MS,
    ...(options.statementTimeoutMs === undefined ? {} : { statement_timeout: options.statementTimeoutMs }),
    ...(options.queryTimeoutMs === undefined ? {} : { query_timeout: options.queryTimeoutMs }),
  });
  pool.on('error', onConnectionError);
  pool.on('connect', (client) => client.on('error', onConnectionError));
  return pool;
}

type Release = (error?: Error | boolean) => void;
type Connected = (error: Error | undefined, client: pg.PoolClient | undefined, release: Release) => void;

/**
 * Makes releasing a connection twice, which pg-pool refuses by throwing, a no-op after the first release, for a pool that a library drives and not this code. graphile-worker 0.18 releases the connection it listens on
 * from two places when that connection dies while the runner is shutting down: the handler of the connection's error and the release of the shutdown, and the second call, made in a function nobody awaits, is an
 * unhandled rejection that ends the process. The first release is the one that counts, so the second is dropped; every other call goes to the pool as it is.
 */
export function tolerateDoubleRelease(pool: pg.Pool): void {
  const connect = pool.connect.bind(pool) as (callback?: Connected) => Promise<pg.PoolClient> | void;
  const once = (client: pg.PoolClient): Release => {
    const release = client.release.bind(client) as Release;
    let released = false;
    const guarded: Release = (error) => {
      if (released) return;
      released = true;
      release(error);
    };
    client.release = guarded;
    return guarded;
  };
  pool.connect = ((callback?: Connected) => {
    if (callback === undefined) return (connect() as Promise<pg.PoolClient>).then((client) => (once(client), client));
    connect((error, client, release) => callback(error, client, client === undefined ? release : once(client)));
    return undefined;
  }) as typeof pool.connect;
}
