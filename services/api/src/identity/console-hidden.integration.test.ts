import { describe, expect, it } from 'vitest';
import { MODES, useInstallations, type Installation, type Mode, type Session } from '../testing/installation.js';
import { baseSource } from '../testing/mapping.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

/** The source the Administrator holds no grant on. It is configured in one of the two installations only. */
const VAULT = baseSource({
  id: 'vault',
  entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }, { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' }],
  relationships: [{ type: 'LINKS', from: 'widget', to: 'gizmo' }],
  budgets: { requests_per_minute: 100_000 },
});

const UNKNOWN = '00000000-0000-4000-8000-000000000000';

const setRole = (site: Installation, userId: string, role: string) => site.sql('UPDATE users SET role = $2 WHERE id = $1', [userId, role]);

const investigate = (site: Installation, session: Session, sourceId: string) =>
  site.call(session, { method: 'POST', url: '/v1/investigations', payload: { sourceId, entity: { sourceId, entityType: 'widget', stableId: 'W-1' } } });

/** What two installations cannot share: identifiers, times, trace IDs and the sealed text of a cursor and of an oversight view's access. Whether there is a cursor stays. */
function comparable(body: string): string {
  return body
    .replaceAll(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g, '<id>')
    .replaceAll(/\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z/g, '<at>')
    .replaceAll(/\d{8}T\d{6}Z/g, '<at>')
    .replaceAll(/"(traceId|nextCursor)":"[^"]*"/g, '"$1":"<$1>"')
    .replaceAll(/"access":"[A-Za-z0-9_-]{20,}"/g, '"access":"<access>"');
}

/**
 * An installation with an Administrator and another person who has an investigation on the source both may read. With `hidden`, there is a second source too, which the
 * other person works on, is refused on and sets a limit of, and whose grant the Administrator held and lost.
 */
async function furnished(mode: Mode, hidden: boolean) {
  const site = await install(mode, { ...(hidden ? { moreSources: [VAULT] } : {}) });
  const admin = await site.signIn(site.people.first);
  const other = await site.signIn(site.people.second);
  await setRole(site, admin.userId, 'administrator');
  await setRole(site, other.userId, 'investigator');
  await site.sql("DELETE FROM source_grants WHERE user_id = $1 AND source_id = 'vault'", [admin.userId]);

  const theirs: Record<string, string> = {};
  const work = async (sourceId: string) => {
    const saved = await investigate(site, other, sourceId);
    expect(saved.statusCode, saved.body).toBe(201);
    theirs[sourceId] = (saved.json() as { investigation: { id: string } }).investigation.id;
  };
  // hidden work before, between and after the work that shows, so that it would move a page boundary
  if (hidden) await work('vault');
  await work('demo');
  // their role moves in both installations, and with it their account's version; only one has anything to be refused on or to limit
  await setRole(site, other.userId, 'viewer');
  if (hidden) {
    const refused = await investigate(site, other, 'vault');
    expect(refused.statusCode, refused.body).toBe(403);
    await setRole(site, other.userId, 'administrator');
    const limited = await site.call(other, { method: 'PUT', url: '/v1/admin/policies/limits', payload: { sourceId: 'vault', limits: { maxHops: 2 }, expectedVersion: 0 } });
    expect(limited.statusCode, limited.body).toBe(200);
  } else await setRole(site, other.userId, 'administrator');
  await setRole(site, other.userId, 'investigator');
  await work('demo');
  if (hidden) await work('vault');
  // a team of the deployment's own kind, which opens nothing: the other person is in it
  const teamId = '0192f000-0000-7000-8000-0000000000c1';
  await site.sql(
    "INSERT INTO teams (id, origin, external_group_id, name, name_key, created_at) VALUES ($1, $2, $3, 'Claims review', $4, now())",
    mode === 'sso' ? [teamId, 'sso', 'console-group', null] : [teamId, 'local', null, 'claims review'],
  );
  await site.sql('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [teamId, other.userId]);
  return { site, admin, other, theirs, teamId };
}

type Furnished = Awaited<ReturnType<typeof furnished>>;

async function read({ site, admin }: Furnished, url: string, status = 200): Promise<string> {
  const answer = await site.call(admin, { method: 'GET', url });
  expect(answer.statusCode, `${url}: ${answer.body}`).toBe(status);
  return comparable(answer.body);
}

/** Every page of a list, each as it was answered. */
async function pages(at: Furnished, url: string): Promise<string[]> {
  const found: string[] = [];
  let cursor: string | null = null;
  do {
    const answer = await at.site.call(at.admin, { method: 'GET', url: cursor === null ? url : `${url}&cursor=${encodeURIComponent(cursor)}` });
    expect(answer.statusCode, `${url}: ${answer.body}`).toBe(200);
    found.push(comparable(answer.body));
    cursor = (answer.json() as { nextCursor: string | null }).nextCursor;
  } while (cursor !== null && found.length < 50);
  expect(cursor, url).toBeNull();
  return found;
}

/** The audit log exported as a file: the record of the export and the file itself. */
async function exported({ site, admin }: Furnished, today: string, key = 'console-hidden-export'): Promise<{ readonly record: string; readonly file: string }> {
  const made = await site.call(admin, { method: 'POST', url: '/v1/admin/audit/exports', payload: { from: today, to: today }, headers: { 'idempotency-key': key } });
  expect(made.statusCode, made.body).toBe(201);
  const { id } = made.json() as { id: string };
  const record = await site.call(admin, { method: 'GET', url: `/v1/exports/${id}` });
  const file = await site.call(admin, { method: 'GET', url: `/v1/exports/${id}/download` });
  expect([record.statusCode, file.statusCode]).toEqual([200, 200]);
  return { record: comparable(record.body), file: comparable(file.body) };
}

/** Every read of the console that names a source or an investigation, in one order. Each read is recorded, so a later one lists the earlier ones. */
async function everyRead(at: Furnished, mode: Mode) {
  const today = new Date().toISOString().slice(0, 10);
  // one a page, so that a hidden one lying between two would move a boundary
  const oversight = await pages(at, '/v1/investigations?oversight=true&limit=1');
  const opened = await read(at, `/v1/investigations/${at.theirs['demo']}/oversight`);
  const overview = await read(at, '/v1/admin/overview');
  const sources = await pages(at, '/v1/admin/sources?');
  const users = await pages(at, '/v1/admin/users?');
  const invites = mode === 'user_based' ? await pages(at, '/v1/admin/invites?') : [];
  const limits = await read(at, '/v1/admin/policies/limits?sourceId=demo');
  const aiData = await read(at, '/v1/admin/ai-data');
  const settings = await read(at, '/v1/admin/settings');
  const audit = await pages(at, `/v1/admin/audit?from=${today}&to=${today}&limit=3`);
  const file = await exported(at, today);
  // the filters that could name what is hidden: the refusals, and the hidden source asked for by name
  const denied = await pages(at, `/v1/admin/audit?from=${today}&to=${today}&result=denied&limit=3`);
  const filtered = await pages(at, '/v1/investigations?oversight=true&source=vault&limit=1');
  const teams = await pages(at, '/v1/admin/teams?');
  const members = await read(at, `/v1/admin/teams/${at.teamId}/members`);
  return { oversight, opened, overview, sources, users, invites, limits, aiData, settings, audit, denied, filtered, file, teams, members };
}

/** The other person's account is disabled and their investigations moved to the Administrator: what that answers, and what the console shows of them afterwards. */
async function transferred(at: Furnished, mode: Mode) {
  const { site, admin, other } = at;
  await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [other.userId]);
  const [account] = await site.sql('SELECT account_version FROM users WHERE id = $1', [other.userId]);
  const moved = await site.call(admin, { method: 'POST', url: `/v1/admin/users/${other.userId}/transfer-investigations`, payload: { toUserId: admin.userId, expectedVersion: Number(account?.['account_version']) } });
  // accounts are the provider's under single sign-on
  expect(moved.statusCode, moved.body).toBe(mode === 'sso' ? 404 : 200);
  const today = new Date().toISOString().slice(0, 10);
  return {
    answer: comparable(moved.body),
    oversight: await pages(at, '/v1/investigations?oversight=true&limit=1'),
    users: await pages(at, '/v1/admin/users?'),
    audit: await pages(at, `/v1/admin/audit?from=${today}&to=${today}&action=investigation.transfer`),
  };
}

