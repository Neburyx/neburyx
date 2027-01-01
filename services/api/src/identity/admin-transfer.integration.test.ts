import { randomUUID } from 'node:crypto';
import {
  evidencePackCreatedSchema,
  evidencePackListSchema,
  investigationListResponseSchema,
  investigationResponseSchema,
  openInvestigationResponseSchema,
  saveViewResponseSchema,
  viewListResponseSchema,
} from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { useInstallations, type Installation, type Mode, type Session } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const ANCHOR = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };

async function started(mode: Mode = 'user_based') {
  const site = await install(mode);
  const admin = await site.signIn(site.people.first);
  const leaver = await site.signIn(site.people.second);
  const heir = await site.signIn(site.people.nogroup);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
  await site.sql("UPDATE users SET role = 'investigator' WHERE id IN ($1, $2)", [leaver.userId, heir.userId]);
  return { site, admin, leaver, heir };
}

const versionOf = async (site: Installation, id: string): Promise<number> => Number((await site.sql('SELECT account_version FROM users WHERE id = $1', [id]))[0]?.['account_version']);
const disable = async (site: Installation, admin: Session, id: string): Promise<number> => {
  const answer = await site.call(admin, { method: 'POST', url: `/v1/admin/users/${id}/disable`, payload: { expectedVersion: await versionOf(site, id) } });
  expect(answer.statusCode, answer.body).toBe(200);
  return versionOf(site, id);
};
const transfer = (site: Installation, by: Session, from: string, toUserId: string, expectedVersion: number) => site.call(by, { method: 'POST', url: `/v1/admin/users/${from}/transfer-investigations`, payload: { toUserId, expectedVersion } });
const failure = (answer: { statusCode: number; json: () => unknown }) => {
  const { error } = answer.json() as { error: { code: string; details?: { reason?: string } } };
  return [answer.statusCode, error.code, error.details?.reason];
};
const events = (site: Installation) =>
  site.sql("SELECT action, actor_id, actor_role, source_id, investigation_id, resource_type, resource_ref, detail FROM audit_events WHERE action IN ('user.investigations.transfer', 'investigation.transfer') ORDER BY action DESC, investigation_id");
const OWNED = 'SELECT i.id, i.owner_id, i.version, i.title, i.deleted_at IS NOT NULL AS deleted, d.created_by AS draft_by, d.counts_policy_version AS counts, d.notes FROM investigations i JOIN saved_views d ON d.investigation_id = i.id AND d.kind = \'draft\' ORDER BY i.id';
const everything = async (site: Installation) => ({ owned: await site.sql(OWNED), users: await site.sql('SELECT id, account_version FROM users ORDER BY id'), events: await events(site) });

async function succeeds(site: Installation, session: Session, sent: Parameters<Installation['call']>[1]) {
  const answer = await site.call(session, sent);
  expect(answer.statusCode, `${sent.method} ${sent.url} ${answer.body}`).toBeLessThan(300);
  return answer;
}

const opened = async (site: Installation, session: Session): Promise<string> => openInvestigationResponseSchema.parse((await succeeds(site, session, { method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: ANCHOR } })).json()).investigation.id;
const read = async (site: Installation, session: Session, id: string) => investigationResponseSchema.parse((await succeeds(site, session, { method: 'GET', url: `/v1/investigations/${id}` })).json());
const listed = async (site: Installation, session: Session): Promise<readonly string[]> => investigationListResponseSchema.parse((await succeeds(site, session, { method: 'GET', url: '/v1/investigations' })).json()).items.map((item) => item.id).sort();
const savedView = async (site: Installation, session: Session, id: string, name: string): Promise<string> => {
  const { draft } = await read(site, session, id);
  const answer = await succeeds(site, session, { method: 'POST', url: `/v1/investigations/${id}/views`, payload: { name, notes: null }, headers: { 'if-match': `"${draft.version}"` } });
  return saveViewResponseSchema.parse(answer.json()).view.id;
};
const restored = async (site: Installation, session: Session, id: string, viewId: string): Promise<void> => {
  const { draft } = await read(site, session, id);
  await succeeds(site, session, { method: 'POST', url: `/v1/investigations/${id}/views/${viewId}/restore`, headers: { 'if-match': `"${draft.version}"` } });
};
const draftCounts = async (site: Installation, id: string): Promise<string> => String((await site.sql("SELECT counts_policy_version FROM saved_views WHERE investigation_id = $1 AND kind = 'draft'", [id]))[0]?.['counts_policy_version']);

/** Two investigations of the person who leaves, one of them deleted and still within its purge period. */
async function withWork() {
  const rig = await started();
  const { site, leaver } = rig;
  const live = await opened(site, leaver);
  const deleted = await opened(site, leaver);
  const { investigation } = await read(site, leaver, deleted);
  await succeeds(site, leaver, { method: 'DELETE', url: `/v1/investigations/${deleted}`, headers: { 'if-match': `"${investigation.version}"` } });
  return { ...rig, live, deleted };
}

