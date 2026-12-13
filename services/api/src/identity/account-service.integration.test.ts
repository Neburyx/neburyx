import { randomUUID } from 'node:crypto';
import type { AuditSink } from '@neburyx/contracts';
import { createAccountService } from '@neburyx/ee-auth';
import pg from 'pg';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCommandAuditStore } from '../audit/wiring.js';
import { runCli } from '../testing/cli.js';
import { attempt, rows, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { signInNames } from '../testing/sign-in-names.js';
import { uuidv7 } from './uuid.js';

const SEEDED = '00000000-0000-4000-9000-000000000001';

let postgres: TestPostgres;
let database: TestDatabase;
let pool: pg.Pool;
let audit: ReturnType<typeof createCommandAuditStore>;
let service: ReturnType<typeof createAccountService>;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
});

beforeEach(async () => {
  database = await postgres.newDatabase();
  expect((await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done).code).toBe(0);
  pool = testPool(database.appUrl);
  audit = createCommandAuditStore({ databaseUrl: database.appUrl, poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined, onWriteRefused: () => undefined });
  service = createAccountService({ pool, audit: audit.sink, newId: uuidv7, names: signInNames });
  await account({ id: SEEDED, subject: 'local', role: 'administrator', name: 'Local user' });
  return async () => {
    await audit.close();
    await pool.end();
  };
});

interface Account {
  readonly id?: string;
  readonly issuer?: string;
  readonly subject?: string;
  readonly loginName?: string;
  readonly email?: string;
  readonly name?: string;
  readonly role?: string | null;
  readonly status?: 'active' | 'disabled';
  readonly breakGlass?: boolean;
}

async function account(given: Account = {}): Promise<string> {
  const id = given.id ?? randomUUID();
  await rows(
    database.ownerUrl,
    `INSERT INTO users (id, issuer, subject, login_name, email, display_name, role, status, break_glass, updated_at) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, '2026-01-02T03:04:05Z')`,
    [id, given.issuer ?? 'local', given.subject ?? id, given.loginName ?? null, given.email ?? null, given.name ?? 'Sample Person', given.role === undefined ? 'investigator' : given.role, given.status ?? 'active', given.breakGlass ?? false],
  );
  return id;
}

const systemEvent = (action: string, id: string) => ({ actor_id: '00000000-0000-4000-8000-000000000000', actor_role: 'system', action, result: 'success', resource_type: 'user', resource_ref: id, source_id: null, investigation_id: null, detail: null });

const lockWaiterCount = async (): Promise<number> => (await rows(database.adminUrl, `SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`)).length;

/** Runs the work while another connection holds what the statement locks, starting the next only when the one before waits, then changes what it likes and commits. */
async function queued<Result>(held: string | ((holder: pg.PoolClient) => Promise<unknown>), work: readonly (() => Promise<Result>)[], meanwhile: (holder: pg.PoolClient) => Promise<unknown> = () => Promise.resolve()): Promise<readonly Result[]> {
  const admin = testPool(database.adminUrl);
  const holder = await admin.connect();
  const started: Promise<Result>[] = [];
  try {
    await holder.query('BEGIN');
    await (typeof held === 'string' ? signInNames.lock(holder, held) : held(holder));
    for (const one of work) {
      const running = one();
      started.push(running);
      const endedEarly = running.then(() => {
        throw new Error('the work finished without waiting for the lock');
      });
      await Promise.race([vi.waitFor(async () => expect(await lockWaiterCount()).toBe(started.length), { timeout: 10_000 }), endedEarly]);
    }
    await meanwhile(holder);
    await holder.query('COMMIT');
  } finally {
    holder.release(true);
    await admin.end();
    await Promise.allSettled(started);
  }
  return Promise.all(started);
}

const sso = (given: Account = {}): Promise<string> => account({ issuer: 'https://idp.example.test', ...given });

const userOf = async (id: string): Promise<Record<string, unknown>> => (await rows(database.ownerUrl, 'SELECT * FROM users WHERE id = $1', [id]))[0] ?? {};
const statusOf = async (id: string): Promise<unknown> => (await userOf(id))['status'];
const events = (): Promise<readonly Record<string, unknown>[]> => rows(database.ownerUrl, `SELECT * FROM audit_events WHERE action LIKE 'user.%' ORDER BY at, action`);

