import { randomUUID } from 'node:crypto';
import {
  evidencePackCreatedSchema,
  evidencePackListSchema,
  investigationListResponseSchema,
  investigationResponseSchema,
  saveViewResponseSchema,
  viewListResponseSchema,
} from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import type { Installation, Session } from '../testing/installation.js';
import { ANCHOR, disable, events, everything, failure, opened, OWNED, succeeds, transfer, useTransfers, versionOf } from '../testing/transfers.js';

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
const listedCounts = async (site: Installation, session: Session, id: string) => {
  const item = investigationListResponseSchema.parse((await succeeds(site, session, { method: 'GET', url: '/v1/investigations' })).json()).items.find((each) => each.id === id);
  return [item?.nodeCount, item?.edgeCount];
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

const FORGET_CODE = 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1';
const { started } = useTransfers(FORGET_CODE);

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
    const theirPolicy = await draftCounts(site, live);
    expect(theirPolicy).not.toBe('');
    expect(await listedCounts(site, leaver, live)).toEqual([expect.any(Number), expect.any(Number)]);
    await transfer(site, admin, leaver.userId, heir.userId, await disable(site, admin, leaver.userId));
    const [saver] = await site.sql('SELECT display_name FROM users WHERE id = $1', [leaver.userId]);
    const views = viewListResponseSchema.parse((await succeeds(site, heir, { method: 'GET', url: `/v1/investigations/${live}/views` })).json());
    expect(views.items.map((view) => [view.id, view.savedBy.name])).toEqual([[theirs, saver?.['display_name']]]);

    expect(await listedCounts(site, heir, live)).toEqual([null, null]);

    // saved before any change of content, the new owner's own view holds no count either
    const early = await savedView(site, heir, live, 'Taken over');
    await restored(site, heir, live, theirs);
    expect(await draftCounts(site, live)).toBe('');
    await restored(site, heir, live, early);
    expect(await draftCounts(site, live)).toBe('');

    const { draft, basis } = await read(site, heir, live);
    await succeeds(site, heir, { method: 'PUT', url: `/v1/investigations/${live}/draft`, payload: { layout: draft.layout, queryContext: draft.queryContext, notes: 'Looked again', ...(basis === undefined ? {} : { basis }) }, headers: { 'if-match': `"${draft.version}"` } });
    const counted = await draftCounts(site, live);
    // the two are under one policy version, so the counts were withheld for being another person's and for nothing else
    expect(counted).toBe(theirPolicy);
    expect(await listedCounts(site, heir, live)).toEqual([expect.any(Number), expect.any(Number)]);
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

  it.each([
    ['an emergency account', () => Promise.resolve(undefined), 'UPDATE users SET break_glass = true WHERE id = $1'],
    ['the seeded workspace account', async (site: Installation) => String((await site.sql("SELECT id FROM users WHERE issuer = 'local' AND subject = 'local'"))[0]?.['id']), "UPDATE users SET role = 'investigator', status = 'active' WHERE id = $1"],
  ] as const)('takes %s neither as the account nor as the recipient', async (_name, find, prepare) => {
    const { site, admin, leaver, heir } = await withWork();
    const other = (await find(site)) ?? heir.userId;
    await site.sql(prepare, [other]);
    const version = await disable(site, admin, leaver.userId);
    const before = await everything(site);

    expect(failure(await transfer(site, admin, leaver.userId, other, version))).toEqual([409, 'CONFLICT', 'recipient-not-eligible']);
    await site.sql("UPDATE users SET status = 'disabled' WHERE id = $1", [other]);
    expect(failure(await transfer(site, admin, other, admin.userId, await versionOf(site, other)))).toEqual([404, 'NOT_FOUND', undefined]);

    expect((await everything(site)).owned).toEqual(before.owned);
    expect(await events(site)).toEqual([]);
  });

  it('is unknown to an installation that signs in through the identity provider', async () => {
    const { site, admin, leaver: other } = await started('sso');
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