describe('moving the investigations of a disabled account to another', () => {
  it('moves each with its draft, the deleted one too, and records the accounts once and each investigation once', async () => {
    const { site, admin, leaver, heir, live, deleted } = await withWork();
    const version = await disable(site, admin, leaver.userId);
    const before = await site.sql(OWNED);

    const answer = await transfer(site, admin, leaver.userId, heir.userId, version);

    expect(answer.statusCode, answer.body).toBe(200);
    expect(answer.headers['cache-control']).toBe('no-store');
    expect(answer.json()).toEqual({ version: version + 1 });
    expect(await versionOf(site, leaver.userId)).toBe(version + 1);
    expect(await site.sql(OWNED)).toEqual(before.map((row) => ({ ...row, owner_id: heir.userId, draft_by: heir.userId, version: Number(row['version']) + 1, counts: '' })));
    const both = { actor_id: admin.userId, actor_role: 'administrator', detail: { ownerTransfer: { from: leaver.userId, to: heir.userId } } };
    expect(await events(site)).toEqual([
      { ...both, action: 'user.investigations.transfer', source_id: null, investigation_id: null, resource_type: 'user', resource_ref: leaver.userId },
      ...[live, deleted].sort().map((id) => ({ ...both, action: 'investigation.transfer', source_id: 'demo', investigation_id: id, resource_type: null, resource_ref: null })),
    ]);
    expect(await listed(site, heir)).toEqual([live]);
    await read(site, heir, live);
  });

  it('gives the new owner a deleted one to restore', async () => {
    const { site, admin, leaver, heir, live, deleted } = await withWork();
    await transfer(site, admin, leaver.userId, heir.userId, await disable(site, admin, leaver.userId));
    const [row] = await site.sql('SELECT version FROM investigations WHERE id = $1', [deleted]);

    await succeeds(site, heir, { method: 'POST', url: `/v1/investigations/${deleted}/restore`, payload: { expectedVersion: Number(row?.['version']) } });

    expect(await listed(site, heir)).toEqual([live, deleted].sort());
  });

  it('answers the same for an account that owns nothing, and records the accounts alone', async () => {
    const { site, admin, leaver, heir } = await started();
    const version = await disable(site, admin, leaver.userId);

    const answer = await transfer(site, admin, leaver.userId, heir.userId, version);

    expect([answer.statusCode, answer.json()]).toEqual([200, { version: version + 1 }]);
    expect((await events(site)).map((event) => event['action'])).toEqual(['user.investigations.transfer']);
  });

  it('lets an Administrator take them over', async () => {
    const { site, admin, leaver, live } = await withWork();
    const answer = await transfer(site, admin, leaver.userId, admin.userId, await disable(site, admin, leaver.userId));
    expect(answer.statusCode, answer.body).toBe(200);
    expect(await listed(site, admin)).toEqual([live]);
  });

  it('grants nothing: a recipient who may not read the source does not see them', async () => {
    const { site, admin, leaver, heir, live } = await withWork();
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [heir.userId]);
    expect((await transfer(site, admin, leaver.userId, heir.userId, await disable(site, admin, leaver.userId))).statusCode).toBe(200);

    expect(await listed(site, heir)).toEqual([]);
    expect(failure(await site.call(heir, { method: 'GET', url: `/v1/investigations/${live}` }))).toEqual(failure(await site.call(heir, { method: 'GET', url: `/v1/investigations/${randomUUID()}` })));
    expect(await site.sql('SELECT 1 FROM source_grants WHERE user_id = $1', [heir.userId])).toEqual([]);
  });

  it('leaves the evidence packs with their maker, unknown to the new owner', async () => {
    const { site, admin, leaver, heir, live } = await withWork();
    const answer = await succeeds(site, leaver, { method: 'POST', url: `/v1/investigations/${live}/evidence-packs`, payload: { entities: [ANCHOR] }, headers: { 'idempotency-key': `pack-${randomUUID()}` } });
    const { packId } = evidencePackCreatedSchema.parse(answer.json());
    await transfer(site, admin, leaver.userId, heir.userId, await disable(site, admin, leaver.userId));

    for (const url of [`/v1/evidence-packs/${packId}`, `/v1/evidence-packs/${packId}/download`]) {
      expect(failure(await site.call(heir, { method: 'GET', url })), url).toEqual([404, 'NOT_FOUND', undefined]);
    }
    for (const url of ['/v1/evidence-packs', `/v1/investigations/${live}/evidence-packs`]) {
      expect(evidencePackListSchema.parse((await succeeds(site, heir, { method: 'GET', url })).json()).items, url).toEqual([]);
    }
  });

  it('shows saved views under the saver’s name and takes no stored count of theirs into the new owner’s draft', async () => {
    const { site, admin, leaver, heir, live } = await withWork();
    const theirs = await savedView(site, leaver, live, 'Before leaving');
    await transfer(site, admin, leaver.userId, heir.userId, await disable(site, admin, leaver.userId));
    const [saver] = await site.sql('SELECT display_name FROM users WHERE id = $1', [leaver.userId]);
    const views = viewListResponseSchema.parse((await succeeds(site, heir, { method: 'GET', url: `/v1/investigations/${live}/views` })).json());
    expect(views.items.map((view) => [view.id, view.savedBy.name])).toEqual([[theirs, saver?.['display_name']]]);

    // saved before any change of content, the new owner's own view holds no count either
    const early = await savedView(site, heir, live, 'Taken over');
    await restored(site, heir, live, theirs);
    expect(await draftCounts(site, live)).toBe('');
    await restored(site, heir, live, early);
    expect(await draftCounts(site, live)).toBe('');

    const { draft, basis } = await read(site, heir, live);
    await succeeds(site, heir, { method: 'PUT', url: `/v1/investigations/${live}/draft`, payload: { layout: draft.layout, queryContext: draft.queryContext, notes: 'Looked again', ...(basis === undefined ? {} : { basis }) }, headers: { 'if-match': `"${draft.version}"` } });
    const counted = await draftCounts(site, live);
    expect(counted).not.toBe('');
    const own = await savedView(site, heir, live, 'My own');
    await restored(site, heir, live, theirs);
    expect(await draftCounts(site, live)).toBe('');
    await restored(site, heir, live, own);
    expect(await draftCounts(site, live)).toBe(counted);
  });
});

