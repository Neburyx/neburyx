import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { LightMyRequestResponse } from 'fastify';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { CONSOLE_OPERATIONS, type ConsoleOperation, type ConsoleTargets } from '../testing/console-inventory.js';
import { held } from '../testing/held-row.js';
import { MODES, useInstallations, type Installation, type Mode, type Session } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

// the case summary can be turned on only where it has a key for its tokens
const keys = mkdtempSync(join(tmpdir(), 'nbx-console-'));
const tokenKey = join(keys, 'token.key');
writeFileSync(tokenKey, randomBytes(32).toString('hex'), { mode: 0o600 });
afterAll(() => rmSync(keys, { recursive: true, force: true }));

/** Nothing listens at the model's address, so the connection test of these installations reaches none. */
const CONFIGURED = { modelUrl: 'http://127.0.0.1:9', env: { NEBURYX_SUMMARY_TOKEN_KEY_FILE: tokenKey } } as const;

/** The synthetic entity the investigation is opened on. */
const ANCHOR = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };

/** Every key of the two answers a person without the console is still given: none says how the installation is run. */
const ME_KEYS = ['capabilities', 'edition', 'identityMode', 'principal', 'sources'];
const principalKeys = (mode: Mode): string[] => ['displayName', 'id', ...(mode === 'user_based' ? ['localAccount'] : []), 'role'];
const SOURCE_KEYS = ['alias', 'demoCase', 'id', 'lastTest', 'lastTestAt', 'mappingSummary', 'maxHops', 'readOnly', 'state', 'stateReason', 'synthetic', 'timeoutMs'];

