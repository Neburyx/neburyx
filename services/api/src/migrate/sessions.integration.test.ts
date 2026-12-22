import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import pg from 'pg';
import { stringify } from 'yaml';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createSessionStore, parseSessionSettings } from '@neburyx/ee-auth/testing';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess, testPool } from '../testing/database.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const EE_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const CONFIG = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'identity', routeGroups: [], migrationsDirectory: EE_MIGRATIONS }) };

type SessionStore = ReturnType<typeof createSessionStore>;
type SessionStoreOptions = Parameters<typeof createSessionStore>[0];

const ALICE = '0192f000-0000-7000-8000-000000000001';
const BEA = '0192f000-0000-7000-8000-000000000002';
const START = new Date('2026-03-01T10:00:00.000Z');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;

let postgres: TestPostgres;
let database: TestDatabase;
let pool: pg.Pool;
let clock: Date;

const later = (ms: number): void => {
  clock = new Date(clock.getTime() + ms);
};

const settings = (input: unknown = {}) => {
  const parsed = parseSessionSettings(input);
  if (!parsed.ok) throw new Error('the test settings are invalid');
  return parsed.limits;
};

const storeWith = (options: Partial<SessionStoreOptions> = {}): SessionStore => createSessionStore({ pool, limits: settings(), now: () => clock, ...options });

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
});

