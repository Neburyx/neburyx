import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { investigationResponseSchema, openInvestigationResponseSchema, summaryResponseSchema, viewListResponseSchema } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { parseMapping } from '../mapping/load.js';
import { startModelStub } from '../testing/ai-delivery-rig.js';
import { useInstallations, type Installation, type Sent, type Session } from '../testing/installation.js';
import { fileOf } from '../testing/mapping.js';
import { UNKNOWN } from '../testing/foreign-calls.js';
import { admitted, disable, failure, locksWaited, pausedAtCommit, succeeds, transfer } from '../testing/transfers.js';
import { RULED_SOURCE, ruledWorld } from '../testing/type-rules-world.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });
const folder = mkdtempSync(join(tmpdir(), 'nbx-fewer-rights-'));
const closers: (() => Promise<void>)[] = [];
afterAll(async () => {
  for (const close of closers.reverse()) await close();
  rmSync(folder, { recursive: true, force: true });
});

// nothing but what the rule hides is named so in this source
const HIDDEN = /vault|secret/i;
const PERSON = { sourceId: 'demo', entityType: 'person', stableId: 'p1' } as const;
const VAULT = { sourceId: 'demo', entityType: 'vault', stableId: 'v-secret' } as const;

/** An Administrator who leaves, with an investigation that holds what a rule hides from Investigators, and an Investigator who takes it over. */
async function started() {
  const stub = await startModelStub();
  closers.push(() => stub.close());
  const tokenKey = join(folder, 'token.key');
  writeFileSync(tokenKey, `${'7'.repeat(64)}\n`);
  chmodSync(tokenKey, 0o600);
  const { entities, relationships, derived, patterns } = RULED_SOURCE;
  const [source] = parseMapping(fileOf(RULED_SOURCE), 'ruled.yaml').sources;
  if (source === undefined) throw new Error('the mapping has a source');
  const site = await install('user_based', {
    declares: { entities, relationships, derived, patterns, hidden_types: { investigator: { entities: ['vault'], relationships: ['KNOWS'] } } },
    respond: ruledWorld(source).respond,
    enterprise: { modelBaseUrl: stub.url },
    env: { NEBURYX_SUMMARY_TOKEN_KEY_FILE: tokenKey, NEBURYX_ASK_MAX_RETRIES: '0' },
  });
  const admin = await site.signIn(site.people.first);
  const leaver = await site.signIn(site.people.second);
  const heir = await site.signIn(site.people.nogroup);
  await site.sql("UPDATE users SET role = 'administrator' WHERE id IN ($1, $2)", [admin.userId, leaver.userId]);
  await site.sql("UPDATE users SET role = 'investigator' WHERE id = $1", [heir.userId]);

  const post = (url: string, payload: object): Sent => ({ method: 'POST', url, payload, headers: { 'idempotency-key': `fewer-${randomUUID()}` } });
  const { investigation } = openInvestigationResponseSchema.parse((await succeeds(site, leaver, post('/v1/investigations', { sourceId: 'demo', entity: PERSON }))).json());
  const at = `/v1/investigations/${investigation.id}`;
  const read = async (session: Session) => investigationResponseSchema.parse((await succeeds(site, session, { method: 'GET', url: at })).json());

  const first = await read(leaver);
  const node = { t: VAULT.entityType, id: VAULT.stableId };
  const layout = { ...first.draft.layout, nodes: [...first.draft.layout.nodes, { ...node, pinned: false, hidden: false, groupId: null }] };
  const queryContext = { ...first.draft.queryContext, loaded: { ...first.draft.queryContext.loaded, nodes: [...first.draft.queryContext.loaded.nodes, node] } };
  await succeeds(site, leaver, { method: 'PUT', url: `${at}/draft`, payload: { layout, queryContext, notes: null, basis: first.basis }, headers: { 'if-match': `"${first.draft.version}"` } });

  /** A summary of the investigation, ready to be copied into the draft's AI notes by the request it gives back. */
  const noting = async (): Promise<Sent> => {
    stub.script(JSON.stringify({ sentences: [{ text: 'These records are shown.', cites: ['n1', 'n2'] }, { text: 'The record shows a person.', cites: ['n1'] }] }));
    const summary = summaryResponseSchema.parse((await succeeds(site, leaver, post('/v1/summary', { investigationId: investigation.id, sourceId: 'demo', entities: [PERSON, VAULT], edges: [], aggregates: [], derived: [] }))).json());
    if (summary.status !== 'ok') throw new Error(`no summary: ${JSON.stringify(summary)}`);
    return post(`${at}/draft/ai-notes`, { summaryToken: summary.summaryToken, version: (await read(leaver)).draft.version });
  };
  const leave = async () => {
    const moved = await transfer(site, admin, leaver.userId, heir.userId, await disable(site, admin, leaver.userId));
    expect(moved.statusCode, moved.body).toBe(200);
  };
  return { site, admin, leaver, heir, at, read, noting, leave };
}