describe('a transfer that is refused', () => {
  it('changes and records nothing, whatever the reason', async () => {
    const { site, admin, leaver, heir } = await withWork();
    const active = await versionOf(site, leaver.userId);
    expect(failure(await transfer(site, admin, leaver.userId, heir.userId, active + 7))).toEqual([409, 'CONFLICT', 'account-active']);
    const version = await disable(site, admin, leaver.userId);
    const before = await everything(site);

    expect(failure(await transfer(site, heir, leaver.userId, heir.userId, version))).toEqual([403, 'ACCESS_DENIED', undefined]);
    expect(failure(await transfer(site, admin, randomUUID(), heir.userId, version))).toEqual([404, 'NOT_FOUND', undefined]);
    expect(failure(await transfer(site, admin, leaver.userId, 'nobody', version))).toEqual([400, 'INVALID_REQUEST', undefined]);
    expect(failure(await transfer(site, admin, leaver.userId, heir.userId, version - 1))).toEqual([409, 'CONFLICT', 'stale-version']);
    for (const recipient of [leaver.userId, randomUUID()]) {
      expect(failure(await transfer(site, admin, leaver.userId, recipient, version))).toEqual([409, 'CONFLICT', 'recipient-not-eligible']);
    }
    expect(await everything(site)).toEqual(before);

    for (const change of ["role = 'viewer'", "role = NULL", "status = 'disabled'"]) {
      await site.sql(`UPDATE users SET ${change} WHERE id = $1`, [heir.userId]);
      expect(failure(await transfer(site, admin, leaver.userId, heir.userId, version)), change).toEqual([409, 'CONFLICT', 'recipient-not-eligible']);
      await site.sql("UPDATE users SET role = 'investigator', status = 'active' WHERE id = $1", [heir.userId]);
    }
    expect((await everything(site)).owned).toEqual(before.owned);
  });

  it('is unknown to an installation that signs in through the identity provider', async () => {
    const site = await install('sso');
    const admin = await site.signIn(site.people.first);
    const other = await site.signIn(site.people.second);
    await site.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [admin.userId]);
    expect(failure(await transfer(site, admin, other.userId, admin.userId, 1))).toEqual([404, 'NOT_FOUND', undefined]);
  });

  it.each([
    ['the event of the accounts', "NEW.action = 'user.investigations.transfer'"],
    ['the event of one investigation among the others', "NEW.action = 'investigation.transfer' AND EXISTS (SELECT 1 FROM audit_events e WHERE e.action = 'investigation.transfer' AND e.trace_id = NEW.trace_id)"],
  ])('moves nothing when %s cannot be stored', async (_name, when) => {
    const { site, admin, leaver, heir } = await withWork();
    const version = await disable(site, admin, leaver.userId);
    const before = await everything(site);
    await site.sql(`CREATE FUNCTION refuse_events() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF ${when} THEN RAISE EXCEPTION 'refused'; END IF; RETURN NEW; END $$`);
    await site.sql('CREATE TRIGGER refuse_events BEFORE INSERT ON audit_events FOR EACH ROW EXECUTE FUNCTION refuse_events()');

    expect(failure(await transfer(site, admin, leaver.userId, heir.userId, version))).toEqual([503, 'AUDIT_UNAVAILABLE', undefined]);

    expect(await everything(site)).toEqual(before);
    await site.sql('DROP TRIGGER refuse_events ON audit_events');
    expect((await transfer(site, admin, leaver.userId, heir.userId, version)).statusCode).toBe(200);
  });
});
