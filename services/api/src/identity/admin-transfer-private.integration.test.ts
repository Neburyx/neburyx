import { randomUUID } from 'node:crypto';
import { entityViewKey, evidencePackListSchema, investigationResponseSchema, patternListResponseSchema, savedPatternSchema } from '@neburyx/contracts';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { BY_ID, UNKNOWN, type Call } from '../testing/foreign-calls.js';
import type { Installation, Session } from '../testing/installation.js';
import { LOOKUP_HOST, lookupFileText, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { EXTRA, madeBy, type Made } from '../testing/private-work.js';
import { disable, failure, succeeds, transfer, useTransfers, versionOf } from '../testing/transfers.js';

const FORGET_CODE = 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1';
let held: ((call: ExecuteCall) => Promise<ExecuteOutcome> | undefined) | undefined;
const LOOKUPS = makeLookupFile(lookupFileText({ id: 'outside-one', label: 'Outside one', url: `https://${LOOKUP_HOST}/v1/check`, kind: 'check', fields: [{ entityType: 'widget', property: 'widgetId', parameter: 'subject_id' }] }));
afterAll(removeLookupFolders);
const { started } = useTransfers(FORGET_CODE, { respond: (call: ExecuteCall) => held?.(call), env: { NEBURYX_LOOKUP_CONFIG: LOOKUPS } });

/** Lets the held read of a test be answered, also where the test fails before it does so. */
let release = (): void => undefined;
afterEach(() => {
  release();
  held = undefined;
});

const DEFINITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] };

/** The tables of what is one person's own; none of it changes in a transfer or in a refused read. */
const PRIVATE = ['exports', 'saved_patterns', 'checked_lists', 'evidence_packs', 'agent_runs', 'assistant_threads', 'lookup_approvals'];
const privateRows = async (site: Installation): Promise<string> => JSON.stringify(await Promise.all(PRIVATE.map((table) => site.sql(`SELECT * FROM ${table} t ORDER BY t::text`))));

const runCalls = (investigationId: string, runId: string): readonly (readonly [string, Call])[] => {
  const run = `/v1/agent/investigations/${investigationId}/runs/${runId}`;
  return [
    ['a run', { method: 'GET', url: run }],
    ['a run result', { method: 'GET', url: `${run}/result` }],
    ['a run wait', { method: 'GET', url: `${run}/continuation` }],
    ['a run continuation', { method: 'POST', url: `${run}/continuation`, payload: { waitId: randomUUID(), decision: 'decline' } }],
    ['a run cancel', { method: 'POST', url: `${run}/cancel`, payload: {} }],
    ['its run checked list', { method: 'GET', url: `${run}/checked-list` }],
    ['a save of its run as a checked list', { method: 'POST', url: `/v1/investigations/${investigationId}/checked-lists`, payload: { runId } }],
  ];
};

/** The calls that name something its maker alone may reach, whoever owns the investigation. */
const MAKERS_ONLY = ['an export record', 'an export download', 'a run of a private pattern', 'a copy of a private pattern', 'a change of a private pattern', 'a delete of a private pattern', 'an evidence pack', 'an evidence pack download'];