const storedDraft = async (site: Installation): Promise<string> => JSON.stringify(await site.sql("SELECT layout, query_context, ai_notes FROM saved_views WHERE kind = 'draft'"));

describe('an investigation moved to a person who may see less of the source', () => {
  it('shows them its draft, saved view and AI notes without what is hidden from them, says so, and keeps all of it through their save', async () => {
    const { site, leaver, heir, at, read, noting, leave } = await started();
    await succeeds(site, leaver, await noting());
    const { draft } = await read(leaver);
    await succeeds(site, leaver, { method: 'POST', url: `${at}/views`, payload: { name: 'Before leaving', notes: null }, headers: { 'if-match': `"${draft.version}"` } });
    await leave();

    const views = await succeeds(site, heir, { method: 'GET', url: `${at}/views` });
    const [view] = viewListResponseSchema.parse(views.json()).items;
    for (const url of [at, `${at}/views`, `${at}/draft/ai-notes`, '/v1/investigations', '/v1/views']) {
      expect((await succeeds(site, heir, { method: 'GET', url })).body, url).not.toMatch(HIDDEN);
    }
    const answered = await read(heir);
    expect(answered).toMatchObject({ accessChanged: true });

    await succeeds(site, heir, { method: 'PUT', url: `${at}/draft`, payload: { layout: answered.draft.layout, queryContext: answered.draft.queryContext, notes: 'Looked again', basis: answered.basis }, headers: { 'if-match': `"${answered.draft.version}"` } });

    expect(await storedDraft(site)).toContain(VAULT.stableId);
    expect((await succeeds(site, heir, { method: 'GET', url: `${at}/draft/ai-notes` })).body).not.toMatch(HIDDEN);

    // the saved view holds it too: restored by the new owner, it comes back without showing it to them
    const current = await read(heir);
    const restored = await succeeds(site, heir, { method: 'POST', url: `${at}/views/${String(view?.id)}/restore`, headers: { 'if-match': `"${current.draft.version}"` } });
    expect(restored.body).not.toMatch(HIDDEN);
    expect((await succeeds(site, heir, { method: 'GET', url: at })).body).not.toMatch(HIDDEN);
    expect(await storedDraft(site)).toContain(VAULT.stableId);
  });

  it('takes an AI note that was being stored as its maker was disabled', async () => {
    const { site, leaver, noting, leave } = await started();
    const copying = await noting();
    const before = await storedDraft(site);
    const release = await pausedAtCommit(site);
    const writing = site.call(leaver, copying);
    await expect.poll(() => locksWaited(site), { timeout: 10_000 }).toBe(1);
    const moving = leave();
    await expect.poll(() => locksWaited(site), { timeout: 10_000 }).toBe(2);
    await release();

    const [written] = await Promise.all([writing, moving]);

    expect(failure(written)).toEqual([401, 'UNAUTHENTICATED', undefined]);
    expect(await storedDraft(site)).not.toBe(before);
  });

  it('takes no AI note from a request that arrives after the move', async () => {
    const { site, admin, leaver, noting, leave } = await started();
    const copying = await noting();
    const late = await admitted(site, leaver, copying);
    await leave();
    const moved = await storedDraft(site);

    const answer = await late();
    expect(failure(answer)).toEqual([403, 'ACCESS_DENIED', undefined]);
    // the route answers an investigation that does not exist the same way
    const unknown = await site.call(admin, { ...copying, url: `/v1/investigations/${UNKNOWN}/draft/ai-notes` });
    expect(failure(unknown)).toEqual(failure(answer));
    expect(await storedDraft(site)).toBe(moved);
  });
});