describe('disabling an account', () => {
  it.each([
    ['a local account by its sign-in name in any letter case', () => account({ loginName: 'sample.person' }), () => ({ by: 'name' as const, value: 'Sample.PERSON' })],
    ['an SSO account by its email address in any letter case', () => sso({ email: 'Sample@example.test' }), () => ({ by: 'email' as const, value: 'sample@EXAMPLE.test' })],
    ['any account by its id', () => sso(), (id: string) => ({ by: 'id' as const, value: id.toUpperCase() })],
  ])('disables %s, changing nothing else, and records it', async (_name, make, selector) => {
    const id = await make();
    const before = await userOf(id);

    expect(await service.disable(selector(id))).toEqual({ kind: 'done', id });

    const after = await userOf(id);
    expect(after).toEqual({ ...before, status: 'disabled', updated_at: after['updated_at'] });
    expect(after['updated_at']).not.toEqual(before['updated_at']);
    const recorded = await events();
    expect(recorded).toEqual([expect.objectContaining(systemEvent('user.disable', id))]);
    expect(recorded[0]?.['at']).toBeInstanceOf(Date);
    expect(recorded[0]?.['trace_id']).toMatch(/^[0-9a-f-]{36}$/);
    expect(JSON.stringify(recorded)).not.toMatch(/sample|example\.test/i);
  });

  it('leaves the account active when its event cannot be written', async () => {
    const id = await account({ loginName: 'sample.person' });
    await attempt(database.ownerUrl, `REVOKE INSERT ON audit_events FROM ${database.appRole}`);

    await expect(service.disable({ by: 'id', value: id })).rejects.toThrow();

    expect(await statusOf(id)).toBe('active');
  });

  it.each([
    ['no account has the name', { by: 'name' as const, value: 'nobody' }, 'not-found'],
    ['no account has the id', { by: 'id' as const, value: '00000000-0000-4000-9000-00000000ffff' }, 'not-found'],
    ['the id is not one', { by: 'id' as const, value: 'sample' }, 'not-found'],
    ['no SSO account has the address', { by: 'email' as const, value: 'local@example.test' }, 'not-found'],
    ['the account is already disabled', { by: 'name' as const, value: 'gone.person' }, 'unchanged'],
    ['the account is the break-glass one', { by: 'name' as const, value: 'break.glass' }, 'break-glass'],
    ['the account is the built-in local user', { by: 'id' as const, value: SEEDED }, 'seeded'],
  ])('changes and records nothing when %s', async (_name, selector, kind) => {
    await account({ loginName: 'gone.person', status: 'disabled' });
    await account({ loginName: 'gone.person', status: 'disabled' });
    await account({ loginName: 'break.glass', role: 'administrator', breakGlass: true });
    await account({ loginName: 'local.person', email: 'local@example.test' });
    const before = await rows(database.ownerUrl, 'SELECT * FROM users ORDER BY id');

    expect(await service.disable(selector)).toEqual({ kind });

    expect(await rows(database.ownerUrl, 'SELECT * FROM users ORDER BY id')).toEqual(before);
    expect(await events()).toEqual([]);
  });

  it('chooses none of several SSO accounts of one address, an active and a disabled one among them', async () => {
    const active = await sso({ email: 'shared@example.test', name: 'First Sample' });
    const disabled = await sso({ email: 'Shared@example.test', name: 'Second Sample', status: 'disabled' });

    const outcome = await service.disable({ by: 'email', value: 'shared@example.test' });

    expect(outcome).toEqual({ kind: 'ambiguous', candidates: expect.arrayContaining([expect.objectContaining({ id: active, displayName: 'First Sample', status: 'active' }), expect.objectContaining({ id: disabled, displayName: 'Second Sample', status: 'disabled' })]) });
    expect(await statusOf(active)).toBe('active');
    expect(await events()).toEqual([]);
  });
});

describe('the lock of a sign-in name', () => {
  it.each([
    ['by the name itself', () => ({ by: 'name' as const, value: 'Sample.Person' })],
    ['by the id of its account', (id: string) => ({ by: 'id' as const, value: id })],
  ])('is waited for before an account named %s is read and changed', async (_name, selector) => {
    const id = await account({ loginName: 'sample.person' });

    const [outcome] = await queued('sample.person', [() => service.disable(selector(id))], async (holder) => {
      expect(await statusOf(id)).toBe('active');
      await holder.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [id]);
    });

    expect(outcome).toEqual({ kind: 'unchanged' });
    expect(await events()).toEqual([]);
  });
});

describe('a change made while the command waits', () => {
  it.each([
    ['the account is removed', 'DELETE FROM users WHERE id = $1', { kind: 'not-found' }],
    ['the account is made the break-glass one', 'UPDATE users SET break_glass = true WHERE id = $1', { kind: 'break-glass' }],
  ])('is what the command acts on when %s', async (_name, statement, expected) => {
    const id = await account();

    const [outcome] = await queued((holder) => holder.query('SELECT 1 FROM users WHERE id = $1 FOR UPDATE', [id]), [() => service.disable({ by: 'id', value: id })], (holder) => holder.query(statement, [id]));

    expect(outcome).toEqual(expected);
    expect(await events()).toEqual([]);
  });

  it('stamps the account with the time of its change, not of the command\'s start', async () => {
    const id = await account({ loginName: 'sample.person' });
    let released: Date | undefined;

    await queued('sample.person', [() => service.disable({ by: 'id', value: id })], async (holder) => {
      released = (await holder.query<{ now: Date }>('SELECT clock_timestamp() AS now')).rows[0]?.now;
    });

    expect(released).toBeDefined();
    expect((await userOf(id))['updated_at']).toEqual(expect.any(Date));
    expect(Number((await userOf(id))['updated_at'])).toBeGreaterThanOrEqual(Number(released));
  });
});