beforeEach(async () => {
  database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: CONFIG, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ('${ALICE}', 'local', 'alice', 'Alice', 'investigator'), ('${BEA}', 'local', 'bea', 'Bea', NULL)`);
  await pool?.end();
  pool = testPool(database.appUrl);
  clock = new Date(START);
});

afterAll(async () => {
  await pool.end();
});

const issued = async (store: SessionStore, userId = ALICE): Promise<string> => {
  const token = await store.issue(userId);
  if (token === undefined) throw new Error('no session was issued');
  return token;
};

const sessions = (where = 'true') => rows(database.ownerUrl, `SELECT * FROM sessions WHERE ${where} ORDER BY created_at`);
const person = async (id: string) => (await rows(database.ownerUrl, `SELECT * FROM users WHERE id = '${id}'`))[0];
const disable = (id: string) => rows(database.ownerUrl, `UPDATE users SET status = 'disabled' WHERE id = '${id}'`);

describe('the table of sessions', () => {
  it('has the columns of the design, the hash as its key and an index on the person', async () => {
    const columns = await rows(database.ownerUrl, `SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'sessions' ORDER BY ordinal_position`);
    expect(columns.map((column) => [column['column_name'], column['data_type']])).toEqual([
      ['id', 'bytea'],
      ['user_id', 'uuid'],
      ['created_at', 'timestamp with time zone'],
      ['last_seen_at', 'timestamp with time zone'],
      ['idle_expires_at', 'timestamp with time zone'],
      ['expires_at', 'timestamp with time zone'],
      ['revoked_at', 'timestamp with time zone'],
    ]);
    const indexes = await rows(database.ownerUrl, `SELECT indexdef FROM pg_indexes WHERE tablename = 'sessions'`);
    expect(indexes.map((index) => String(index['indexdef'])).join('\n')).toMatch(/\(user_id\)/);
    await expect(rows(database.ownerUrl, `INSERT INTO sessions VALUES ('\\x00', '${ALICE}', now(), now(), now(), now())`)).rejects.toThrow(/sessions_id_is_a_hash/);
  });
});

describe('issuing a session', () => {
  it('gives a token of 32 random bytes and stores only its hash, with both deadlines', async () => {
    const token = await issued(storeWith());

    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    const [row] = await sessions();
    expect(row?.['id']).toEqual(createHash('sha256').update(token).digest());
    expect(row?.['created_at']).toEqual(START);
    expect(row?.['last_seen_at']).toEqual(START);
    expect(row?.['idle_expires_at']).toEqual(new Date(START.getTime() + 30 * MINUTE));
    expect(row?.['expires_at']).toEqual(new Date(START.getTime() + 12 * HOUR));
    const stored = await rows(database.ownerUrl, `SELECT s::text AS line FROM sessions s UNION ALL SELECT u::text FROM users u`);
    for (const line of stored) expect(String(line['line'])).not.toContain(token);
  });

  it('keeps the idle deadline inside the absolute one', async () => {
    await issued(storeWith({ limits: settings({ idle_minutes: 60, absolute_hours: 1 }) }));

    const [row] = await sessions();
    expect(row?.['idle_expires_at']).toEqual(row?.['expires_at']);
  });

  it('gives no token and no session to a disabled or unknown person', async () => {
    await disable(ALICE);
    const store = storeWith();

    await expect(store.issue(ALICE)).resolves.toBeUndefined();
    await expect(store.issue('0192f000-0000-7000-8000-0000000000ff')).resolves.toBeUndefined();
    await expect(sessions()).resolves.toHaveLength(0);
  });

  it('runs the check inside the transaction, and a refusal or a failure leaves nothing, the check\'s writes included', async () => {
    const store = storeWith();
    const write = (client: pg.PoolClient) => client.query(`UPDATE users SET display_name = 'Changed' WHERE id = $1`, [ALICE]);

    await expect(
      store.issue(ALICE, async (client) => {
        await write(client);
        return false;
      }),
    ).resolves.toBeUndefined();
    await expect(
      store.issue(ALICE, async (client) => {
        await write(client);
        throw new Error('the audit event could not be stored');
      }),
    ).rejects.toThrow('the audit event could not be stored');

    await expect(sessions()).resolves.toHaveLength(0);
    expect((await person(ALICE))?.['display_name']).toBe('Alice');
  });

  it('makes no session and gives no token when the random source repeats one', async () => {
    const store = storeWith({ random: (size) => Buffer.alloc(size, 7) });
    await issued(store);

    await expect(store.issue(ALICE)).rejects.toThrow(/sessions_pkey/);
    await expect(sessions()).resolves.toHaveLength(1);
  });
});

describe('looking a session up', () => {
  it('answers the person, one with no role included, and writes nothing', async () => {
    const store = storeWith();
    const token = await issued(store, BEA);
    later(5 * MINUTE);
    const before = await sessions();

    await expect(store.lookup(token)).resolves.toEqual({ id: BEA, displayName: 'Bea', role: null, grantsVersion: 0, grants: [] });
    await expect(sessions()).resolves.toEqual(before);
    expect((await person(BEA))?.['last_active_at']).toBeNull();
  });

  it('answers nobody for a stored hash, an unknown token and a text of another form', async () => {
    const store = storeWith();
    const token = await issued(store);
    const hash = createHash('sha256').update(token).digest();

    for (const presented of [hash.toString('base64url'), hash.toString('hex'), 'A'.repeat(43), `${token}A`, token.slice(1), '', ' '.repeat(43)]) {
      await expect(store.lookup(presented)).resolves.toBeUndefined();
    }
  });

  it('accepts a session up to the idle limit and refuses it from that instant', async () => {
    const store = storeWith();
    const token = await issued(store);

    later(30 * MINUTE - 1);
    await expect(store.lookup(token)).resolves.toMatchObject({ id: ALICE });
    later(1);
    await expect(store.lookup(token)).resolves.toBeUndefined();
  });

  it('refuses a session from the absolute lifetime, however active it was, and never moves that deadline', async () => {
    const store = storeWith({ limits: settings({ idle_minutes: 30, absolute_hours: 1 }) });
    const token = await issued(store);
    for (let minute = 10; minute <= 50; minute += 10) {
      later(10 * MINUTE);
      await store.renew(token);
    }
    const [row] = await sessions();
    expect(row?.['expires_at']).toEqual(new Date(START.getTime() + HOUR));
    expect(row?.['idle_expires_at']).toEqual(row?.['expires_at']);

    later(10 * MINUTE - 1);
    await expect(store.lookup(token)).resolves.toMatchObject({ id: ALICE });
    later(1);
    await expect(store.lookup(token)).resolves.toBeUndefined();
  });

  it('refuses a revoked session and one whose person is no longer active', async () => {
    const store = storeWith();
    const revoked = await issued(store);
    await store.revoke(revoked);
    const disabled = await issued(store, BEA);
    await disable(BEA);

    await expect(store.lookup(revoked)).resolves.toBeUndefined();
    await expect(store.lookup(disabled)).resolves.toBeUndefined();
  });

  it('reads an active person again by ID, with the role and grants of that moment and no session needed, and nobody once disabled or unknown', async () => {
    const store = storeWith();

    await expect(store.personNow(ALICE)).resolves.toEqual({ id: ALICE, displayName: 'Alice', role: 'investigator', grantsVersion: 0, grants: [] });

    await rows(database.ownerUrl, `UPDATE users SET role = 'viewer', grants_version = 3 WHERE id = '${ALICE}'`);
    await rows(database.ownerUrl, `INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('claims', 'claims', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')`);
    await rows(database.ownerUrl, `INSERT INTO source_grants (user_id, source_id, view_sensitive, granted_by) VALUES ('${ALICE}', 'claims', true, '${BEA}')`);
    // the grant just added raised the counter once more
    await expect(store.personNow(ALICE)).resolves.toEqual({ id: ALICE, displayName: 'Alice', role: 'viewer', grantsVersion: 4, grants: [{ sourceId: 'claims', viewSensitive: true }] });

    await disable(ALICE);
    await expect(store.personNow(ALICE)).resolves.toBeUndefined();
    await expect(store.personNow('0192f000-0000-7000-8000-0000000000ff')).resolves.toBeUndefined();
  });

  it('fails rather than answering when the database cannot be reached', async () => {
    const broken = new pg.Pool({ connectionString: 'postgres://nobody:none@127.0.0.1:1/none', connectionTimeoutMillis: 500 });
    const store = storeWith({ pool: broken });

    await expect(store.lookup('A'.repeat(43))).rejects.toThrow();
    await broken.end();
  });
});

