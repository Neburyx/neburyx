import type { FastifyBaseLogger } from 'fastify';
import type pg from 'pg';
import { Logger, parseCronItems, run, type TaskList } from 'graphile-worker';
import type { AddressCache } from '../db/lookup.js';
import { createPool, tolerateDoubleRelease } from '../db/pool.js';
import { cronItemsOf, type Task } from './tasks.js';

const RUNNER_POOL_SIZE = 4;
/** How long stopping the runner waits for a database that does not answer, so a stuck connection cannot hold the process open. */
const RUNNER_STOP_LIMIT_MS = 2000;
const silent = new Logger(() => () => undefined);

export interface JobRunner {
  stop(): Promise<void>;
}

export interface JobRunnerOptions {
  readonly connectionTimeoutMs?: number;
  readonly addresses?: AddressCache;
}

/** The statement that queues a task once for the start, under one key so that copies starting together queue it once. */
const QUEUE_AT_START = 'SELECT graphile_worker.add_job($1, $2::json, queue_name => $3, max_attempts => $4, job_key => $5)';

/**
 * Queues the run of a task for the start. It is its own transaction at the isolation the database defaults to for no one else: the worker's own writes to the same job rows make a stricter default fail with a serialization error.
 * A start that cannot queue it goes on: the task still runs on its schedule, and the state of what it keeps is in `GET /readyz`.
 */
async function queueAtStart(pool: pg.Pool, task: Task, logger: FastifyBaseLogger): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
    await client.query(QUEUE_AT_START, [task.name, '{}', task.queue ?? null, task.maxAttempts ?? null, task.jobKey ?? `${task.name}:start`]);
    const ended = await client.query('COMMIT');
    if (ended.command !== 'COMMIT') throw new Error('the job was not queued');
  } catch {
    await client.query('ROLLBACK').catch(() => undefined);
    logger.warn({ event: 'job.start_not_queued', task: task.name }, 'a task could not be queued for the start');
  } finally {
    client.release();
  }
}

export async function startJobRunner(
  url: string,
  tasks: readonly Task[],
  logger: FastifyBaseLogger,
  onConnectionError: () => void,
  options: JobRunnerOptions = {},
): Promise<JobRunner | undefined> {
  if (tasks.length === 0) return undefined;
  const pool = createPool(url, onConnectionError, {
    max: RUNNER_POOL_SIZE,
    ...(options.addresses === undefined ? {} : { addresses: options.addresses }),
    ...(options.connectionTimeoutMs === undefined ? {} : { connectionTimeoutMs: options.connectionTimeoutMs }),
  });
  // graphile-worker releases its listening connection twice when it dies during shutdown, which pg-pool turns into an unhandled rejection
  tolerateDoubleRelease(pool);
  const taskList: TaskList = Object.fromEntries(tasks.map((task) => [task.name, (payload: unknown) => task.run(payload)]));
  try {
    const runner = await run({
      pgPool: pool,
      taskList,
      parsedCronItems: parseCronItems([...cronItemsOf(tasks)]),
      concurrency: 1,
      preset: { worker: { completeJobBatchDelay: 0, failJobBatchDelay: 0 } },
      noHandleSignals: true,
      logger: silent,
    });
    for (const task of tasks) {
      if (task.runAtStart === true) await queueAtStart(pool, task, logger);
    }
    runner.events.on('job:error', ({ job }) => {
      logger.error({ event: 'job.failed', task: job.task_identifier }, 'job failed');
    });
    return {
      async stop(): Promise<void> {
        let timer: NodeJS.Timeout | undefined;
        const limit = new Promise<void>((resolve) => {
          timer = setTimeout(resolve, RUNNER_STOP_LIMIT_MS);
        });
        const stopped = (async () => {
          try {
            await runner.stop();
          } finally {
            await pool.end();
          }
        })();
        // the work is given up at the limit, not stopped: its failure after that is not ours to report
        stopped.catch(() => undefined);
        try {
          const finished = await Promise.race([stopped.then(() => true), limit.then(() => false)]);
          // a purge that is cut here is one transaction at most, which the database rolls back, and the next run takes it again
          if (!finished) logger.warn({ event: 'job.runner_stop_timeout' }, 'the job runner did not stop in time and was given up');
        } finally {
          clearTimeout(timer);
        }
      },
    };
  } catch (error) {
    await pool.end();
    throw error;
  }
}
