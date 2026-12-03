import { EventEmitter } from 'node:events';
import type pg from 'pg';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

const seen: { pool?: pg.Pool } = {};

vi.mock('graphile-worker', async (importOriginal) => {
  const original = await importOriginal<typeof import('graphile-worker')>();
  return {
    ...original,
    run: (options: { readonly pgPool: pg.Pool }) => {
      seen.pool = options.pgPool;
      return Promise.resolve({ events: new EventEmitter(), stop: () => Promise.resolve() });
    },
  };
});

vi.mock('../db/pool.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../db/pool.js')>();
  return {
    ...original,
    // a pool whose clients are released as pg-pool releases them: a second release of one checkout throws
    createPool: () =>
      ({
        end: () => Promise.resolve(),
        connect: (callback?: (error: Error | undefined, client: unknown, release: () => void) => void) => {
          let released = false;
          const client = {
            release: () => {
              if (released) throw new Error('Release called on client which has already been released to the pool.');
              released = true;
            },
          };
          if (callback === undefined) return Promise.resolve(client);
          callback(undefined, client, client.release);
          return undefined;
        },
      }) as unknown as pg.Pool,
  };
});

const { startJobRunner } = await import('./runner.js');

describe('the pool the job runner hands to graphile-worker', () => {
  it('lets a connection be released twice, as the worker does when its listening connection dies during shutdown', async () => {
    const runner = await startJobRunner('postgres://app@127.0.0.1:1/neburyx', [{ name: 'noop', run: () => Promise.resolve() }], pino({ level: 'silent' }), () => undefined);
    expect(runner).toBeDefined();
    const client = await seen.pool?.connect();
    client?.release();
    expect(() => client?.release()).not.toThrow();
    // the connection the worker listens on is taken with a callback and released by the function it is given
    await new Promise<void>((resolve) => {
      seen.pool?.connect((_error, listening, release) => {
        release();
        expect(() => release()).not.toThrow();
        expect(() => listening?.release()).not.toThrow();
        resolve();
      });
    });
    await runner?.stop();
  });
});
