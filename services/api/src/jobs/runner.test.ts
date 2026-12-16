import { EventEmitter } from 'node:events';
import type pg from 'pg';
import pino from 'pino';
import { describe, expect, it, vi } from 'vitest';

const seen: { pool?: pg.Pool; statements: string[]; queued: unknown[][]; failing: boolean } = { statements: [], queued: [], failing: false };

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
            query: (text: string, values?: unknown[]) => {
              seen.statements.push(text);
              if (text.includes('add_job')) {
                if (seen.failing) return Promise.reject(new Error('could not serialize access due to concurrent update'));
                seen.queued.push(values ?? []);
              }
              return Promise.resolve({ rows: [], command: text === 'COMMIT' ? 'COMMIT' : 'SELECT' });
            },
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

describe('the tasks that run when the process starts', () => {
  const tasks = [
    { name: 'scheduled-only', schedule: '5 4 * * *', run: () => Promise.resolve() },
    { name: 'at-start', schedule: '7 4 * * *', runAtStart: true, run: () => Promise.resolve() },
    { name: 'not-at-start', runAtStart: false, run: () => Promise.resolve() },
  ];

  it('queues one job for each task that asks for it, in a read committed transaction, and none for the others', async () => {
    seen.statements = [];
    seen.queued = [];
    seen.failing = false;
    const runner = await startJobRunner('postgres://app@127.0.0.1:1/neburyx', tasks, pino({ level: 'silent' }), () => undefined);
    expect(seen.queued).toEqual([['at-start', '{}', null, null, 'at-start:start']]);
    expect(seen.statements).toEqual(['BEGIN ISOLATION LEVEL READ COMMITTED', expect.stringContaining('add_job'), 'COMMIT']);
    await runner?.stop();
  });

  it('queues a task that has a queue, a key and one attempt on that queue under that key', async () => {
    seen.statements = [];
    seen.queued = [];
    seen.failing = false;
    const sealing = { name: 'audit-seals', runAtStart: true, queue: 'audit-seals', jobKey: 'audit-seals', maxAttempts: 1, run: () => Promise.resolve() };
    const runner = await startJobRunner('postgres://app@127.0.0.1:1/neburyx', [sealing], pino({ level: 'silent' }), () => undefined);
    expect(seen.queued).toEqual([['audit-seals', '{}', 'audit-seals', 1, 'audit-seals']]);
    await runner?.stop();
  });

  it('starts all the same, with a warning that names the task and nothing else, when the job cannot be queued', async () => {
    seen.statements = [];
    seen.failing = true;
    const lines: string[] = [];
    const logger = pino({ level: 'warn' }, { write: (line: string) => void lines.push(line) });
    const runner = await startJobRunner('postgres://app@127.0.0.1:1/neburyx', tasks, logger, () => undefined);
    seen.failing = false;
    expect(runner).toBeDefined();
    expect(seen.statements).toContain('ROLLBACK');
    expect(lines).toHaveLength(1);
    expect(JSON.parse(lines[0] ?? '{}')).toMatchObject({ event: 'job.start_not_queued', task: 'at-start' });
    expect(lines[0]).not.toContain('serialize');
    await runner?.stop();
  });
});
