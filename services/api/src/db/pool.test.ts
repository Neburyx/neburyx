import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type pg from 'pg';
import { createPool, tolerateDoubleRelease } from './pool.js';

describe('createPool', () => {
  it('reports an error on an idle connection instead of letting it escape', async () => {
    let reports = 0;
    const pool = createPool('postgres://app@127.0.0.1:1/neburyx', () => (reports += 1));
    expect(() => pool.emit('error', new Error('idle client lost'))).not.toThrow();
    expect(reports).toBe(1);
    await pool.end();
  });

  it('reports an error on a connection that is checked out instead of letting it escape', async () => {
    let reports = 0;
    const pool = createPool('postgres://app@127.0.0.1:1/neburyx', () => (reports += 1));
    const client = new EventEmitter();
    pool.emit('connect', client);
    expect(() => client.emit('error', new Error('connection lost mid-query'))).not.toThrow();
    expect(reports).toBe(1);
    await pool.end();
  });
});

describe('tolerateDoubleRelease', () => {
  /** A pool as pg-pool behaves on a checkout: the client's release is fresh for each checkout, and a second call of it throws. */
  function standIn(): { readonly pool: pg.Pool; readonly releases: (Error | boolean | undefined)[] } {
    const releases: (Error | boolean | undefined)[] = [];
    const checkout = (): pg.PoolClient => {
      let released = false;
      const client = {
        release: (error?: Error | boolean): void => {
          if (released) throw new Error('Release called on client which has already been released to the pool.');
          released = true;
          releases.push(error);
        },
      };
      return client as unknown as pg.PoolClient;
    };
    const pool = {
      connect(callback?: (error: Error | undefined, client: pg.PoolClient | undefined, release: (error?: Error | boolean) => void) => void): Promise<pg.PoolClient> | void {
        const client = checkout();
        if (callback === undefined) return Promise.resolve(client);
        callback(undefined, client, client.release);
        return undefined;
      },
    };
    return { pool: pool as unknown as pg.Pool, releases };
  }

  it('is the difference between a pool that throws on a second release and one that does not', () => {
    const { pool } = standIn();
    pool.connect((error, client) => {
      expect(error).toBeUndefined();
      client?.release();
      expect(() => client?.release()).toThrow('already been released');
    });
  });

  it('ignores a second release of a client taken with a callback, by the release it was given or the client’s own', () => {
    const { pool, releases } = standIn();
    tolerateDoubleRelease(pool);
    pool.connect((_error, client, release) => {
      release();
      expect(() => release()).not.toThrow();
      expect(() => client?.release()).not.toThrow();
    });
    expect(releases).toEqual([undefined]);
  });

  it('ignores a second release of a client taken as a promise, and passes the error of the first release on', async () => {
    const { pool, releases } = standIn();
    tolerateDoubleRelease(pool);
    const client = await pool.connect();
    const failure = new Error('the connection died');
    client.release(failure);
    expect(() => client.release()).not.toThrow();
    expect(() => client.release(true)).not.toThrow();
    expect(releases).toEqual([failure]);
  });

  it('keeps each checkout apart: a client taken again can be released once more', async () => {
    const { pool, releases } = standIn();
    tolerateDoubleRelease(pool);
    (await pool.connect()).release();
    (await pool.connect()).release();
    expect(releases).toHaveLength(2);
  });

  it('keeps the checkouts of one client apart, as a pool that hands the same client out again does', async () => {
    const releases: (Error | boolean | undefined)[] = [];
    const client = { release: (_error?: Error | boolean): void => undefined };
    const pool = {
      connect: () => {
        let released = false;
        client.release = (error?: Error | boolean): void => {
          if (released) throw new Error('Release called on client which has already been released to the pool.');
          released = true;
          releases.push(error);
        };
        return Promise.resolve(client);
      },
    } as unknown as pg.Pool;
    tolerateDoubleRelease(pool);
    const first = await pool.connect();
    const release = first.release;
    release(true);
    const second = await pool.connect();
    second.release();
    // a stale release of the first checkout does not release the second, and does not throw
    expect(() => release()).not.toThrow();
    expect(releases).toEqual([true, undefined]);
  });
});
