import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { auditDetailSchema, retentionAuditDetailSchema } from '@neburyx/contracts';
import { z } from 'zod';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { migratePlain } from '../testing/audit-fixtures.js';
import { runCli } from '../testing/cli.js';
import { attempt, rows } from '../testing/database.js';
import { seededDatabase } from '../testing/pattern-events-rig.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';

const MIGRATION = fileURLToPath(new URL('../../migrations/0017-pattern-events.sql', import.meta.url));

let postgres: TestPostgres;

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await postgres.stop();
});

const INSERT = `INSERT INTO pattern_events (id, source_id, pattern_id, actor_id, action, pattern_version) VALUES ($1, $2, $3, $4, $5, $6)`;

describe('the pattern events table', () => {
  it('applies with the migration, and a second run has nothing to apply', async () => {
    const { database } = await seededDatabase(postgres);
    const again = await runCli(['migrate'], { DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole }).done;
    expect(again.code).toBe(0);
    expect(again.stdout).toContain('nothing to apply');
    const applied = await rows(database.ownerUrl, `SELECT name FROM kysely_migration WHERE name LIKE '0017%'`);
    expect(applied).toEqual([{ name: '0017-pattern-events' }]);
  });

  it('holds exactly the seven columns, none of them able to carry a definition or a value', async () => {
    const { database } = await seededDatabase(postgres);
    const columns = await rows(database.ownerUrl, `SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'pattern_events' ORDER BY ordinal_position`);
    expect(columns.map((column) => column['column_name'])).toEqual(['id', 'source_id', 'pattern_id', 'actor_id', 'action', 'pattern_version', 'created_at']);
    const types = columns.map((column) => String(column['data_type']));
    expect(types.filter((type) => ['json', 'jsonb', 'bytea', 'ARRAY'].includes(type))).toEqual([]);
    const text = columns.filter((column) => column['data_type'] === 'text').map((column) => column['column_name']);
    expect(text).toEqual(['source_id', 'action']);
    const checks = await rows(database.ownerUrl, `SELECT pg_get_constraintdef(oid) AS definition FROM pg_constraint WHERE conrelid = 'pattern_events'::regclass AND contype = 'c' AND conname = 'pattern_events_action_known'`);
    expect(String(checks[0]?.['definition'])).toContain("'saved'");
    const foreign = await rows(database.ownerUrl, `SELECT a.attname FROM pg_constraint c JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = ANY (c.conkey) WHERE c.conrelid = 'pattern_events'::regclass AND c.contype = 'f' ORDER BY 1`);
    expect(foreign.map((row) => row['attname'])).toEqual(['actor_id', 'source_id']);
  });

  it('refuses a row with an unlisted action, a version below 1, an unknown source or an unknown actor', async () => {
    const { database, sourceId, actorId } = await seededDatabase(postgres);
    const good = [randomUUID(), sourceId, randomUUID(), actorId, 'saved', 1] as const;
    expect(await attempt(database.appUrl, INSERT, good)).toBe('allowed');
    expect(await attempt(database.appUrl, INSERT, [randomUUID(), sourceId, randomUUID(), actorId, 'Saved', 1])).toContain('pattern_events_action_known');
    expect(await attempt(database.appUrl, INSERT, [randomUUID(), sourceId, randomUUID(), actorId, 'saved', 0])).toContain('pattern_events_version_positive');
    expect(await attempt(database.appUrl, INSERT, [randomUUID(), 'nowhere', randomUUID(), actorId, 'saved', 1])).toContain('foreign key');
    expect(await attempt(database.appUrl, INSERT, [randomUUID(), sourceId, randomUUID(), randomUUID(), 'saved', 1])).toContain('foreign key');
  });

  it('lets the application role insert and read, and refuses it, and the owner, any change or removal', async () => {
    const { database, sourceId, actorId } = await seededDatabase(postgres);
    const id = randomUUID();
    expect(await attempt(database.appUrl, INSERT, [id, sourceId, randomUUID(), actorId, 'saved', 1])).toBe('allowed');
    expect(await rows(database.appUrl, `SELECT id FROM pattern_events`)).toEqual([{ id }]);
    for (const statement of [`UPDATE pattern_events SET pattern_version = 2`, `DELETE FROM pattern_events`, `TRUNCATE pattern_events`]) {
      expect(await attempt(database.appUrl, statement)).toContain('permission denied');
      expect(await attempt(database.ownerUrl, statement)).toContain('pattern events are append-only');
    }
    expect(await rows(database.ownerUrl, `SELECT id, pattern_version FROM pattern_events`)).toEqual([{ id, pattern_version: 1 }]);
  });

  it('carries a rollback note in the migration', () => {
    const text = readFileSync(MIGRATION, 'utf8');
    expect(text).toContain('Rollback note');
    expect(text).toContain('forward-only');
  });
});

