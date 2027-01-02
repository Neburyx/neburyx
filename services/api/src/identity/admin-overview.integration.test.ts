import { SYSTEM_ACTOR_ID, adminOverviewResponseSchema, type AdminOverviewResponse } from '@neburyx/contracts';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
import { countTrail, listTrailEvents, listTrailMonths } from '../db/audit-view-repository.js';
import { READ_ACTIONS } from '../overview/read-actions.js';
import { MODES, useInstallations, type Session } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
type Site = Awaited<ReturnType<typeof install>>;

const page = { method: 'GET', url: '/v1/admin/overview' } as const;

async function administrator(site: Site): Promise<Session> {
  const session = await site.signIn(site.people.first);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [session.userId]);
  return session;
}

async function read(site: Site, session: Session): Promise<AdminOverviewResponse> {
  const answer = await site.call(session, page);
  expect(answer.statusCode, answer.body).toBe(200);
  expect(answer.headers['cache-control']).toBe('no-store');
  return adminOverviewResponseSchema.parse(answer.json());
}

const recorded = (site: Site) => site.sql("SELECT result, source_id, detail FROM audit_events WHERE action = 'admin.overview.read'");

describe('the overview of the console', () => {
  it.each(MODES)('counts the accounts of %s and those active in the last 30 days, for an Administrator with a grant or with none', async (mode) => {
    const site = await install(mode);
    const admin = await administrator(site);
    const own = String((await site.sql('SELECT issuer FROM users WHERE id = $1', [admin.userId]))[0]?.['issuer']);
    const add = (n: number, issuer: string, seen: string) =>
      site.sql(`INSERT INTO users (id, issuer, subject, display_name, role, last_active_at) VALUES ($1, $2, $3, 'Counted', 'viewer', ${seen})`, [`0192f000-0000-7000-8000-00000000040${n}`, issuer, `overview-${n}`]);
    await add(1, own, "now() - interval '30 days' + interval '1 minute'");
    await add(2, own, "now() - interval '30 days' - interval '1 minute'");
    await add(3, own, 'NULL');
    await add(4, 'https://another-provider.example', 'now()');

    expect((await read(site, admin)).users).toEqual({ total: 4, active: 2 });
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [admin.userId]);
    expect((await read(site, admin)).users).toEqual({ total: 4, active: 2 });
    expect(await recorded(site)).toEqual([{ result: 'success', source_id: null, detail: null }, { result: 'success', source_id: null, detail: null }]);
  });

  /** An event of a person, `at` an SQL expression. */
  const event = (site: Site, actor: string, at: string, action: string, result: string, source: string | null, trace: string) =>
    site.sql(`INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, source_id, trace_id) VALUES (gen_random_uuid(), ${at}, $1, 'investigator', $2, $3, $4, $5)`, [actor, action, result, source, trace]);

  const MIDNIGHT = "(date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')";

  /** A source the Administrator holds a grant for, with the partitions the earliest event needs. */
  async function trail() {
    const site = await install('user_based');
    const admin = await administrator(site);
    await site.sql("SELECT audit_create_partition(date_trunc('month', (now() - interval '2 days') AT TIME ZONE 'UTC')::date)");
    const source = String((await site.sql('SELECT source_id FROM source_grants WHERE user_id = $1', [admin.userId]))[0]?.['source_id']);
    return { site, admin, source };
  }

  it('counts as reads today the requests of people that read a source since midnight UTC, each once', async () => {
    const { site, admin, source } = await trail();
    const read$ = (at: string, action: string, result: string, trace: string, actor: string = admin.userId, of: string | null = source) => event(site, actor, at, action, result, of, trace);
    await read$(MIDNIGHT, 'entity.search', 'success', 'one');
    // the same request again: what one thing a person does writes twice counts once
    await read$(MIDNIGHT, 'entity.search_facets', 'partial', 'one');
    await read$('now()', 'graph.expand', 'success', 'two');
    await read$(`${MIDNIGHT} - interval '1 microsecond'`, 'graph.expand', 'success', 'yesterday');
    await read$('now()', 'graph.expand', 'success', 'system', SYSTEM_ACTOR_ID);
    await read$('now()', 'graph.expand', 'refused', 'refused');
    await read$('now()', 'source.schema_tokens', 'success', 'set-up');
    await read$('now()', 'graph.expand', 'success', 'ungranted', admin.userId, 'a-source-nobody-granted');
    expect((await read(site, admin)).readsToday).toBe(2);
    // the viewing of the overview is in none of its numbers
    expect((await read(site, admin)).readsToday).toBe(2);
  });

  it('counts the refusals of the last 24 hours as the Audit log lists them, and names the newest by role', async () => {
    const { site, admin, source } = await trail();
    expect((await read(site, admin)).denied).toEqual({ count: 0, last: null });
    await event(site, admin.userId, "now() - interval '23 hours 59 minutes'", 'export.create', 'denied', source, 'a');
    await event(site, admin.userId, "now() - interval '1 minute'", 'access.denied', 'denied', null, 'b');
    await event(site, admin.userId, "now() - interval '24 hours 1 minute'", 'export.create', 'denied', source, 'c');
    await event(site, admin.userId, 'now()', 'export.create', 'denied', 'a-source-nobody-granted', 'd');
    const { denied } = await read(site, admin);
    expect(denied).toEqual({ count: 2, last: { role: 'investigator', action: 'access.denied', at: expect.any(String) } });

    const from = new Date(Date.now() - 2 * 86_400_000).toISOString().slice(0, 10);
    const to = new Date().toISOString().slice(0, 10);
    const listed = (await site.call(admin, { method: 'GET', url: `/v1/admin/audit?result=denied&from=${from}&to=${to}` })).json().items as { at: string }[];
    expect(listed.filter((item) => Date.parse(item.at) >= Date.now() - 86_400_000)).toHaveLength(2);
  });

  it('lists the three newest changes the Administrator may see, the next one taking the place of one left out', async () => {
    const { site, admin, source } = await trail();
    // after what setting the installation up wrote itself
    await event(site, admin.userId, "now() + interval '59 seconds'", 'admin.limits.update', 'success', 'a-source-nobody-granted', 'a');
    await event(site, admin.userId, "now() + interval '58 seconds'", 'admin.limits.update', 'success', source, 'b');
    await event(site, admin.userId, "now() + interval '57 seconds'", 'admin.limits.update', 'denied', source, 'c');
    await event(site, admin.userId, "now() + interval '56 seconds'", 'entity.search', 'success', source, 'd');
    await event(site, admin.userId, "now() + interval '55 seconds'", 'user.disable', 'success', null, 'e');
    await event(site, admin.userId, "now() + interval '54 seconds'", 'user.enable', 'success', null, 'f');
    await event(site, admin.userId, "now() + interval '53 seconds'", 'user.invite', 'success', null, 'g');
    const { recentChanges } = await read(site, admin);
    expect(recentChanges?.map((item) => [item.action, item.source?.id ?? null])).toEqual([['admin.limits.update', source], ['user.disable', null], ['user.enable', null]]);
    expect(recentChanges?.[0]?.actor.id).toBe(admin.userId);
  });

  const signIn = (site: Site, actor: string, at: string, result: string, action = 'auth.break_glass.signin') =>
    site.sql(`INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, trace_id, detail) VALUES (gen_random_uuid(), ${at}, $1, 'administrator', $2, $3, 'emergency', '{"clientAddress":"192.0.2.7"}')`, [actor, action, result]);

  it('gives the newest successful emergency sign-in of the whole history and every month that holds one', async () => {
    const { site, admin } = await trail();
    expect((await read(site, admin)).emergencySignIns).toEqual({ newest: null, months: [] });
    // a month with only a refusal and an alert is not offered
    await site.sql("SELECT audit_create_partition(date_trunc('month', (now() - interval '40 days') AT TIME ZONE 'UTC')::date)");
    await signIn(site, admin.userId, "now() - interval '40 days'", 'refused');
    await signIn(site, admin.userId, "now() - interval '40 days'", 'success', 'auth.break_glass.alert');
    expect((await read(site, admin)).emergencySignIns).toEqual({ newest: null, months: [] });
    await signIn(site, admin.userId, "now() - interval '2 days'", 'success');
    expect((await read(site, admin)).emergencySignIns).toEqual({ newest: { at: expect.any(String), clientAddress: '192.0.2.7' }, months: [] });
    for (const age of ['40 days', '100 days']) {
      await site.sql(`SELECT audit_create_partition(date_trunc('month', (now() - interval '${age}') AT TIME ZONE 'UTC')::date)`);
      await signIn(site, admin.userId, `now() - interval '${age}'`, 'success');
    }
    const month = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 7);
    const { emergencySignIns } = await read(site, admin);
    expect(emergencySignIns?.months).toEqual([...new Set([month(2), month(40), month(100)])]);
    expect(Date.now() - Date.parse(emergencySignIns?.newest?.at ?? '')).toBeLessThan(3 * 86_400_000);
  });

  it('reads the trail through an index on a long trail', async () => {
    const { site, admin, source } = await trail();
    // a fixed time late in a past month: the events fill that month back from it, whatever day the test runs on
    const anchor = new Date('2026-06-25T00:00:00Z');
    const long = 'audit_events_y2026m06';
    await site.sql("SELECT audit_create_partition('2026-06-01')");
    await site.sql(
      `INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, source_id, trace_id)
       SELECT gen_random_uuid(), $3::timestamptz - n * interval '20 seconds', $1, 'investigator', 'graph.expand', 'denied', $2, n::text FROM generate_series(1, 100000) n`,
      [admin.userId, source, anchor.toISOString()],
    );
    await site.sql('ANALYZE audit_events');
    const pool = new pg.Pool({ connectionString: site.database.ownerUrl, max: 1 });
    const plans: string[] = [];
    const explaining = {
      connect: async () => {
        const client = await pool.connect();
        const query = async (text: string, values?: unknown[]) => {
          if (!/^\s*SELECT (count|to_char|e\.id)\b/.test(text)) return client.query(text, values);
          plans.push(JSON.stringify((await client.query(`EXPLAIN (FORMAT JSON) ${text}`, values)).rows));
          return { rows: [{ events: 0, requests: 0 }] };
        };
        return { query, release: (failed?: Error) => client.release(failed) };
      },
    } as unknown as pg.Pool;
    const range = { sourceIds: [source], restrictedSourceIds: [], keptRefusals: [], checkedActions: [], checkedOnEveryResult: [], sourcelessActions: [], since: new Date(anchor.getTime() - 86_400_000).toISOString(), before: anchor.toISOString(), timeoutMs: 5_000 };
    try {
      await countTrail(explaining, { ...range, actions: READ_ACTIONS, results: ['success', 'partial'] });
      await countTrail(explaining, { ...range, results: ['denied'] });
      await listTrailMonths(explaining, { ...range, since: new Date(0).toISOString(), actions: ['auth.break_glass.signin'], results: ['success'] });
      await listTrailEvents(explaining, { ...range, result: 'denied', after: undefined, limit: 1 });
      await listTrailEvents(explaining, { ...range, actions: ['admin.limits.update'], result: 'success', after: undefined, limit: 3 });
    } finally {
      await pool.end();
    }
    expect(plans).toHaveLength(5);
    // an empty month is read as it is; a month that holds the trail is read through an index
    expect(await site.sql('SELECT tableoid::regclass::text AS name FROM audit_events GROUP BY 1 HAVING count(*) > 1000')).toEqual([{ name: long }]);
    for (const plan of plans) {
      expect(plan).toContain(`"Relation Name":"${long}"`);
      expect(plan).toMatch(/Index (Only )?Scan/);
      expect(plan).not.toMatch(new RegExp(`"Node Type":"Seq Scan"[^{}]*"Relation Name":"${long}"`));
    }
  });

  it.each(MODES)('is refused, with its event, to everyone but an Administrator, in %s', async (mode) => {
    const site = await install(mode);
    expect((await site.call(undefined, page)).statusCode).toBe(401);
    const person = await site.signIn(site.people.first);
    for (const role of ['viewer', 'investigator', null]) {
      await site.sql('UPDATE users SET role = $2 WHERE id = $1', [person.userId, role]);
      const denied = await site.call(person, page);
      expect(denied.statusCode, String(role)).toBe(403);
      expect(denied.body).not.toContain('users');
    }
    expect(await site.sql("SELECT 1 FROM audit_events WHERE action = 'access.denied' AND actor_id = $1", [person.userId])).toHaveLength(3);
    expect(await recorded(site)).toEqual([]);
  });

  it.each([
    ['the role is taken away', "UPDATE users SET role = 'viewer' WHERE id = $1"],
    ['a grant is taken away', 'DELETE FROM source_grants WHERE user_id = $1'],
  ])('releases nothing when %s while the request runs', async (_name, change) => {
    const site = await install('user_based');
    const admin = await administrator(site);
    const holder = new pg.Client({ connectionString: site.database.ownerUrl });
    await holder.connect();
    try {
      // the parts are read and the event waits to be stored, so the change lands between the reading and the answer
      await holder.query('BEGIN');
      await holder.query('LOCK TABLE audit_events IN EXCLUSIVE MODE');
      const pending = site.call(admin, page);
      await expect.poll(async () => (await site.sql("SELECT COUNT(*)::integer AS n FROM pg_locks WHERE NOT granted AND relation = 'audit_events'::regclass"))[0]?.['n'], { timeout: 4_000 }).toBe(1);
      await site.sql(change, [admin.userId]);
      await holder.query('COMMIT');
      const answer = await pending;
      expect(answer.statusCode, answer.body).toBe(409);
      expect(answer.body).not.toContain('total');
    } finally {
      await holder.end();
    }
  });

  it('is refused when its event cannot be written', async () => {
    const site = await install('user_based');
    const admin = await administrator(site);
    await site.sql("CREATE FUNCTION test_refuse() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.action = 'admin.overview.read' THEN RAISE EXCEPTION 'refused by the test'; END IF; RETURN NEW; END $$");
    await site.sql('CREATE TRIGGER test_refuse BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION test_refuse()');
    const answer = await site.call(admin, page);
    expect([answer.statusCode, answer.json().error.code], answer.body).toEqual([503, 'AUDIT_UNAVAILABLE']);
    expect(answer.body).not.toContain('total');
  });
});