describe('renewing a session', () => {
  it('writes the activity at most once a minute and moves the idle deadline', async () => {
    const store = storeWith();
    const token = await issued(store);

    later(MINUTE - 1);
    await store.renew(token);
    expect((await sessions())[0]?.['last_seen_at']).toEqual(START);
    const firstActivity = clock;
    expect((await person(ALICE))?.['last_active_at']).toEqual(firstActivity);

    later(1);
    await store.renew(token);
    const [row] = await sessions();
    expect(row?.['last_seen_at']).toEqual(clock);
    expect(row?.['idle_expires_at']).toEqual(new Date(clock.getTime() + 30 * MINUTE));
    expect((await person(ALICE))?.['last_active_at']).toEqual(firstActivity);

    later(MINUTE);
    await store.renew(token);
    expect((await person(ALICE))?.['last_active_at']).toEqual(clock);
  });

  it('keeps a session alive on the smallest idle limit while it is used', async () => {
    const store = storeWith({ limits: settings({ idle_minutes: 5 }) });
    const token = await issued(store);

    for (let step = 0; step < 10; step += 1) {
      later(4 * MINUTE);
      await expect(store.lookup(token)).resolves.toMatchObject({ id: ALICE });
      await store.renew(token);
    }
  });

  it('writes the person\'s last activity at most once a minute across two sessions', async () => {
    const store = storeWith();
    const first = await issued(store);
    const second = await issued(store);
    later(2 * MINUTE);
    await store.renew(first);
    const written = clock;
    later(MINUTE - 1);
    await store.renew(second);

    expect((await person(ALICE))?.['last_active_at']).toEqual(written);
    expect((await sessions(`last_seen_at = '${clock.toISOString()}'`))).toHaveLength(1);
  });

  it('writes nothing for a dead session', async () => {
    const store = storeWith();
    const revoked = await issued(store);
    await store.revoke(revoked);
    const idle = await issued(store);
    const before = await sessions();
    later(31 * MINUTE);

    await store.renew(revoked);
    await store.renew(idle);

    await expect(sessions()).resolves.toEqual(before);
    expect((await person(ALICE))?.['last_active_at']).toBeNull();
  });
});

