import { pino } from 'pino';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { runCli } from '../testing/cli.js';
import { rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { startJobRunner } from './runner.js';
import type { Task } from './tasks.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
});

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  expect((await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done).code).toBe(0);
  return database;
}

const WAIT = { timeout: 30_000, interval: 100 };
const logger = pino({ level: 'silent' });
const noop = (): void => undefined;

describe('a task with a queue, a job key and one attempt', () => {
  it('is queued at start on its queue under its key, with one attempt, and runs', async () => {
    const database = await migrated();
    const runs: number[] = [];
    const run = async (): Promise<void> => {
      runs.push(Date.now());
      await sleep(1500);
    };
    const task: Task = { name: 'queued-at-start', run, schedule: '0 3 * * *', runAtStart: true, queue: 'audit-seals-test', jobKey: 'queued-key', maxAttempts: 1 };
    const runner = await startJobRunner(database.appUrl, [task], logger, noop);
    try {
      await vi.waitFor(() => expect(runs.length).toBeGreaterThanOrEqual(1), WAIT);
      const jobs = await rows(database.ownerUrl, `SELECT queue_name, key, max_attempts FROM graphile_worker.jobs WHERE task_identifier = 'queued-at-start'`);
      expect(jobs).toEqual([{ queue_name: 'audit-seals-test', key: 'queued-key', max_attempts: 1 }]);
    } finally {
      await runner?.stop();
    }
  });

  it('never runs twice at once when two runners work one database, the start run and the schedule included', async () => {
    const database = await migrated();
    let active = 0;
    let peak = 0;
    let finished = 0;
    const run = async (): Promise<void> => {
      active += 1;
      peak = Math.max(peak, active);
      await sleep(500);
      active -= 1;
      finished += 1;
    };
    const task: Task = { name: 'serialized', run, schedule: '* * * * *', runAtStart: true, queue: 'serialized-queue', jobKey: 'serialized', maxAttempts: 1 };
    const first = await startJobRunner(database.appUrl, [task], logger, noop);
    const second = await startJobRunner(database.appUrl, [task], logger, noop);
    try {
      await vi.waitFor(() => expect(finished).toBeGreaterThanOrEqual(2), WAIT);
      expect(peak).toBe(1);
    } finally {
      await first?.stop();
      await second?.stop();
    }
  });

  it('is tried once when it fails and is not retried, so failed jobs do not pile up', async () => {
    const database = await migrated();
    let calls = 0;
    const task: Task = {
      name: 'failing-once',
      run: () => {
        calls += 1;
        return Promise.reject(new Error('failed'));
      },
      runAtStart: true,
      queue: 'failing-queue',
      jobKey: 'failing-once',
      maxAttempts: 1,
    };
    const runner = await startJobRunner(database.appUrl, [task], logger, noop);
    try {
      await vi.waitFor(() => expect(calls).toBeGreaterThanOrEqual(1), WAIT);
      await sleep(1500);
      const jobs = await rows(database.ownerUrl, `SELECT attempts, max_attempts FROM graphile_worker.jobs WHERE task_identifier = 'failing-once'`);
      expect(jobs).toEqual([{ attempts: 1, max_attempts: 1 }]);
      expect(calls).toBe(1);
    } finally {
      await runner?.stop();
    }
  });

  it('leaves a task without these options as it was: queued under its start key with the default number of attempts', async () => {
    const database = await migrated();
    const runs: number[] = [];
    const run = async (): Promise<void> => {
      runs.push(1);
      await sleep(1500);
    };
    const task: Task = { name: 'plain', run, runAtStart: true };
    const runner = await startJobRunner(database.appUrl, [task], logger, noop);
    try {
      await vi.waitFor(() => expect(runs.length).toBe(1), WAIT);
      const jobs = await rows(database.ownerUrl, `SELECT queue_name, max_attempts, key FROM graphile_worker.jobs WHERE task_identifier = 'plain'`);
      expect(jobs).toEqual([{ queue_name: null, max_attempts: 25, key: 'plain:start' }]);
    } finally {
      await runner?.stop();
    }
  });
});