const setRole = (site: Installation, userId: string, role: string) => site.sql('UPDATE users SET role = $2 WHERE id = $1', [userId, role]);
/** The tables as they are, but for the time each account was last active, which any request of theirs moves. */
function withoutActivity(tables: ReadonlyMap<string, string>): ReadonlyMap<string, string> {
  return new Map([...tables, ['public.users', (tables.get('public.users') ?? '').replaceAll(/"last_active_at":(null|"[^"]*"),/g, '')]]);
}
const stored = async (site: Installation) => ({ tables: withoutActivity(await site.tableContents()), files: site.files() });

const idOf = (rows: readonly Record<string, unknown>[]): string => String(rows[0]?.['id'] ?? randomUUID());

/** What the operations are sent against, as it is stored now. */
async function targetsOf(site: Installation, accountId: string, recipientId: string, investigationId: string, exportId: string): Promise<ConsoleTargets> {
  const [account] = await site.sql('SELECT account_version, grants_version FROM users WHERE id = $1', [accountId]);
  const [team] = await site.sql('SELECT t.id, t.version, m.user_id FROM teams t LEFT JOIN team_members m ON m.team_id = t.id ORDER BY t.name LIMIT 1');
  return {
    accountId,
    accountVersion: Number(account?.['account_version']),
    grantsVersion: Number(account?.['grants_version']),
    inviteId: idOf(await site.sql('SELECT id FROM user_invites WHERE used_at IS NULL AND revoked_at IS NULL ORDER BY created_at LIMIT 1')),
    teamId: idOf(team === undefined ? [] : [team]),
    teamVersion: Number(team?.['version'] ?? 1),
    memberId: String(team?.['user_id'] ?? randomUUID()),
    recipientId,
    investigationId,
    exportId,
    today: new Date().toISOString().slice(0, 10),
  };
}

/** An installation with an Administrator, another person with an investigation, and an audit export of the Administrator’s; under user-based sign-in also an open invite. */
async function furnished(mode: Mode, emergency = false) {
  const site = await install(mode, { ...CONFIGURED, ...(emergency ? { breakGlass: true } : {}) });
  const admin = emergency ? await (await site.makeBreakGlass('emergency.console')).signIn() : await site.signIn(site.people.first);
  const other = await site.signIn(site.people.second);
  await setRole(site, admin.userId, 'administrator');
  // signing in at the emergency account grants no source, and an Administrator opens and exports only what their grants cover
  await site.sql('INSERT INTO source_grants (user_id, source_id, granted_by) SELECT $1, id, $1 FROM sources ON CONFLICT DO NOTHING', [admin.userId]);
  await setRole(site, other.userId, 'investigator');
  await site.sql('INSERT INTO source_grants (user_id, source_id, granted_by) SELECT $1, id, $2 FROM sources ON CONFLICT DO NOTHING', [other.userId, admin.userId]);
  const saved = await site.call(other, { method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: ANCHOR } });
  expect(saved.statusCode, saved.body).toBe(201);
  const investigationId = (saved.json() as { investigation: { id: string } }).investigation.id;
  await site.sql('INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES ($1, $2, $3, now(), now())', [randomUUID(), investigationId, other.userId]);
  const today = new Date().toISOString().slice(0, 10);
  const made = await site.call(admin, { method: 'POST', url: '/v1/admin/audit/exports', payload: { from: today, to: today }, headers: { 'idempotency-key': 'console-furnished' } });
  expect(made.statusCode, made.body).toBeLessThan(300);
  const exportId = String((made.json() as { id?: string; export?: { id: string } }).id ?? (made.json() as { export: { id: string } }).export.id);
  if (mode === 'user_based') {
    const invited = await site.call(admin, { method: 'POST', url: '/v1/admin/users', payload: { name: 'Open Invite', email: 'open@example.test', signInName: 'open.invite', role: 'viewer' } });
    expect(invited.statusCode, invited.body).toBe(200);
  }
  // the account the account operations act on is a third person's where accounts are changed here: nobody refused is sending about themselves
  const accountId = mode === 'user_based' ? (await site.signIn(site.people.nogroup)).userId : other.userId;
  // a team of the deployment's own kind, which sorts before any the operations make, with one member
  const teamId = randomUUID();
  await site.sql(
    "INSERT INTO teams (id, origin, external_group_id, name, name_key, created_at) VALUES ($1, $2, $3, 'A Seeded Team', $4, now())",
    mode === 'sso' ? [teamId, 'sso', 'console-group', null] : [teamId, 'local', null, 'a seeded team'],
  );
  await site.sql('INSERT INTO team_members (team_id, user_id) VALUES ($1, $2)', [teamId, other.userId]);
  const targets = () => targetsOf(site, accountId, admin.userId, investigationId, exportId);
  return { site, admin, other, targets };
}

/** A refusal with nothing in it but the error. */
function expectRefused(answer: LightMyRequestResponse, status: number, name: string): void {
  expect(answer.statusCode, `${name}: ${answer.body}`).toBe(status);
  const body = answer.json() as { error: Record<string, unknown> };
  expect(Object.keys(body), name).toEqual(['error']);
  expect(Object.keys(body.error).filter((key) => !['code', 'message', 'retryable', 'traceId', 'details'].includes(key)), name).toEqual([]);
  expect(Object.keys((body.error['details'] ?? {}) as object).filter((key) => key !== 'reason'), name).toEqual([]);
}

const uncached = (answer: LightMyRequestResponse, name: string): void => expect(answer.headers['cache-control'], name).toBe('no-store');

/** Every operation is refused to this person with the status `of` gives, and answers nothing that may be kept. All are sent, so a failure names each that got through. */
async function refusedEvery(site: Installation, session: Session, targets: ConsoleTargets, of: (operation: ConsoleOperation) => number): Promise<void> {
  const answers: [ConsoleOperation, LightMyRequestResponse][] = [];
  for (const operation of CONSOLE_OPERATIONS) answers.push([operation, await site.call(session, operation.sent(targets))]);
  const through = answers.filter(([operation, answer]) => answer.statusCode !== of(operation)).map(([operation, answer]) => `${operation.name} ${answer.statusCode}`);
  expect(through, `let through: ${through.join('; ')}`).toEqual([]);
  for (const [operation, answer] of answers) {
    expectRefused(answer, of(operation), operation.name);
    uncached(answer, operation.name);
  }
}

/** Every table is as it was. */
function expectSameTables(after: ReadonlyMap<string, string>, before: ReadonlyMap<string, string>, but: readonly string[] = []): void {
  expect([...after.keys()]).toEqual([...before.keys()]);
  for (const [table, rows] of before) if (!but.includes(table)) expect(after.get(table), table).toBe(rows);
}

describe('the console’s operations', () => {
  it.each(MODES)('are each answered to an Administrator in %s', async (mode) => {
    const { site, admin, targets } = await furnished(mode);
    const answers: [string, number][] = [];
    for (const operation of CONSOLE_OPERATIONS) {
      const answer = await site.call(admin, operation.sent(await targets()));
      answers.push([operation.name, answer.statusCode]);
      uncached(answer, operation.name);
    }
    expect(answers).toEqual(CONSOLE_OPERATIONS.map((operation) => [operation.name, operation.administrator[mode]]));
  });

  it.each(MODES)('are each refused to a Viewer and to an Investigator in %s, with nothing changed', async (mode) => {
    const { site, other, targets } = await furnished(mode);
    // the Investigator first: the inventory's save of grants is one a Viewer could not be given whoever sent it
    for (const role of ['investigator', 'viewer']) {
      await setRole(site, other.userId, role);
      // read after the role is set, so that no request is refused only for being behind
      const at = await targets();
      const before = await stored(site);
      await refusedEvery(site, other, at, (operation) => operation.refused);
      const after = await stored(site);
      expectSameTables(after.tables, before.tables);
      expect(after.files).toEqual(before.files);
    }
  });

  it.each(MODES)('are each refused from the next request to an Administrator who is demoted, their own audit export included, in %s', async (mode) => {
    const { site, admin, targets } = await furnished(mode);
    const at = await targets();
    await setRole(site, admin.userId, 'investigator');
    const before = await stored(site);
    // their own export is theirs still: it is refused as a change of access, not as unknown
    await refusedEvery(site, admin, at, (operation) => (operation.route.startsWith('GET /v1/exports/') ? 403 : operation.refused));
    const after = await stored(site);
    // the refused download gives up the file they may no longer have, and nothing else changes
    expectSameTables(after.tables, before.tables, ['public.exports', 'public.export_file_cleanup']);
    expect(await site.sql('SELECT status FROM exports')).toEqual([{ status: 'expired' }]);
  });

  it.each(MODES)('refuse the record of an expired audit export to its demoted maker in %s', async (mode) => {
    const { site, admin, targets } = await furnished(mode);
    const { exportId } = await targets();
    await site.sql("UPDATE exports SET status = 'expired' WHERE id = $1", [exportId]);
    const record = { method: 'GET', url: `/v1/exports/${exportId}` } as const;
    expect((await site.call(admin, record)).statusCode).toBe(200);
    await setRole(site, admin.userId, 'investigator');
    expectRefused(await site.call(admin, record), 403, 'the expired record');
  });

  it.each(MODES)('are each refused from the next request to an Administrator who is disabled, in %s', async (mode) => {
    const { site, admin, targets } = await furnished(mode);
    const at = await targets();
    await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [admin.userId]);
    for (const operation of CONSOLE_OPERATIONS) {
      const answer = await site.call(admin, operation.sent(at));
      expectRefused(answer, 401, operation.name);
      uncached(answer, operation.name);
    }
  });

  it('are each refused where nobody signs in', async () => {
    const site = await install('user_based', { ...CONFIGURED });
    const open = await site.startWithoutSignIn();
    // every request is the local workspace's, which is stored as an Administrator: the refusal is by the sign-in mode alone
    const me = await open.call({ method: 'GET', url: '/v1/me' });
    expect(me.json()).toMatchObject({ principal: { role: 'administrator' } });
    const at: ConsoleTargets = { accountId: (me.json() as { principal: { id: string } }).principal.id, accountVersion: 1, grantsVersion: 0, inviteId: randomUUID(), teamId: randomUUID(), teamVersion: 1, memberId: randomUUID(), recipientId: randomUUID(), investigationId: randomUUID(), exportId: randomUUID(), today: new Date().toISOString().slice(0, 10) };
    // no audit export can be made here, so the two reads of one have none to name: the refused request to make one is what keeps it so
    const before = withoutActivity(await open.tableContents());
    for (const operation of CONSOLE_OPERATIONS) {
      const answer = await open.call(operation.sent(at));
      // oversight asks for a person's grants first, and the local workspace has none to ask by
      expect(answer.statusCode, `${operation.name}: ${answer.body}`).toBe(operation.route.startsWith('GET /v1/investigations') ? 400 : operation.refused);
      expect(Object.keys(answer.json() as object), operation.name).toEqual(['error']);
    }
    expectSameTables(withoutActivity(await open.tableContents()), before);
  });

  it('are each answered to the emergency Administrator as to any other under single sign-on', async () => {
    const { site, admin, targets } = await furnished('sso', true);
    const answers: [string, number][] = [];
    for (const operation of CONSOLE_OPERATIONS) {
      const answer = await site.call(admin, operation.sent(await targets()));
      answers.push([operation.name, answer.statusCode]);
      uncached(answer, operation.name);
    }
    expect(answers).toEqual(CONSOLE_OPERATIONS.map((operation) => [operation.name, operation.administrator.sso]));
  });

  it.each(MODES)('leave a Viewer and an Investigator their own account and sources, with nothing of the console, in %s', async (mode) => {
    const site = await install(mode);
    const person = await site.signIn(site.people.first);
    // the Investigator first: the inventory's save of grants is one a Viewer could not be given whoever sent it
    for (const role of ['investigator', 'viewer']) {
      await setRole(site, person.userId, role);
      const me = await site.call(person, { method: 'GET', url: '/v1/me' });
      const sources = await site.call(person, { method: 'GET', url: '/v1/sources' });
      expect([me.statusCode, sources.statusCode]).toEqual([200, 200]);
      const account = me.json() as { principal: Record<string, unknown> };
      const listed = sources.json() as { items: Record<string, unknown>[] };
      expect(Object.keys(account).sort()).toEqual(ME_KEYS);
      expect(Object.keys(account.principal).sort()).toEqual(principalKeys(mode));
      expect(Object.keys(listed).sort()).toEqual(['items', 'nextCursor']);
      expect(listed.items.length).toBeGreaterThan(0);
      for (const source of listed.items) expect(Object.keys(source).sort()).toEqual(SOURCE_KEYS);
    }
  });

  it('is a check that an open route does not pass, and that a change does not pass', async () => {
    const site = await install('user_based');
    const person = await site.signIn(site.people.first);
    const open = await site.call(person, { method: 'GET', url: '/v1/me' });
    expect(() => expectRefused(open, 403, 'an open route')).toThrow();
    const before = await stored(site);
    await setRole(site, person.userId, 'viewer');
    const after = await stored(site);
    expect(() => expectSameTables(after.tables, before.tables)).toThrow();
  });
});

/** Holds `table` while the request waits to write it, and demotes its maker before it goes on. */
async function demotedWhileHeld(site: Installation, table: string, userId: string, act: () => Promise<LightMyRequestResponse>): Promise<LightMyRequestResponse> {
  const holder = new pg.Client({ connectionString: site.database.ownerUrl });
  const watcher = new pg.Client({ connectionString: site.database.adminUrl });
  await Promise.all([holder.connect(), watcher.connect()]);
  try {
    await holder.query('BEGIN');
    await holder.query(`LOCK TABLE ${table} IN EXCLUSIVE MODE`);
    const pending = act();
    await expect.poll(async () => (await watcher.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount, { timeout: 10_000 }).toBe(1);
    await setRole(site, userId, 'viewer');
    await holder.query('COMMIT');
    return await pending;
  } finally {
    await Promise.all([holder.end(), watcher.end()]);
  }
}

/** Refused by the look the change takes at its maker, and by nothing else. */
function expectChangedAccess(answer: LightMyRequestResponse | undefined): void {
  const body = answer?.json() as { error?: { code?: string; details?: { reason?: string } } } | undefined;
  expect([answer?.statusCode, body?.error?.code, body?.error?.details?.reason], answer?.body).toEqual([409, 'CONFLICT', 'read-access-changed']);
}

describe('a change of the console that waits while its maker is demoted', () => {
  const demoted = "UPDATE users SET role = 'viewer' WHERE id = $1";
  const operationNamed = (name: string): ConsoleOperation => {
    const operation = CONSOLE_OPERATIONS.find((each) => each.name === name);
    if (operation === undefined) throw new Error(`no operation ${name}`);
    return operation;
  };

  it('saves no query budget for one demoted while the save waited', async () => {
    const { site, admin, targets } = await furnished('user_based');
    const at = await targets();
    const answer = await demotedWhileHeld(site, 'source_limits', admin.userId, () => site.call(admin, operationNamed('save the query budgets').sent(at)));
    expectChangedAccess(answer);
    expect(await site.sql('SELECT 1 FROM source_limits')).toEqual([]);
  });

  it('makes no audit export for one demoted while it waited', async () => {
    const { site, admin, targets } = await furnished('user_based');
    const at = await targets();
    const made = () => site.sql("SELECT id FROM exports WHERE status = 'ready'");
    const before = await made();
    const answer = await demotedWhileHeld(site, 'audit_events', admin.userId, () => site.call(admin, operationNamed('export the audit log').sent(at)));
    expectChangedAccess(answer);
    expect(await made()).toHaveLength(before.length);
  });

  it('keeps the chats for one demoted while the rule that removes them waited', async () => {
    const { site, admin, targets } = await furnished('user_based');
    const url = '/v1/admin/settings/retention.assistant_threads';
    const kept = await site.call(admin, operationNamed('change the setting retention.assistant_threads').sent(await targets()));
    expect(kept.statusCode, kept.body).toBe(200);
    const chats = () => site.sql('SELECT id FROM assistant_threads');
    // closed while chats are kept: its chat stays, marked to be removed once the rule says so
    const [investigation] = await site.sql("UPDATE investigations SET status = 'closed' RETURNING id, owner_id");
    await site.sql('INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES ($1, $2, $3, now(), now())', [randomUUID(), investigation?.['id'], investigation?.['owner_id']]);
    await site.sql('INSERT INTO assistant_kept_investigations (investigation_id) VALUES ($1)', [investigation?.['id']]);
    const before = await chats();
    expect(before).toHaveLength(1);
    const clear = { method: 'PUT', url, payload: { value: 'clear', expectedVersion: 2 } } as const;
    const answer = await demotedWhileHeld(site, 'settings', admin.userId, () => site.call(admin, clear));
    expectChangedAccess(answer);
    expect(await chats()).toEqual(before);
    expect(await site.sql('SELECT max(version) AS version FROM settings WHERE key = $1', ['retention.assistant_threads'])).toEqual([{ version: 2 }]);
    // the same change by an Administrator does remove it
    await setRole(site, admin.userId, 'administrator');
    expect((await site.call(admin, clear)).statusCode).toBe(200);
    expect(await chats()).toEqual([]);
  });

  const waiting = async (name: string, refused: (answer: LightMyRequestResponse | undefined) => void) => {
    const made = await furnished('user_based');
    const before = await made.site.tableContents();
    const operation = operationNamed(name);
    const [answer] = await held(made.site, made.admin.userId, 1, () => [made.targets().then((at) => made.site.call(made.admin, operation.sent(at)))], demoted);
    refused(answer);
    return { before, after: await made.site.tableContents() };
  };

  it('revokes no invite for one demoted while the revocation waited', async () => {
    const { before, after } = await waiting('revoke an invite', (answer) => expect([answer?.statusCode, answer?.body.includes('"ACCESS_DENIED"')], answer?.body).toEqual([403, true]));
    expect(after.get('public.user_invites')).toBe(before.get('public.user_invites'));
  });

  it.each([
    'issue a password reset link',
    'issue an authenticator reset link',
    'move a disabled person’s investigations',
    'create a team',
    'rename a team',
    'add a team member',
    'remove a team member',
    'delete a team',
  ])('is not made for one demoted while it waited: %s', async (name) => {
    const { site, admin, targets } = await furnished('user_based');
    // only a disabled account's investigations can be moved
    if (name.startsWith('move')) await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [(await targets()).accountId]);
    const at = await targets();
    const before = await site.tableContents();
    const [answer] = await held(site, admin.userId, 1, () => [site.call(admin, operationNamed(name).sent(at))], demoted);
    expect([403, 409], answer?.body).toContain(answer?.statusCode);
    const after = await site.tableContents();
    for (const table of ['public.teams', 'public.team_members', 'public.user_invites', 'public.investigations']) expect(after.get(table), table).toBe(before.get(table));
  });

  it('enables nobody for one demoted while the change waited', async () => {
    const { site, admin, targets } = await furnished('user_based');
    const at = await targets();
    await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [at.accountId]);
    const operation = CONSOLE_OPERATIONS.find((each) => each.name === 'enable a person');
    if (operation === undefined) throw new Error('no operation');
    const disabled = await targets();
    const [answer] = await held(site, admin.userId, 1, () => [site.call(admin, operation.sent(disabled))], demoted);
    expectChangedAccess(answer);
    expect(await site.sql('SELECT status FROM users WHERE id = $1', [at.accountId])).toEqual([{ status: 'disabled' }]);
  });
});
