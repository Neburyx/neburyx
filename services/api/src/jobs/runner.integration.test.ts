import { EventEmitter } from 'node:events';
import { MEMORY_TRANSACTION } from '../testing/memory-transaction.js';
import { rmSync } from 'node:fs';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createLogger } from '../logger.js';
import { serve, type ShutdownTimes, type Signals } from '../serve.js';
import { runCli } from '../testing/cli.js';
import { removeFixtureFolders, rows } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { idleExportDeps } from '../testing/export-deps.js';
import { signedInDatabase } from '../testing/signed-in.js';
import { exportDirectory, startApi, stopApi, webRoot } from '../testing/start-api.js';
import { maintenanceTasks } from './maintenance.js';
import { startJobRunner } from './runner.js';
import type { Task } from './tasks.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  rmSync(webRoot, { recursive: true, force: true });
  removeFixtureFolders();
});

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  const result = await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done;
  expect(result.code).toBe(0);
  return database;
}

async function enqueue(database: TestDatabase, task: string, payload: unknown = {}): Promise<void> {
  await rows(database.ownerUrl, 'SELECT graphile_worker.add_job($1, $2::json)', [task, JSON.stringify(payload)]);
}

async function listeners(database: TestDatabase): Promise<number> {
  const found = await rows(database.adminUrl, `SELECT count(*)::int AS n FROM pg_stat_activity WHERE usename = $1 AND query ILIKE 'LISTEN%'`, [database.appRole]);
  return Number(found[0]?.['n']);
}

async function queued(database: TestDatabase): Promise<readonly Record<string, unknown>[]> {
  return rows(database.ownerUrl, 'SELECT task_identifier, attempts, locked_at IS NOT NULL AS locked, last_error FROM graphile_worker.jobs ORDER BY id');
}

function fakeSignals(): { readonly signals: Signals; readonly emitter: EventEmitter; readonly exits: number[] } {
  const emitter = new EventEmitter();
  const exits: number[] = [];
  return {
    emitter,
    exits,
    signals: {
      once: (signal, listener) => emitter.once(signal, listener),
      exit: (code) => {
        exits.push(code);
      },
    },
  };
}

function task(name: string, run: Task['run'], schedule?: string): Task {
  return { name, run, ...(schedule === undefined ? {} : { schedule }) };
}

const WAIT = { timeout: 30_000, interval: 100 };