describe('an event the sink gave up on', () => {
  it('cannot be written after the change was rolled back', async () => {
    const id = await account();
    const before = await userOf(id);
    let late: Promise<unknown> | undefined;
    // as the durable sink does when its time runs out during the first statement: it fails, and the insert comes afterwards
    const slow: AuditSink = {
      record: (event, options) => {
        const first = options?.transaction?.query('SET LOCAL synchronous_commit = on') ?? Promise.resolve();
        late = first.then(
          () => new Promise((resolve) => setImmediate(resolve)),
        ).then(() => options?.transaction?.query(`INSERT INTO audit_events (id, actor_id, actor_role, action, result, trace_id) VALUES (gen_random_uuid(), $1, 'system', $2, 'success', $3)`, ['00000000-0000-4000-8000-000000000000', event.action, event.traceId]));
        late.catch(() => undefined);
        return Promise.reject(new Error('gave up'));
      },
    };

    await expect(createAccountService({ pool, audit: slow, newId: uuidv7, names: signInNames }).disable({ by: 'id', value: id })).rejects.toThrow('gave up');

    await expect(late).rejects.toThrow('the transaction of the event has ended');
    expect(await userOf(id)).toEqual(before);
    expect(await events()).toEqual([]);
  });
});

describe('the last active Administrator', () => {
  const administrator = (given: Account = {}): Promise<string> => account({ role: 'administrator', ...given });

  it('stays active, whatever else is an Administrator only in name', async () => {
    const only = await administrator({ loginName: 'only.admin' });
    await administrator({ status: 'disabled' });
    await account({ role: 'viewer' });
    await account({ role: null });

    expect(await service.disable({ by: 'id', value: only })).toEqual({ kind: 'last-administrator' });

    expect(await statusOf(only)).toBe('active');
    expect(await events()).toEqual([]);
  });

  it('is disabled when the break-glass account remains, which is itself refused as break-glass when it is the only one', async () => {
    const breakGlass = await administrator({ breakGlass: true });
    const other = await administrator();

    expect(await service.disable({ by: 'id', value: other })).toEqual({ kind: 'done', id: other });
    expect(await service.disable({ by: 'id', value: breakGlass })).toEqual({ kind: 'break-glass' });
  });

  it('keeps one of two where the database reads a snapshot for a whole transaction by default', async () => {
    const pair = [await administrator(), await administrator()];
    await rows(database.adminUrl, `DO $$ BEGIN EXECUTE format('ALTER DATABASE %I SET default_transaction_isolation = ''repeatable read''', current_database()); END $$`);
    const fresh = testPool(database.appUrl);
    const isolated = createAccountService({ pool: fresh, audit: audit.sink, newId: uuidv7, names: signInNames });
    try {
      const outcomes = await queued(
        (holder) => holder.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [JSON.stringify(['active-administrators'])]),
        pair.map((id) => () => isolated.disable({ by: 'id', value: id })),
      );

      expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['done', 'last-administrator']);
      expect(await rows(database.ownerUrl, `SELECT id FROM users WHERE id = ANY($1) AND status = 'active'`, [pair])).toHaveLength(1);
      expect(await events()).toHaveLength(1);
    } finally {
      await fresh.end();
    }
  });

  it('lets an account of another role be disabled when there is one Administrator', async () => {
    await administrator();
    const viewer = await account({ role: 'viewer' });

    expect(await service.disable({ by: 'id', value: viewer })).toEqual({ kind: 'done', id: viewer });
  });

  it('keeps one of two disabled at the same moment', async () => {
    for (let round = 0; round < 10; round += 1) {
      const pair = [await administrator(), await administrator()];

      const outcomes = await Promise.all(pair.map((id) => service.disable({ by: 'id', value: id })));

      expect(outcomes.map((outcome) => outcome.kind).sort()).toEqual(['done', 'last-administrator']);
      const active = await rows(database.ownerUrl, `SELECT id FROM users WHERE id = ANY($1) AND status = 'active'`, [pair]);
      expect(active).toHaveLength(1);
      await rows(database.ownerUrl, `UPDATE users SET status = 'disabled' WHERE id = ANY($1)`, [pair]);
    }
    expect(await events()).toHaveLength(10);
  });
});