const DAY = 86_400_000;
const PURGE = 'SELECT public.audit_purge_pattern_events($1, $2, $3)::text AS removed';
const LARGEST_RETENTION = 2_147_483_647;
const MARK = 'INSERT INTO public.pattern_history_purges (transaction_id) VALUES (pg_current_xact_id())';

/** One row for each age in days, written by the application role. */
async function history(ages: readonly number[]) {
  const seeded = await seededDatabase(postgres);
  const ids: string[] = [];
  for (const age of ages) {
    const id = randomUUID();
    ids.push(id);
    await rows(seeded.database.appUrl, `INSERT INTO pattern_events (id, source_id, pattern_id, actor_id, action, pattern_version, created_at) VALUES ($1, $2, $3, $4, 'saved', 1, $5)`, [id, seeded.sourceId, randomUUID(), seeded.actorId, new Date(Date.now() - age * DAY).toISOString()]);
  }
  return { ...seeded, ids };
}

const purge = async (url: string, days: number): Promise<number> => Number((await rows(url, PURGE, [days, randomUUID(), 'purge']))[0]?.['removed']);
const left = async (url: string): Promise<readonly unknown[]> => (await rows(url, 'SELECT id, source_id, pattern_id, actor_id, action, pattern_version, created_at FROM pattern_events ORDER BY created_at')).map((row) => row['id']);
const eventsOf = (detail: unknown): number => {
  return z.object({ retention: retentionAuditDetailSchema }).parse(detail).retention.events;
};
const events = (url: string) => rows(url, `SELECT actor_role, result, source_id, detail FROM audit_events WHERE action = 'audit.pattern_events.purge'`);

