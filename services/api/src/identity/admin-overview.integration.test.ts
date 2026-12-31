import { adminOverviewResponseSchema, type AdminOverviewResponse } from '@neburyx/contracts';
import pg from 'pg';
import { describe, expect, it } from 'vitest';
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

    expect(await read(site, admin)).toEqual({ users: { total: 4, active: 2 } });
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [admin.userId]);
    expect(await read(site, admin)).toEqual({ users: { total: 4, active: 2 } });
    expect(await recorded(site)).toEqual([{ result: 'success', source_id: null, detail: null }, { result: 'success', source_id: null, detail: null }]);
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