describe('the console beside a source and investigations the Administrator may not read', () => {
  it.each(MODES)('gives the counts, filters, cursors and rows of an installation without them, in %s', async (mode) => {
    const beside = await furnished(mode, true);
    const without = await furnished(mode, false);

    const answers = await everyRead(beside, mode);
    expect(answers.oversight.length, 'everyone’s work has more than one page').toBeGreaterThan(1);
    const expected = await everyRead(without, mode);
    const seen = (all: typeof answers) => all.audit.flatMap((page) => (JSON.parse(page) as { items: { action: string; actor: { name: string }; source: { id: string } | null }[] }).items.map((e) => `${e.actor.name} ${e.action} ${e.source?.id ?? '-'}`));
    expect(seen(answers)).toEqual(seen(expected));
    expect(answers).toEqual(expected);
    expect(answers.audit.length, 'the audit log has more than one page').toBeGreaterThan(1);
    expect(JSON.stringify(answers)).not.toContain('vault');

    const after = await transferred(beside, mode);
    const expectedAfter = await transferred(without, mode);
    if (mode === 'user_based') expect(after.audit.join(''), 'the moves the Administrator may read are listed').toContain('investigation.transfer');
    expect(after).toEqual(expectedAfter);
    expect(JSON.stringify(after)).not.toContain('vault');

    // asked last, since a refusal of a configured source is recorded under its name and of another under none
    expect(await read(beside, `/v1/investigations/${beside.theirs['vault']}/oversight`, 404)).toBe(await read(without, `/v1/investigations/${UNKNOWN}/oversight`, 404));
    expect(await read(beside, '/v1/admin/policies/limits?sourceId=vault', 404)).toBe(await read(without, '/v1/admin/policies/limits?sourceId=vault', 404));

    // with the grant back the same reads show the hidden things, so the comparison above is one that can fail
    await beside.site.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'vault', $1)", [beside.admin.userId]);
    const today = new Date().toISOString().slice(0, 10);
    for (const url of ['/v1/investigations?oversight=true', '/v1/investigations?oversight=true&source=vault', '/v1/admin/overview', '/v1/admin/sources', '/v1/admin/users']) {
      expect(await read(beside, url), url).toContain('vault');
    }
    for (const filter of ['', '&result=denied']) {
      expect((await pages(beside, `/v1/admin/audit?from=${today}&to=${today}&limit=100${filter}`)).join(''), filter).toContain('vault');
    }
    expect((await exported(beside, today, 'console-hidden-afterwards')).file).toContain('vault');
  });
});