describe('the removal of pattern history at the retention', () => {
  it('removes the expired rows, leaves every other row as it was, and records their number once', async () => {
    const { database, ids } = await history([400, 366, 364, 100, 0]);
    const before = await rows(database.ownerUrl, 'SELECT * FROM pattern_events WHERE id = ANY ($1::uuid[]) ORDER BY created_at', [ids.slice(2)]);
    expect(await purge(database.appUrl, 365)).toBe(2);
    expect(await rows(database.ownerUrl, 'SELECT * FROM pattern_events ORDER BY created_at')).toEqual(before);
    expect(await events(database.ownerUrl)).toEqual([{ actor_role: 'system', result: 'success', source_id: null, detail: { retention: { events: 2 } } }]);
    const [stored] = await events(database.ownerUrl);
    expect(auditDetailSchema.safeParse(stored?.['detail']).success).toBe(true);
    expect(await purge(database.appUrl, 365)).toBe(0);
    expect(await events(database.ownerUrl)).toHaveLength(1);
  });

  it('never removes a row younger than 90 days, whatever retention it is given', async () => {
    const { database, ids } = await history([91, 89]);
    expect(await purge(database.appUrl, 1)).toBe(1);
    expect(await left(database.ownerUrl)).toEqual([ids[1]]);
  });

  it('removes nothing and raises nothing for the largest retention', async () => {
    const { database, ids } = await history([4000]);
    expect(await purge(database.appUrl, LARGEST_RETENTION)).toBe(0);
    expect(await left(database.ownerUrl)).toEqual(ids);
    expect(await events(database.ownerUrl)).toEqual([]);
  });

  it('removes each row once when two runs go at the same moment', async () => {
    const { database } = await history(Array.from({ length: 60 }, (_unused, index) => 100 + index));
    const removed = await Promise.all([purge(database.appUrl, 90), purge(database.appUrl, 90)]);
    expect(removed[0] + removed[1]).toBe(60);
    const written = await events(database.ownerUrl);
    expect(written).toHaveLength(removed.filter((count) => count > 0).length);
    expect(written.reduce((sum, event) => sum + eventsOf(event['detail']), 0)).toBe(60);
  });

  it('removes nothing when its event cannot be written', async () => {
    const { database, ids } = await history([200]);
    await rows(database.ownerUrl, `CREATE FUNCTION refuse_events() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'no events'; END $$`);
    await rows(database.ownerUrl, `CREATE TRIGGER refuse_events BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_events()`);
    expect(await attempt(database.appUrl, PURGE, [90, randomUUID(), 'purge'])).toContain('no events');
    expect(await left(database.ownerUrl)).toEqual(ids);
  });

  it('is a function with a pinned search path that only the application role may execute, and that refuses the owner of the table', async () => {
    const { database, ids } = await history([200]);
    const signature = 'public.audit_purge_pattern_events(integer, uuid, text)';
    const [found] = await rows(database.ownerUrl, 'SELECT prosecdef, proconfig FROM pg_proc WHERE oid = to_regprocedure($1)', [signature]);
    expect(found).toEqual({ prosecdef: true, proconfig: ['search_path=pg_catalog, pg_temp'] });
    const holders = await rows(database.ownerUrl, `SELECT coalesce(pg_get_userbyid(a.grantee), 'PUBLIC') AS holder FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) AS a WHERE p.oid = to_regprocedure($1) AND a.grantee <> p.proowner`, [signature]);
    expect(holders).toEqual([{ holder: database.appRole }]);
    expect(await attempt(database.ownerUrl, PURGE, [90, randomUUID(), 'purge'])).toContain('belongs to its owner role');
    expect(await left(database.ownerUrl)).toEqual(ids);
  });

  it('cuts at the age, to the minute, by the clock of the database', async () => {
    const { database, sourceId, actorId } = await seededDatabase(postgres);
    const [kept, gone] = [randomUUID(), randomUUID()];
    for (const [id, age] of [[kept, '90 days - 1 minute'], [gone, '90 days']] as const) {
      await rows(database.appUrl, `INSERT INTO pattern_events (id, source_id, pattern_id, actor_id, action, pattern_version, created_at) VALUES ($1, $2, $3, $4, 'saved', 1, clock_timestamp() - ($5::text)::interval)`, [id, sourceId, randomUUID(), actorId, age]);
    }
    expect(await purge(database.appUrl, 90)).toBe(1);
    expect(await left(database.ownerUrl)).toEqual([kept]);
  });

  it('is the only way the trigger lets a row go, and only for a row of 90 days', async () => {
    const { database, ids } = await history([200, 10]);
    // another function of the owner, which has the owner's rights and not the purge's mark
    await rows(database.ownerUrl, `CREATE FUNCTION public.other_removal(row_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ DELETE FROM public.pattern_events WHERE id = row_id $$`);
    // and one that writes the mark, for a row that is too young
    await rows(database.ownerUrl, `CREATE FUNCTION public.marked_removal(row_id uuid) RETURNS void LANGUAGE plpgsql SECURITY DEFINER AS $$ BEGIN ${MARK}; DELETE FROM public.pattern_events WHERE id = row_id; END $$`);
    expect(await attempt(database.appUrl, 'SELECT public.other_removal($1)', [ids[0]])).toContain('pattern events are append-only');
    expect(await attempt(database.appUrl, 'SELECT public.marked_removal($1)', [ids[1]])).toContain('pattern events are append-only');
    expect(await attempt(database.ownerUrl, `${MARK}; DELETE FROM pattern_events`)).toContain('pattern events are append-only');
    expect(await left(database.ownerUrl)).toEqual(ids);
  });

  it('takes its mark from nobody but the owner, so the application cannot say that a delete is the purge\'s', async () => {
    const { database, ids } = await history([200]);
    await rows(database.ownerUrl, `CREATE FUNCTION public.other_removal(row_id uuid) RETURNS void LANGUAGE sql SECURITY DEFINER AS $$ DELETE FROM public.pattern_events WHERE id = row_id $$`);
    for (const statement of [MARK, 'SELECT * FROM public.pattern_history_purges', 'DELETE FROM public.pattern_history_purges', 'TRUNCATE public.pattern_history_purges']) {
      expect(await attempt(database.appUrl, statement), statement).toContain('permission denied');
    }
    expect(await attempt(database.appUrl, `SELECT set_config('neburyx.pattern_history_purge', 'on', false); SELECT public.other_removal('${ids[0]}')`)).toContain('pattern events are append-only');
    expect(await left(database.ownerUrl)).toEqual(ids);
    expect(await purge(database.appUrl, 90)).toBe(1);
    expect(await rows(database.ownerUrl, 'SELECT 1 FROM public.pattern_history_purges')).toEqual([]);
  });

  it('takes no write of its mark from the public either, where the owner grants new tables to everyone', async () => {
    const database = await postgres.newDatabase();
    await rows(database.ownerUrl, 'ALTER DEFAULT PRIVILEGES GRANT ALL ON TABLES TO PUBLIC');
    expect((await migratePlain(database)).code).toBe(0);
    for (const statement of [MARK, 'DELETE FROM public.pattern_history_purges']) {
      expect(await attempt(database.appUrl, statement), statement).toContain('permission denied');
    }
  });

  it('refuses a login that belongs to the role of the owner, as it refuses the owner', async () => {
    const { database, ids } = await history([200]);
    const member = `member_${randomUUID().replaceAll('-', '')}`;
    await rows(database.adminUrl, `CREATE ROLE ${member} LOGIN PASSWORD 'member-password' IN ROLE "${new URL(database.ownerUrl).username}"`);
    const url = new URL(database.appUrl);
    url.username = member;
    url.password = 'member-password';
    expect(await attempt(url.href, PURGE, [90, randomUUID(), 'purge'])).toContain('belongs to its owner role');
    expect(await attempt(url.href, 'DELETE FROM public.pattern_events')).toContain('pattern events are append-only');
    expect(await left(database.ownerUrl)).toEqual(ids);
  });
});
