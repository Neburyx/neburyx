import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attempt, removeFixtureFolders, rows } from '../testing/database.js';
import { migratePlain, useZoneOtherThanUtc } from '../testing/audit-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';
import { createAppStore } from '../app-store.js';
import { ensureAuditPartitions } from '../jobs/audit-partitions.js';
import { createLogger } from '../logger.js';
import { fileURLToPath } from 'node:url';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const partitionsOf = async (database: TestDatabase): Promise<string[]> =>
  (await rows(database.ownerUrl, `SELECT inhrelid::regclass::text AS name FROM pg_inherits WHERE inhparent = 'audit_events'::regclass ORDER BY 1`)).map((row) => String(row['name']));
async function bounds(database: TestDatabase, name: string): Promise<unknown> {
  const client = new pg.Client({ connectionString: database.ownerUrl });
  await client.connect();
  try {
    await client.query(`SET TimeZone = 'UTC'`);
    return (await client.query(`SELECT pg_get_expr(relpartbound, oid) AS bound FROM pg_class WHERE relname = $1`, [name])).rows[0]?.['bound'];
  } finally {
    await client.end();
  }
}

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  await useZoneOtherThanUtc(database);
  expect((await migratePlain(database)).code).toBe(0);
  return database;
}

function monthStart(offset: number): string {
  const now = new Date();
  const month = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1));
  return month.toISOString().slice(0, 10);
}

describe('audit_create_partition', () => {
  it('refuses a date that is not the first of a month, and a month more than six months ahead, and makes nothing', async () => {
    const database = await migrated();
    const before = await partitionsOf(database);
    const secondDay = monthStart(1).replace(/01$/u, '02');
    expect(await attempt(database.appUrl, `SELECT audit_create_partition('${secondDay}')`)).toContain('first day of a month');
    expect(await attempt(database.appUrl, `SELECT audit_create_partition('${monthStart(7)}')`)).toContain('six months ahead');
    expect(await partitionsOf(database)).toEqual(before);
    const client = new pg.Client({ connectionString: database.appUrl });
    await client.connect();
    try {
      await expect(client.query(`SELECT audit_create_partition('${monthStart(7)}')`)).rejects.toMatchObject({ code: '22023' });
      await expect(client.query(`SELECT audit_create_partition('${secondDay}')`)).rejects.toMatchObject({ code: '22023' });
    } finally {
      await client.end();
    }
  });

  it('makes the partition of a month up to six months ahead with UTC bounds, and changes nothing for a month that has one', async () => {
    const database = await migrated();
    const target = monthStart(6);
    expect(await attempt(database.appUrl, `SELECT audit_create_partition('${target}')`)).toBe('allowed');
    const name = `audit_events_y${target.slice(0, 4)}m${target.slice(5, 7)}`;
    expect(await partitionsOf(database)).toContain(name);
    const after = new Date(Date.UTC(Number(target.slice(0, 4)), Number(target.slice(5, 7)), 1)).toISOString().slice(0, 10);
    expect(await bounds(database, name)).toBe(`FOR VALUES FROM ('${target} 00:00:00+00') TO ('${after} 00:00:00+00')`);
    const before = await partitionsOf(database);
    expect(await attempt(database.appUrl, `SELECT audit_create_partition('${target}')`)).toBe('allowed');
    expect(await partitionsOf(database)).toEqual(before);
  });

  it('is run by the application role and the owner and by no other login', async () => {
    const database = await migrated();
    const other = new pg.Client({ connectionString: database.adminUrl });
    await other.connect();
    try {
      const role = `stranger_${Math.random().toString(36).slice(2, 8)}`;
      await other.query(`CREATE ROLE ${role} LOGIN PASSWORD 'stranger'`);
      const url = database.appUrl.replace(/\/\/[^:]+:[^@]+@/u, `//${role}:stranger@`);
      expect(await attempt(url, `SELECT audit_create_partition('${monthStart(1)}')`)).toContain('permission denied');
    } finally {
      await other.end();
    }
    expect(await attempt(database.ownerUrl, `SELECT audit_create_partition('${monthStart(1)}')`)).toBe('allowed');
  });
});

describe('the partitions of the task over the database', () => {
  it('leaves partitions for the current month and the next two, changes nothing on a second run, and gives a partition no direct write right', async () => {
    const database = await postgres.newDatabase();
    expect((await migratePlain(database)).code).toBe(0);
    const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
    try {
      const logger = createLogger({ write: () => undefined });
      await ensureAuditPartitions({ store, logger });
      const first = await partitionsOf(database);
      await ensureAuditPartitions({ store, logger });
      expect(await partitionsOf(database)).toEqual(first);
      for (const offset of [0, 1, 2]) {
        const month = monthStart(offset);
        expect(first).toContain(`audit_events_y${month.slice(0, 4)}m${month.slice(5, 7)}`);
      }
      const current = `audit_events_y${monthStart(0).slice(0, 4)}m${monthStart(0).slice(5, 7)}`;
      for (const statement of [`INSERT INTO ${current} (id, at, actor_id, actor_role, action, result, trace_id) VALUES (gen_random_uuid(), now(), gen_random_uuid(), 'investigator', 'x', 'success', 't')`, `UPDATE ${current} SET action = 'y'`, `DELETE FROM ${current}`, `TRUNCATE ${current}`]) {
        expect(await attempt(database.appUrl, statement), statement).toContain('permission denied');
      }
      expect(await attempt(database.appUrl, `SELECT count(*) FROM ${current}`)).toBe('allowed');
      expect(await attempt(database.appUrl, `SELECT audit_append(gen_random_uuid(), gen_random_uuid(), 'investigator', 'entity.load', 'success', NULL, NULL, NULL, NULL, 'tr-created', NULL)`)).toBe('allowed');
      expect(Number((await rows(database.ownerUrl, `SELECT count(*) AS n FROM ${current} WHERE trace_id = 'tr-created'`))[0]?.['n'])).toBe(1);
    } finally {
      await store.close();
    }
  });
});
