import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { attempt, removeFixtureFolders, rows } from '../testing/database.js';
import { eventDigest, foldersUpTo, migratePlain, seedEvents } from '../testing/audit-fixtures.js';
import { startPostgres, type TestDatabase, type TestPostgres } from '../testing/postgres.js';

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
  removeFixtureFolders();
});

const WRITES = (relation: string) => [
  `INSERT INTO ${relation} (id, at, actor_id, actor_role, action, result, trace_id) VALUES (gen_random_uuid(), now(), gen_random_uuid(), 'investigator', 'x', 'success', 't')`,
  `UPDATE ${relation} SET action = 'y'`,
  `DELETE FROM ${relation}`,
  `TRUNCATE ${relation}`,
];
const APPEND = `SELECT public.audit_append(gen_random_uuid(), gen_random_uuid(), 'investigator', 'entity.load', 'success', NULL, NULL, NULL, NULL, 'tr-append', NULL)`;

async function migrated(): Promise<TestDatabase> {
  const database = await postgres.newDatabase();
  expect((await migratePlain(database)).code).toBe(0);
  return database;
}

describe('the audit table once direct writes are closed', () => {
  it('refuses the application role every write on the table and on each of its partitions, and lets it append through the function', async () => {
    const database = await migrated();
    await rows(database.ownerUrl, `SELECT audit_partition_ensure(date '2031-01-01')`);
    const partitions = (await rows(database.ownerUrl, `SELECT inhrelid::regclass::text AS name FROM pg_inherits WHERE inhparent = 'audit_events'::regclass`)).map((row) => String(row['name']));
    expect(partitions.length).toBeGreaterThanOrEqual(4);
    for (const relation of ['audit_events', ...partitions]) {
      for (const statement of WRITES(relation)) expect(await attempt(database.appUrl, statement), statement).toContain('permission denied');
      expect(await attempt(database.appUrl, `SELECT count(*) FROM ${relation}`)).toBe('allowed');
    }
    expect(await attempt(database.appUrl, APPEND)).toBe('allowed');
    expect(Number((await rows(database.ownerUrl, `SELECT count(*) AS n FROM audit_events WHERE trace_id = 'tr-append'`))[0]?.['n'])).toBe(1);
  });

  it('keeps the rows of a database that held events before the right was taken', async () => {
    const database = await postgres.newDatabase();
    expect((await migratePlain(database, foldersUpTo('0036'))).code).toBe(0);
    const at = new Date().toISOString();
    await seedEvents(database, [{ at }, { at, action: 'graph.expand' }, { at, actorRole: null }]);
    expect(await attempt(database.appUrl, WRITES('audit_events')[0] ?? '')).toBe('allowed');
    const digest = await eventDigest(database);
    expect((await migratePlain(database)).code).toBe(0);
    expect(await attempt(database.appUrl, WRITES('audit_events')[0] ?? '')).toContain('permission denied');
    expect(await eventDigest(database)).toEqual(digest);
  });

  it('lets the owner insert, as a migration or a repair does', async () => {
    const database = await migrated();
    expect(await attempt(database.ownerUrl, WRITES('audit_events')[0] ?? '')).toBe('allowed');
  });
});