describe('the job runner of the API', () => {
  it('runs a registered task for a queued job, with its payload, while a session listens on the queue', async () => {
    const database = await migrated();
    const received: unknown[] = [];
    const { result } = await startApi({ DATABASE_URL: database.appUrl }, undefined, { tasks: [task('record', (payload) => Promise.resolve(void received.push(payload)))] });
    if (result.exitCode !== 0) throw new Error('the API did not start');
    try {
      // the queue session opens after the runner has started; a job queued before it exists is found by the next poll
      await vi.waitFor(async () => expect(await listeners(database)).toBeGreaterThan(0), WAIT);
      await enqueue(database, 'record', { n: 7 });
      await vi.waitFor(() => expect(received).toEqual([{ n: 7 }]), WAIT);
    } finally {
      await stopApi(result);
    }
  });

  it('starts the shipped purge with its schedule known to the runner, and a queued job removes an expired deleted investigation and nothing else', async () => {
    const database = await migrated();
    const owner = '0192f000-0000-7000-8000-000000000001';
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'issuer', 'one', 'One')`, [owner]);
    await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('alpha', 'alpha', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')`);
    const insert = (id: string, extra: string) => rows(database.ownerUrl, `INSERT INTO investigations (id, source_id, source_identity_hash, owner_id, title ${extra.split('|')[0] ?? ''}) VALUES ($1, 'alpha', 'i', $2, 'T' ${extra.split('|')[1] ?? ''})`, [id, owner]);
    await insert('0192f000-0000-7000-8000-0000000000a1', `, deleted_at, purge_after, deleted_by| , now() - interval '2 days', now() - interval '1 second', '${owner}'`);
    await insert('0192f000-0000-7000-8000-0000000000a2', `, deleted_at, purge_after, deleted_by| , now(), now() + interval '1 day', '${owner}'`);
    await insert('0192f000-0000-7000-8000-0000000000a3', '|');
    const { result } = await startApi({ DATABASE_URL: database.appUrl }, undefined, {});
    if (result.exitCode !== 0) throw new Error('the API did not start');
    try {
      await vi.waitFor(async () => expect((await rows(database.ownerUrl, 'SELECT identifier FROM graphile_worker._private_known_crontabs')).map((row) => row['identifier'])).toContain('purge-deleted-investigations'), WAIT);
      await enqueue(database, 'purge-deleted-investigations');
      await vi.waitFor(async () => expect((await rows(database.ownerUrl, 'SELECT id FROM investigations ORDER BY id')).map((row) => row['id'])).toEqual(['0192f000-0000-7000-8000-0000000000a2', '0192f000-0000-7000-8000-0000000000a3']), WAIT);
      expect(await queued(database)).toEqual([]);
    } finally {
      await stopApi(result);
    }
  });

  it.each([
    { mode: 'no sign-in mode', variable: '90', saved: '365', removes: true },
    { mode: 'no sign-in mode', variable: undefined, saved: '90', removes: true },
    { mode: 'a sign-in mode', variable: undefined, saved: '90', removes: true },
    { mode: 'no sign-in mode', variable: undefined, saved: '89', removes: false },
    { mode: 'a sign-in mode', variable: undefined, saved: '89', removes: false },
  ])('runs the shipped removal of pattern history by the retention in force, with $mode, the variable $variable and $saved saved', async ({ mode, variable, saved, removes }) => {
    const signed = mode === 'a sign-in mode' ? await signedInDatabase(postgres) : undefined;
    const database = signed?.database ?? (await migrated());
    const actor = '0192f000-0000-7000-8000-000000000001';
    await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name) VALUES ($1, 'issuer', 'one', 'One')`, [actor]);
    await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('alpha', 'alpha', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i') ON CONFLICT DO NOTHING`);
    const [gone, kept] = ['0192f000-0000-7000-8000-0000000000b1', '0192f000-0000-7000-8000-0000000000b2'];
    for (const [id, age] of [[gone, 100], [kept, 80]] as const) {
      await rows(database.ownerUrl, `INSERT INTO pattern_events (id, source_id, pattern_id, actor_id, action, pattern_version, created_at) VALUES ($1, 'alpha', gen_random_uuid(), $2, 'saved', 1, now() - make_interval(days => $3))`, [id, actor, age]);
    }
    await rows(database.ownerUrl, `INSERT INTO settings (key, version, value, updated_by) VALUES ('retention.audit_days', 2, $1::jsonb, $2)`, [saved, actor]);
    const lines: string[] = [];
    const logger = createLogger({ write: (chunk: string) => lines.push(chunk) });
    const pin = variable === undefined ? {} : { NEBURYX_AUDIT_RETENTION_DAYS: variable };
    const { result } = await startApi({ DATABASE_URL: database.appUrl, ...pin, ...signed?.env }, undefined, { ...signed?.io, logger });
    if (result.exitCode !== 0) throw new Error('the API did not start');
    try {
      await vi.waitFor(async () => expect((await rows(database.ownerUrl, 'SELECT identifier FROM graphile_worker._private_known_crontabs')).map((row) => row['identifier'])).toContain('purge-pattern-history'), WAIT);
      await enqueue(database, 'purge-pattern-history');
      const left = async () => (await rows(database.ownerUrl, 'SELECT id::text AS id FROM pattern_events ORDER BY id')).map((row) => row['id']);
      if (removes) await vi.waitFor(async () => expect(await left()).toEqual([kept]), WAIT);
      else {
        await vi.waitFor(() => expect(lines.join('')).toContain('settings.retention_unreadable'), WAIT);
        await vi.waitFor(async () => expect((await queued(database)).filter((job) => job['locked'] === true || job['attempts'] === 0)).toEqual([]), WAIT);
        expect(await left()).toEqual([gone, kept]);
      }
    } finally {
      await stopApi(result);
    }
  });

  it('logs a failed purge when the audit sink rejects, keeps the API serving, and purges on the next job', async () => {
    const database = await migrated();
    const lines: string[] = [];
    let sinkCalls = 0;
    let purged = 0;
    const logger = createLogger({ write: (chunk: string) => lines.push(chunk) });
    const tasks = maintenanceTasks({
      ...idleExportDeps(),
      retention: () => Promise.resolve({ days: 365, origin: 'default' as const }),
      newId: () => '0192f000-0000-7000-8000-0000000000e1',
      pinned: undefined,
      startedAt: 0,
      now: () => 0,
      store: { readSavedThreadRetention: () => Promise.resolve(undefined), keptChatsExist: () => Promise.resolve(false), removeKeptChats: () => Promise.resolve(0), ensureAuditPartition: () => Promise.resolve(), purgeExpiredPatternHistory: () => Promise.resolve(0), purgeExpiredPatterns: () => Promise.resolve(0), purgeExpiredInvestigations: async (beforeDelete) => (await beforeDelete({ id: 'x', sourceId: 'demo' }, MEMORY_TRANSACTION), ++purged) },
      audit: { record: () => (++sinkCalls === 1 ? Promise.reject(new Error('the sink is down')) : Promise.resolve()) },
      logger,
    });
    const { result } = await startApi({ DATABASE_URL: database.appUrl }, undefined, { tasks, logger });
    if (result.exitCode !== 0) throw new Error('the API did not start');
    try {
      await vi.waitFor(async () => expect(await listeners(database)).toBeGreaterThan(0), WAIT);
      await enqueue(database, 'purge-deleted-investigations');
      await vi.waitFor(() => expect(lines.join('')).toContain('"event":"job.failed"'), WAIT);
      expect(lines.join('')).toContain('"task":"purge-deleted-investigations"');
      expect((await result.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
      expect(purged).toBe(0);
      await enqueue(database, 'purge-deleted-investigations');
      await vi.waitFor(() => expect(purged).toBe(1), WAIT);
    } finally {
      await stopApi(result);
    }
  });

  it('starts, serves and opens no queue session when no task is registered', async () => {
    const database = await migrated();
    const { result } = await startApi({ DATABASE_URL: database.appUrl }, undefined, { tasks: [] });
    if (result.exitCode !== 0) throw new Error('the API did not start');
    try {
      expect((await result.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
      expect(await listeners(database)).toBe(0);
    } finally {
      await stopApi(result);
    }
  });

  it('lets a running task finish when the API is stopped, within the shutdown limit, and leaves no job locked', async () => {
    const database = await migrated();
    const events: string[] = [];
    const slow = task('slow', async () => {
      events.push('started');
      await sleep(1000);
      events.push('finished');
    });
    const run = fakeSignals();
    const started = await serve({ DATABASE_URL: database.appUrl, NEBURYX_WEB_ROOT: webRoot }, optionsWith([slow]), run.signals);
    expect(started.exitCode).toBe(0);
    await enqueue(database, 'slow');
    await vi.waitFor(() => expect(events).toEqual(['started']), WAIT);
    run.emitter.emit('SIGTERM');
    await vi.waitFor(() => expect(run.exits).toEqual([0]), { timeout: 4000, interval: 50 });
    expect(events).toEqual(['started', 'finished']);
    expect(await queued(database)).toEqual([]);
  });

  it('exits 1 at the shutdown limit when a task is still running, keeps its job locked and not lost, and lets a new API start', async () => {
    const database = await migrated();
    const events: string[] = [];
    const endless = task('endless', async () => {
      events.push('started');
      await sleep(3000);
      events.push('finished');
    });
    const run = fakeSignals();
    const times: ShutdownTimes = { graceMs: 50, deadlineMs: 500 };
    const first = await serve({ DATABASE_URL: database.appUrl, NEBURYX_WEB_ROOT: webRoot }, optionsWith([endless]), run.signals, times);
    expect(first.exitCode).toBe(0);
    await enqueue(database, 'endless');
    await vi.waitFor(() => expect(events).toEqual(['started']), WAIT);
    run.emitter.emit('SIGTERM');
    await vi.waitFor(() => expect(run.exits).toEqual([1]), { timeout: 3000, interval: 50 });
    expect(await queued(database)).toMatchObject([{ task_identifier: 'endless', locked: true }]);

    const sessionsBefore = await listeners(database);
    const second = await startApi({ DATABASE_URL: database.appUrl }, undefined, { tasks: [endless] });
    expect(second.result.exitCode).toBe(0);
    await vi.waitFor(async () => expect(await listeners(database)).toBeGreaterThan(sessionsBefore), WAIT);
    expect(await queued(database)).toMatchObject([{ task_identifier: 'endless', locked: true }]);
    expect(events).toEqual(['started']);
    await stopApi(second.result);
    if (first.exitCode === 0) await first.app.close();
  });

  it('leaves a job queued after the API has stopped', async () => {
    const database = await migrated();
    const ran: string[] = [];
    const { result } = await startApi({ DATABASE_URL: database.appUrl }, undefined, { tasks: [task('later', () => Promise.resolve(void ran.push('ran')))] });
    await stopApi(result);
    await enqueue(database, 'later');
    await sleep(2500);
    expect(ran).toEqual([]);
    expect(await queued(database)).toMatchObject([{ task_identifier: 'later', locked: false }]);
  });

  it('exits 1 and runs nothing when the database cannot be reached', async () => {
    const ran: string[] = [];
    const { result, stderr } = await startApi({ DATABASE_URL: 'postgres://app:secret@127.0.0.1:1/neburyx' }, undefined, {
      tasks: [task('never', () => Promise.resolve(void ran.push('ran')))],
    });
    expect(result.exitCode).toBe(1);
    expect(stderr).toBe('the database could not be reached\n');
    expect(ran).toEqual([]);
  });
});

describe('a task that fails', () => {
  const PAYLOAD_SENTINEL = 'payload-sentinel-4f2a';
  const ERROR_SENTINEL = 'error-sentinel-9c1d';

  it('leaves the API serving, keeps the job for retry, and logs only the task name', async () => {
    const database = await migrated();
    const lines: string[] = [];
    const explode = task('explode', () => Promise.reject(new Error(`boom ${ERROR_SENTINEL}`)));
    const { result } = await startApi({ DATABASE_URL: database.appUrl }, undefined, {
      tasks: [explode],
      logger: createLogger({ write: (chunk: string) => lines.push(chunk) }),
    });
    if (result.exitCode !== 0) throw new Error('the API did not start');
    try {
      await enqueue(database, 'explode', { secret: PAYLOAD_SENTINEL });
      await vi.waitFor(async () => {
        const [job] = await queued(database);
        expect(job).toMatchObject({ task_identifier: 'explode', attempts: 1, locked: false });
        expect(typeof job?.['last_error']).toBe('string');
      }, WAIT);
      expect((await result.app.inject({ method: 'GET', url: '/healthz' })).statusCode).toBe(200);
      const log = lines.join('');
      expect(log).toContain('"event":"job.failed"');
      expect(log).toContain('"task":"explode"');
      expect(log).not.toContain(PAYLOAD_SENTINEL);
      expect(log).not.toContain(ERROR_SENTINEL);
    } finally {
      await stopApi(result);
    }
  });

  it('writes no payload to the log when a task succeeds', async () => {
    const database = await migrated();
    const lines: string[] = [];
    const ran: unknown[] = [];
    const fine = task('fine', (payload) => Promise.resolve(void ran.push(payload)));
    const { result } = await startApi({ DATABASE_URL: database.appUrl }, undefined, {
      tasks: [fine],
      logger: createLogger({ write: (chunk: string) => lines.push(chunk) }),
    });
    if (result.exitCode !== 0) throw new Error('the API did not start');
    try {
      await enqueue(database, 'fine', { secret: PAYLOAD_SENTINEL });
      await vi.waitFor(() => expect(ran).toHaveLength(1), WAIT);
      expect(lines.join('')).not.toContain(PAYLOAD_SENTINEL);
    } finally {
      await stopApi(result);
    }
  });
});

describe('a scheduled task', () => {
  it('runs once in the next minute even with two API copies on the same database', { timeout: 150_000 }, async () => {
    const database = await migrated();
    const runs: string[] = [];
    const tick = task('tick', () => Promise.resolve(void runs.push(new Date().toISOString())), '* * * * *');
    const first = await startApi({ DATABASE_URL: database.appUrl }, undefined, { tasks: [tick] });
    const second = await startApi({ DATABASE_URL: database.appUrl }, undefined, { tasks: [tick] });
    try {
      await vi.waitFor(() => expect(runs.length).toBeGreaterThanOrEqual(1), { timeout: 100_000, interval: 500 });
      await sleep(8000);
      expect(runs).toHaveLength(1);
    } finally {
      await stopApi(first.result);
      await stopApi(second.result);
    }
  });
});

function optionsWith(tasks: readonly Task[]): Parameters<typeof serve>[1] {
  return {
    stderr: { write: () => true },
    logger: createLogger({ write: () => undefined }),
    defaultWebRoot: webRoot, defaultExportDirectory: exportDirectory,
    portOverride: 0,
    tasks,
  };
}

describe('a task that runs when the process starts', () => {
  it('runs once at start with no wait for its schedule, and a task without the flag does not', async () => {
    const database = await migrated();
    const ran: string[] = [];
    const tasks: Task[] = [
      { name: 'at-start', schedule: '0 4 * * *', runAtStart: true, run: () => Promise.resolve(void ran.push('at-start')) },
      { name: 'later', schedule: '0 4 * * *', run: () => Promise.resolve(void ran.push('later')) },
    ];
    const runner = await startJobRunner(database.appUrl, tasks, createLogger({ write: () => undefined }), () => undefined);
    try {
      await vi.waitFor(() => expect(ran).toEqual(['at-start']), { timeout: 10_000 });
      await sleep(500);
      expect(ran).toEqual(['at-start']);
    } finally {
      await runner?.stop();
    }
  });

  it('runs it once at start whatever isolation the database defaults to, with no warning', async () => {
    const database = await migrated();
    await rows(database.adminUrl, `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET default_transaction_isolation = ''repeatable read''', current_database()); END $$`);
    const lines: string[] = [];
    const ran: string[] = [];
    const tasks: Task[] = [{ name: 'at-start', schedule: '0 4 * * *', runAtStart: true, run: () => Promise.resolve(void ran.push('at-start')) }];
    const runner = await startJobRunner(database.appUrl, tasks, createLogger({ write: (line: string) => void lines.push(line) }), () => undefined);
    try {
      await vi.waitFor(() => expect(ran).toEqual(['at-start']), { timeout: 10_000 });
      expect(lines.join('')).not.toContain('job.start_not_queued');
    } finally {
      await runner?.stop();
    }
  });
});
