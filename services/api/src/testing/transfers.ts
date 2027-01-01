import { request as httpRequest } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openInvestigationResponseSchema } from '@neburyx/contracts';
import pg from 'pg';
import { expect } from 'vitest';
import { SECURE, useInstallations, type Installation, type Mode, type Sent, type Session } from './installation.js';
import { SECURE_ORIGIN } from './sign-in-rig.js';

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

/** How many sessions of the database wait for a lock, as its administrator sees them. */
export async function locksWaited(site: Installation): Promise<number> {
  const watcher = new pg.Client({ connectionString: site.database.adminUrl });
  await watcher.connect();
  try {
    return (await watcher.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount ?? 0;
  } finally {
    await watcher.end();
  }
}

/** Stops every write of an investigation or a view at its commit, with its locks held, until the answer is called. */
export async function pausedAtCommit(site: Installation): Promise<() => Promise<void>> {
  await site.sql(`CREATE FUNCTION wait_at_commit() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN PERFORM pg_advisory_xact_lock(4242); RETURN NULL; END'`);
  for (const table of ['investigations', 'saved_views']) await site.sql(`CREATE CONSTRAINT TRIGGER wait_at_commit AFTER INSERT OR UPDATE ON ${table} DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION wait_at_commit()`);
  const holder = new pg.Client({ connectionString: site.database.ownerUrl });
  await holder.connect();
  await holder.query('SELECT pg_advisory_lock(4242)');
  return () => holder.end();
}

/** The request is admitted, its headers read and its session accepted, and its body is held back until the answer is asked for. */
export async function admitted(site: Installation, session: Session, sent: Sent): Promise<() => Promise<{ statusCode: number; json: () => unknown }>> {
  if (!site.app.server.listening) await site.app.listen({ port: 0, host: '127.0.0.1' });
  await site.age(session);
  const seen = async () => String((await site.sql('SELECT last_seen_at FROM sessions WHERE user_id = $1', [session.userId]))[0]?.['last_seen_at']);
  const before = await seen();
  const body = JSON.stringify(sent.payload ?? null);
  const request = httpRequest({
    host: '127.0.0.1',
    port: (site.app.server.address() as AddressInfo).port,
    method: sent.method,
    path: sent.url,
    headers: { ...SECURE, origin: SECURE_ORIGIN, 'sec-fetch-site': 'same-origin', cookie: session.cookie, 'x-neburyx-proof': session.proof, 'content-type': 'application/json', 'content-length': Buffer.byteLength(body), ...sent.headers },
  });
  const answer = new Promise<{ statusCode: number; json: () => unknown }>((resolve, reject) => {
    request.on('error', reject);
    request.on('response', (response) => {
      let text = '';
      response.on('data', (part: Buffer) => (text += part.toString()));
      response.on('end', () => resolve({ statusCode: response.statusCode ?? 0, json: () => JSON.parse(text) as unknown }));
    });
  });
  request.flushHeaders();
  await expect.poll(seen).not.toBe(before);
  return () => {
    request.end(body);
    return answer;
  };
}