describe('revoking sessions', () => {
  it('ends one session once, and says whether it did', async () => {
    const store = storeWith();
    const token = await issued(store);
    const other = await issued(store);

    await expect(store.revoke(token)).resolves.toBe(true);
    await expect(store.revoke(token)).resolves.toBe(false);
    await expect(store.revoke('A'.repeat(43))).resolves.toBe(false);
    await expect(store.revoke('not a token')).resolves.toBe(false);
    await expect(store.lookup(other)).resolves.toMatchObject({ id: ALICE });
  });

  const inTransaction = async (work: (client: pg.PoolClient) => Promise<void>, end: 'COMMIT' | 'ROLLBACK' = 'COMMIT'): Promise<void> => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await work(client);
      await client.query(end);
    } finally {
      client.release();
    }
  };

  it('ends all of one person\'s sessions when the caller commits, and none when it rolls back', async () => {
    const store = storeWith();
    const mine = [await issued(store), await issued(store)];
    const theirs = await issued(store, BEA);

    await inTransaction((client) => store.revokeAll(client, ALICE), 'ROLLBACK');
    for (const token of mine) await expect(store.lookup(token)).resolves.toMatchObject({ id: ALICE });

    await inTransaction((client) => store.revokeAll(client, ALICE));
    for (const token of mine) await expect(store.lookup(token)).resolves.toBeUndefined();
    await expect(store.lookup(theirs)).resolves.toMatchObject({ id: BEA });
  });

  it('keeps the one session named, and keeps nothing when the name is another person\'s', async () => {
    const store = storeWith();
    const kept = await issued(store);
    const ended = await issued(store);
    const theirs = await issued(store, BEA);

    await inTransaction((client) => store.revokeAll(client, ALICE, { keep: kept }));
    await expect(store.lookup(kept)).resolves.toMatchObject({ id: ALICE });
    await expect(store.lookup(ended)).resolves.toBeUndefined();

    await inTransaction((client) => store.revokeAll(client, ALICE, { keep: theirs }));
    await expect(store.lookup(kept)).resolves.toBeUndefined();
    await expect(store.lookup(theirs)).resolves.toMatchObject({ id: BEA });
  });

  const lockWaiters = async (): Promise<void> => {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const [row] = await rows(database.adminUrl, `SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      if (Number(row?.['n']) > 0) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    throw new Error('nothing waited on a lock');
  };

  it('gives no session to an issue that waits behind a disabling', async () => {
    const store = storeWith();
    const disabling = await pool.connect();
    await disabling.query('BEGIN');
    await disabling.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [ALICE]);
    await store.revokeAll(disabling, ALICE);

    const issuing = store.issue(ALICE);
    await lockWaiters();
    await disabling.query('COMMIT');
    disabling.release();

    await expect(issuing).resolves.toBeUndefined();
    await expect(sessions('revoked_at IS NULL')).resolves.toHaveLength(0);
  });

  it('revokes a session whose issue committed first, though the disabling began while it was being made', async () => {
    const store = storeWith();
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let reached: () => void = () => undefined;
    const checking = new Promise<void>((resolve) => (reached = resolve));
    const issuing = store.issue(ALICE, async () => {
      reached();
      await held;
      return true;
    });
    await checking;

    const disabling = inTransaction(async (client) => {
      await client.query(`UPDATE users SET status = 'disabled' WHERE id = $1`, [ALICE]);
      await store.revokeAll(client, ALICE);
    });
    await lockWaiters();
    release();
    const token = await issuing;
    await disabling;

    expect(token).toBeDefined();
    await expect(sessions('revoked_at IS NULL')).resolves.toHaveLength(0);
  });
});

describe('deleting dead sessions', () => {
  it('deletes the revoked and the expired ones and keeps the live ones, however often it runs', async () => {
    const store = storeWith();
    const revoked = await issued(store);
    await store.revoke(revoked);
    await issued(store);
    later(30 * MINUTE);
    const live = await issued(store);

    await expect(store.deleteDead()).resolves.toBe(2);
    await expect(store.deleteDead()).resolves.toBe(0);
    await expect(store.lookup(live)).resolves.toMatchObject({ id: ALICE });
    await expect(sessions()).resolves.toHaveLength(1);
  });

  it('leaves a row another transaction holds, without waiting, and takes the others', async () => {
    const store = storeWith();
    await issued(store);
    await issued(store);
    later(30 * MINUTE);
    const renewing = await pool.connect();
    await renewing.query('BEGIN');
    await renewing.query('UPDATE sessions SET idle_expires_at = $1 WHERE id = (SELECT id FROM sessions ORDER BY id LIMIT 1)', [new Date(clock.getTime() + 30 * MINUTE)]);

    await expect(store.deleteDead()).resolves.toBe(1);
    await renewing.query('COMMIT');
    renewing.release();

    await expect(store.deleteDead()).resolves.toBe(0);
    await expect(sessions()).resolves.toHaveLength(1);
  });
});
