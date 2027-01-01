import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import type { ConsoleTargets } from './console-inventory.js';
import type { Installation, Mode, useInstallations } from './installation.js';

/** The synthetic entity the investigation is opened on. */
const ANCHOR = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };

const idOf = (rows: readonly Record<string, unknown>[]): string => String(rows[0]?.['id'] ?? randomUUID());

export const setRole = (site: Installation, userId: string, role: string) => site.sql('UPDATE users SET role = $2 WHERE id = $1', [userId, role]);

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
export async function furnishedConsole(install: ReturnType<typeof useInstallations>, mode: Mode, options: Parameters<ReturnType<typeof useInstallations>>[1] = {}) {
  const site = await install(mode, options);
  const emergency = options.breakGlass === true;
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
  // the answer that issued the open invite, and so holds its link
  let invite: string | undefined;
  if (mode === 'user_based') {
    const invited = await site.call(admin, { method: 'POST', url: '/v1/admin/users', payload: { name: 'Open Invite', email: 'open@example.test', signInName: 'open.invite', role: 'viewer' } });
    expect(invited.statusCode, invited.body).toBe(200);
    invite = invited.body;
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
  return { site, admin, other, targets, invite };
}