const plain = async (site: Installation, session: Session, sent: Call) => {
  const answer = await site.call(session, sent);
  return { status: answer.statusCode, body: answer.body.replace(/"traceId":"[^"]*"/g, '"traceId":"-"') };
};

async function unknownTo(site: Installation, session: Session, calls: readonly (readonly [string, Call, Call])[]) {
  for (const [name, real, missing] of calls) {
    const answer = await plain(site, session, real);
    expect({ name, ...answer }).toEqual({ name, ...(await plain(site, session, missing)) });
    expect(answer.status, `${name}: ${answer.body}`).toBe(404);
  }
}

const packsOf = async (site: Installation, session: Session) => evidencePackListSchema.parse((await succeeds(site, session, { method: 'GET', url: '/v1/evidence-packs' })).json()).items;

const calls = (work: Made, names: (name: string) => boolean): readonly (readonly [string, Call, Call])[] =>
  [...BY_ID, ...EXTRA].filter(([name]) => names(name)).map(([name, callOf]) => [name, callOf(work, (real) => real), callOf(work, () => UNKNOWN)] as const);

describe('what was the old owner’s alone, after their investigations move', () => {
  it('stays unknown to the new owner, and what was tied to a moved one is unknown to the old owner enabled again', async () => {
    const { site, admin, leaver, heir } = await started();
    const work = await madeBy(site, leaver, 'A ring');
    const shared = savedPatternSchema.parse((await succeeds(site, leaver, { method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', kind: 'definition', name: 'A shared ring', definition: DEFINITION } })).json()).id;
    await succeeds(site, leaver, { method: 'PUT', url: `/v1/patterns/${shared}`, payload: { visibility: 'shared', expectedVersion: 1 } });
    await site.sql('INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES ($1, $2, $3, now(), now())', [randomUUID(), work.investigationId, leaver.userId]);
    const { approvalToken } = (await succeeds(site, leaver, { method: 'POST', url: '/v1/lookup/prepare', payload: { investigationId: work.investigationId, destinationId: 'outside-one', ref: { entityType: 'widget', stableId: 'W-1' } } })).json<{ readonly approvalToken: string }>();
    const before = await privateRows(site);

    const moved = await transfer(site, admin, leaver.userId, heir.userId, await disable(site, admin, leaver.userId));
    expect(moved.statusCode, moved.body).toBe(200);

    expect(await privateRows(site)).toBe(before);
    await unknownTo(site, heir, calls(work, (name) => MAKERS_ONLY.includes(name)));
    const missing = runCalls(work.investigationId, UNKNOWN);
    for (const runId of [work.runId, work.unsavedRunId]) {
      // the saved list belongs to the investigation, and moves with it
      await unknownTo(site, heir, runCalls(work.investigationId, runId).map(([name, real], at) => [name, real, missing[at]?.[1] ?? real] as const));
    }
    // the old owner's approval answers the new owner as a token that was never issued does
    for (const url of ['/v1/lookup/send', '/v1/lookup/deny']) {
      const answer = await plain(site, heir, { method: 'POST', url, payload: { approvalToken } });
      expect({ url, ...answer }).toEqual({ url, ...(await plain(site, heir, { method: 'POST', url, payload: { approvalToken: 'never-issued' } })) });
      expect(answer.status, `${url}: ${answer.body}`).toBeGreaterThanOrEqual(400);
    }
    expect(await privateRows(site)).toBe(before);
    for (const url of ['/v1/evidence-packs', `/v1/investigations/${work.investigationId}/evidence-packs`]) {
      expect(evidencePackListSchema.parse((await succeeds(site, heir, { method: 'GET', url })).json()).items, url).toEqual([]);
    }
    expect((await succeeds(site, heir, { method: 'GET', url: '/v1/assistant/threads' })).body).not.toContain(work.investigationId);
    expect((await succeeds(site, heir, { method: 'POST', url: '/v1/assistant/threads/lookup', payload: { investigationIds: [work.investigationId] } })).json()).toEqual({ withChat: [] });
    expect((await succeeds(site, heir, { method: 'GET', url: `/v1/assistant/investigations/${work.investigationId}/thread` })).json()).toMatchObject({ turns: [] });

    const patterns = patternListResponseSchema.parse((await succeeds(site, heir, { method: 'GET', url: '/v1/patterns?sourceId=demo' })).json()).items;
    expect(patterns.map((item) => [item.id, item.ownedByYou])).toEqual([[shared, false]]);
    await succeeds(site, heir, { method: 'POST', url: `/v1/patterns/${shared}/run`, payload: { anchor: { entityType: 'widget', stableId: 'W-1' } }, headers: { 'idempotency-key': `key-${randomUUID()}` } });

    // enabled again, and signed in afresh
    await succeeds(site, admin, { method: 'POST', url: `/v1/admin/users/${leaver.userId}/enable`, payload: { expectedVersion: await versionOf(site, leaver.userId) } });
    const back = await site.signIn(site.people.second);
    const tied = (name: string) => !name.includes('private pattern') && !name.startsWith('an export ');
    await unknownTo(site, back, calls(work, tied));
    // they made the file, so they are told what a person whose grant was removed is told, not that there is none; what the new owner does afterwards does not change it
    const record = { method: 'GET', url: `/v1/exports/${work.exportId}` } as const;
    const refused = [403, 'ACCESS_DENIED', 'access-changed'];
    expect(failure(await site.call(back, record))).toEqual(refused);
    const stored = await site.sql('SELECT version FROM investigations WHERE id = $1', [work.investigationId]);
    await succeeds(site, heir, { method: 'DELETE', url: `/v1/investigations/${work.investigationId}`, headers: { 'if-match': `"${Number(stored[0]?.['version'])}"` } });
    expect(failure(await site.call(back, record))).toEqual(refused);
    expect(failure(await site.call(back, { method: 'GET', url: `${record.url}/download` }))).toEqual(refused);
    for (const runId of [work.runId, work.unsavedRunId]) {
      await unknownTo(site, back, runCalls(work.investigationId, runId).map(([name, real], at) => [name, real, runCalls(UNKNOWN, UNKNOWN)[at]?.[1] ?? real] as const));
    }
    expect(await packsOf(site, back)).toEqual([]);
    expect((await succeeds(site, back, { method: 'GET', url: '/v1/assistant/threads' })).body).not.toContain(work.investigationId);
  });

  it('closes a run of theirs that was reading as access lost, and lets the new owner start one at once', async () => {
    const { site, admin, leaver, heir } = await started();
    const work = await madeBy(site, leaver, 'A ring');
    const runs = `/v1/agent/investigations/${work.investigationId}/runs`;
    const start = (session: Session) => site.call(session, { method: 'POST', url: runs, payload: { sourceId: 'demo', selection: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] }, headers: { 'idempotency-key': `key-${randomUUID()}` } });
    let reading = false;
    const until = new Promise<void>((resolve) => (release = resolve));
    held = (call) => {
      if (call.templateId !== 'entity-load-many' || reading) return undefined;
      reading = true;
      return until.then(() => ({ status: 'rows', rows: [] }));
    };
    const begun = await start(leaver);
    expect(begun.statusCode, begun.body).toBeLessThan(300);
    const { runId } = begun.json<{ readonly runId: string }>();
    await vi.waitFor(() => expect(reading).toBe(true), { timeout: 20_000 });

    const moved = await transfer(site, admin, leaver.userId, heir.userId, await disable(site, admin, leaver.userId));
    expect(moved.statusCode, moved.body).toBe(200);
    release();

    await vi.waitFor(async () => expect(await site.sql('SELECT state, cause FROM agent_runs WHERE id = $1', [runId])).toEqual([{ state: 'cancelled', cause: 'access-lost' }]), { timeout: 20_000 });
    const next = await start(heir);
    expect(next.statusCode, next.body).toBeLessThan(300);
  });

  it('is shown a deleted and a live one alike by nothing before a grant, and both after it', async () => {
    const { site, admin, leaver, heir } = await started();
    const work = await madeBy(site, leaver, 'A ring');
    await site.sql('DELETE FROM source_grants WHERE user_id = $1', [heir.userId]);
    const moved = await transfer(site, admin, leaver.userId, heir.userId, await disable(site, admin, leaver.userId));
    expect(moved.statusCode, moved.body).toBe(200);

    const restoreDeleted = (id: string): Call => ({ method: 'POST', url: `/v1/investigations/${id}/restore`, payload: { expectedVersion: work.deletedInvestigation.version } });
    await unknownTo(site, heir, [...calls(work, () => true), ['a restore of the deleted one', restoreDeleted(work.deletedInvestigation.id), restoreDeleted(UNKNOWN)]]);
    for (const url of ['/v1/investigations', '/v1/views', '/v1/assistant/threads', '/v1/evidence-packs']) {
      const { body } = await succeeds(site, heir, { method: 'GET', url });
      expect(body, url).not.toContain(work.investigationId);
      expect(body, url).not.toContain(work.deletedInvestigation.id);
    }
    const counted = (await succeeds(site, heir, { method: 'GET', url: '/v1/investigations' })).json<{ readonly matching: { readonly value: number } }>();
    expect(counted.matching.value).toBe(0);

    await site.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'demo', $2)", [heir.userId, admin.userId]);
    const opened = investigationResponseSchema.parse((await succeeds(site, heir, { method: 'GET', url: `/v1/investigations/${work.investigationId}` })).json());
    expect(opened.investigation.id).toBe(work.investigationId);
    const stored = await site.sql('SELECT version FROM investigations WHERE id = $1', [work.deletedInvestigation.id]);
    await succeeds(site, heir, { method: 'POST', url: `/v1/investigations/${work.deletedInvestigation.id}/restore`, payload: { expectedVersion: Number(stored[0]?.['version']) } });
  });
});
