import { openInvestigationResponseSchema } from '@neburyx/contracts';
import { expect } from 'vitest';
import { useInstallations, type Installation, type Mode, type Session } from './installation.js';

export const ANCHOR = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };

/** An installation with an Administrator, an Investigator who leaves and another who takes over their work. */
export function useTransfers(forgetCodeStatement: string, more: Parameters<ReturnType<typeof useInstallations>>[1] = {}) {
  const install = useInstallations({ forgetCodeStatement });

  const started = async (mode: Mode = 'user_based') => {
    const site = await install(mode, more);
    const admin = await site.signIn(site.people.first);
    const leaver = await site.signIn(site.people.second);
    const heir = await site.signIn(site.people.nogroup);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
    await site.sql("UPDATE users SET role = 'investigator' WHERE id IN ($1, $2)", [leaver.userId, heir.userId]);
    return { site, admin, leaver, heir };
  };

  return { started };
}

export const versionOf = async (site: Installation, id: string): Promise<number> => Number((await site.sql('SELECT account_version FROM users WHERE id = $1', [id]))[0]?.['account_version']);
export const disable = async (site: Installation, admin: Session, id: string): Promise<number> => {
  const answer = await site.call(admin, { method: 'POST', url: `/v1/admin/users/${id}/disable`, payload: { expectedVersion: await versionOf(site, id) } });
  expect(answer.statusCode, answer.body).toBe(200);
  return versionOf(site, id);
};
export const transfer = (site: Installation, by: Session, from: string, toUserId: string, expectedVersion: number) => site.call(by, { method: 'POST', url: `/v1/admin/users/${from}/transfer-investigations`, payload: { toUserId, expectedVersion } });
export const failure = (answer: { statusCode: number; json: () => unknown }) => {
  const { error } = answer.json() as { error: { code: string; details?: { reason?: string } } };
  return [answer.statusCode, error.code, error.details?.reason];
};
export const events = (site: Installation) =>
  site.sql("SELECT action, actor_id, actor_role, source_id, investigation_id, resource_type, resource_ref, detail FROM audit_events WHERE action IN ('user.investigations.transfer', 'investigation.transfer') ORDER BY action DESC, investigation_id");
export const OWNED = 'SELECT i.id, i.owner_id, i.version, i.title, i.deleted_at IS NOT NULL AS deleted, d.created_by AS draft_by, d.counts_policy_version AS counts, d.notes FROM investigations i JOIN saved_views d ON d.investigation_id = i.id AND d.kind = \'draft\' ORDER BY i.id';
export const everything = async (site: Installation) => ({ owned: await site.sql(OWNED), users: await site.sql('SELECT id, account_version FROM users ORDER BY id'), events: await events(site) });

export async function succeeds(site: Installation, session: Session, sent: Parameters<Installation['call']>[1]) {
  const answer = await site.call(session, sent);
  expect(answer.statusCode, `${sent.method} ${sent.url} ${answer.body}`).toBeLessThan(300);
  return answer;
}

export const opened = async (site: Installation, session: Session): Promise<string> => openInvestigationResponseSchema.parse((await succeeds(site, session, { method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: ANCHOR } })).json()).investigation.id;
