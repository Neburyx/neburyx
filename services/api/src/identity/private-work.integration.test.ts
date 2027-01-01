import { randomUUID } from 'node:crypto';
import {
  agentPlanResponseSchema,
  deleteInvestigationResponseSchema,
  entityViewKey,
  errorResponseSchema,
  evidencePackCreatedSchema,
  evidencePackListSchema,
  exportSchema,
  investigationListResponseSchema,
  investigationResponseSchema,
  openInvestigationResponseSchema,
  oversightOpenResponseSchema,
  ownedViewListResponseSchema,
  patternListResponseSchema,
  savedPatternRunResponseSchema,
  savedPatternSchema,
  saveViewResponseSchema,
  viewListResponseSchema,
  type SavedCheckedListDocument,
} from '@neburyx/contracts';
import { contentHashOf } from '@neburyx/ee-ask';
import type { LightMyRequestResponse } from 'fastify';
import { describe, expect, it } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { BY_ID, UNKNOWN, type Call, type Work } from '../testing/foreign-calls.js';
import { MODES, useInstallations, type Installation, type Session } from '../testing/installation.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const ANCHOR = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
const DEFINITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] };

/** One person's saved work: what is live, what they deleted, and a finished run whose list they did not save. */
interface Made extends Work {
  readonly packId: string;
  readonly unsavedRunId: string;
  readonly deletedInvestigation: { readonly id: string; readonly version: number };
}

type CallOn = (work: Made, id: (real: string) => string) => Call;

const EXTRA: readonly (readonly [string, CallOn])[] = [
  ['the run checked list', (work, id) => ({ method: 'GET', url: `/v1/agent/investigations/${id(work.investigationId)}/runs/${id(work.runId)}/checked-list` })],
  ['its evidence pack list', (work, id) => ({ method: 'GET', url: `/v1/investigations/${id(work.investigationId)}/evidence-packs` })],
  ['a capture of evidence', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/evidence-packs`, payload: { entities: [ANCHOR] }, headers: { 'idempotency-key': `pack-${randomUUID()}` } })],
  ['an evidence pack', (work, id) => ({ method: 'GET', url: `/v1/evidence-packs/${id(work.packId)}` })],
  ['an evidence pack download', (work, id) => ({ method: 'GET', url: `/v1/evidence-packs/${id(work.packId)}/download` })],
];

const CALLS: readonly (readonly [string, CallOn])[] = [...BY_ID, ...EXTRA];

/** The work a call is made against: a restore of an investigation names the deleted one, and a save names the run not yet saved. */
function targetOf(name: string, work: Made): Made {
  if (name === 'a restore') return { ...work, investigationId: work.deletedInvestigation.id, investigationVersion: work.deletedInvestigation.version };
  if (name === 'a save of a checked list') return { ...work, runId: work.unsavedRunId };
  return work;
}

/** The calls that name a second thing under an investigation, and which identifier that is. */
const CHILDREN: readonly (readonly [string, 'viewId' | 'runId'])[] = [
  ['a view rename', 'viewId'],
  ['a view delete', 'viewId'],
  ['a view restore', 'viewId'],
  ['a save of a checked list', 'runId'],
  ['the run checked list', 'runId'],
];

async function succeeds(installation: Installation, session: Session, sent: Call) {
  const answer = await installation.call(session, sent);
  expect(answer.statusCode, `${sent.method} ${sent.url} ${answer.body}`).toBeLessThan(300);
  return answer;
}

/** What a run of this installation records, so that the runs put in the database below are as good as the application's own. The policy version is the one the application recorded for the pack it has just captured for the same person and source. */
async function bindingsOf(installation: Installation, person: Session, packId: string) {
  const [pack] = await installation.sql('SELECT policy_version FROM evidence_packs WHERE pack_id = $1', [packId]);
  const plan = agentPlanResponseSchema.parse((await succeeds(installation, person, { method: 'GET', url: '/v1/agent/plan' })).json());
  return { policy: String(pack?.['policy_version']), mapping: installation.versions.mapping, patterns: installation.versions.patterns, plan: plan.version };
}

type Bindings = Awaited<ReturnType<typeof bindingsOf>>;

/** A finished run of the person with one read step: what a checked list is built from, without the model a real run needs. A signed-in person is masked whatever they ask, so their runs and lists are made with the mask. */
async function finishedRun(installation: Installation, userId: string, investigationId: string, bindings: Bindings): Promise<{ readonly runId: string; readonly identity: string }> {
  const runId = randomUUID();
  const [investigation] = await installation.sql('SELECT source_identity_hash FROM investigations WHERE id = $1', [investigationId]);
  const entry = { stepId: 'step-1', stepKey: 'read-selection', tool: 'a_tool', kind: 'read', outcome: 'ok', coverage: ['exact'], cost: { reads: 1, pages: 1, rows: 1, timeMs: 3 }, references: [entityViewKey(ANCHOR)] };
  await installation.sql(
    `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, pattern_list_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, ended_at, expires_at, owner_id, lease_until, step_summary, steps, usage_steps, completed_calls, released)
     VALUES ($1, $2, $3, 'demo', true, $4, $5, $6, $7, 'finished', 100, 60000, 10, 1000, 1000, now(), now() + interval '1 minute', now(), now() + interval '1 hour', $8, now(), $9::jsonb, $10::jsonb, 1, 1, true)`,
    [runId, userId, investigationId, bindings.policy, bindings.mapping, bindings.plan, bindings.patterns, randomUUID(), JSON.stringify([{ key: 'read-selection', producesLeads: false, state: 'done' }]), JSON.stringify([entry])],
  );
  return { runId, identity: String(investigation?.['source_identity_hash']) };
}

/** A saved list of a run, put in the database. */
async function saveList(installation: Installation, userId: string, investigationId: string, bindings: Bindings): Promise<string> {
  const { runId, identity } = await finishedRun(installation, userId, investigationId, bindings);
  const document: SavedCheckedListDocument = {
    listId: randomUUID(),
    savedBy: userId,
    savedAt: '2026-01-01T00:00:00.000Z',
    runId,
    runShortId: runId.slice(0, 8),
    sourceId: 'demo',
    bindings: { policyVersion: bindings.policy, mask: true, mappingVersion: bindings.mapping, planVersion: bindings.plan, sourceIdentity: identity },
    runState: 'finished',
    references: [entityViewKey(ANCHOR)],
    items: [{ check: { checkId: 'read-selection', version: { plan: bindings.plan }, state: 'completed', figures: [{ kind: 'read', unit: 'entities', count: { quality: 'exact', value: 1 } }] }, refs: [0] }],
  };
  await installation.sql(
    `INSERT INTO checked_lists (id, investigation_id, source_id, saved_by, run_id, policy_version, mask, mapping_version, plan_version, source_identity_hash, document, content_hash)
     VALUES ($1, $2, 'demo', $3, $4, $5, true, $6, $7, $8, $9::jsonb, $10)`,
    [document.listId, investigationId, userId, runId, bindings.policy, bindings.mapping, bindings.plan, identity, JSON.stringify(document), contentHashOf(document)],
  );
  return runId;
}

async function madeBy(installation: Installation, person: Session, name: string): Promise<Made> {
  const made = (sent: Call) => succeeds(installation, person, sent);
  const open = async () => openInvestigationResponseSchema.parse((await made({ method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: ANCHOR } })).json()).investigation.id;
  const read = async (id: string) => investigationResponseSchema.parse((await made({ method: 'GET', url: `/v1/investigations/${id}` })).json());

  const deletedId = await open();
  const deleted = await read(deletedId);
  const deletedInvestigation = deleteInvestigationResponseSchema.parse((await made({ method: 'DELETE', url: `/v1/investigations/${deletedId}`, headers: { 'if-match': `"${deleted.investigation.version}"` } })).json());

  const investigationId = await open();
  const investigation = `/v1/investigations/${investigationId}`;
  const { draft } = await read(investigationId);
  const view = saveViewResponseSchema.parse((await made({ method: 'POST', url: `${investigation}/views`, payload: { name: 'A view', notes: null }, headers: { 'if-match': `"${draft.version}"` } })).json()).view;
  const exportId = exportSchema.parse((await made({ method: 'POST', url: `${investigation}/exports`, payload: { kind: 'view', format: 'json', entities: [ANCHOR] }, headers: { 'idempotency-key': `key-${randomUUID()}` } })).json()).id;
  const patternId = savedPatternSchema.parse((await made({ method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', kind: 'definition', name, definition: DEFINITION } })).json()).id;
  const packId = evidencePackCreatedSchema.parse((await made({ method: 'POST', url: `${investigation}/evidence-packs`, payload: { entities: [ANCHOR] }, headers: { 'idempotency-key': `pack-${randomUUID()}` } })).json()).packId;
  const bindings = await bindingsOf(installation, person, packId);
  const runId = await saveList(installation, person.userId, investigationId, bindings);
  const unsavedRunId = (await finishedRun(installation, person.userId, investigationId, bindings)).runId;
  for (const url of [`/v1/exports/${exportId}/download`, `${investigation}/checked-list`, `/v1/evidence-packs/${packId}/download`]) await made({ method: 'GET', url });

  const now = await read(investigationId);
  return { investigationId, investigationVersion: now.investigation.version, viewId: view.id, viewVersion: view.version, exportId, patternId, packId, runId, unsavedRunId, deletedInvestigation, draft: now.draft, ...(now.basis === undefined ? {} : { basis: now.basis }) };
}

const answerOf = (response: LightMyRequestResponse) => {
  const { traceId: _trace, ...error } = errorResponseSchema.parse(response.json()).error;
  return { status: response.statusCode, error };
};

const WORK_ROWS = [
  'SELECT * FROM investigations t ORDER BY t::text',
  'SELECT * FROM saved_views t ORDER BY t::text',
  'SELECT * FROM exports t ORDER BY t::text',
  'SELECT * FROM saved_patterns t ORDER BY t::text',
  'SELECT * FROM checked_lists t ORDER BY t::text',
  'SELECT * FROM evidence_packs t ORDER BY t::text',
  'SELECT * FROM agent_runs t ORDER BY t::text',
  'SELECT * FROM assistant_threads t ORDER BY t::text',
];

const workRows = async (installation: Installation): Promise<string> => JSON.stringify(await Promise.all(WORK_ROWS.map((statement) => installation.sql(statement))));

/** Each of the person's lists holds exactly their own work. */
async function listsOnlyOwn(installation: Installation, { session, work }: { readonly session: Session; readonly work: Made }): Promise<void> {
  const list = async (url: string): Promise<unknown> => (await succeeds(installation, session, { method: 'GET', url })).json();
  const investigations = investigationListResponseSchema.parse(await list('/v1/investigations'));
  expect([investigations.items.map((item) => item.id), investigations.matching.value]).toEqual([[work.investigationId], 1]);
  const views = ownedViewListResponseSchema.parse(await list('/v1/views'));
  expect([views.items.map((item) => item.id), views.count.value]).toEqual([[work.viewId], 1]);
  const ownViews = viewListResponseSchema.parse(await list(`/v1/investigations/${work.investigationId}/views`));
  expect([ownViews.items.map((item) => item.id), ownViews.count.value]).toEqual([[work.viewId], 1]);
  expect(patternListResponseSchema.parse(await list('/v1/patterns?sourceId=demo')).items.map((item) => item.id)).toEqual([work.patternId]);
  for (const url of ['/v1/evidence-packs', `/v1/investigations/${work.investigationId}/evidence-packs`]) {
    expect(evidencePackListSchema.parse(await list(url)).items.map((item) => item.packId), url).toEqual([work.packId]);
  }
}

async function two(mode: (typeof MODES)[number]) {
  const installation = await install(mode);
  const first = await installation.signIn(installation.people.first);
  const second = await installation.signIn(installation.people.second);
  if (mode === 'sso') {
    const shared = await installation.sql('SELECT team_id FROM team_members WHERE user_id IN ($1, $2) GROUP BY team_id HAVING count(*) = 2', [first.userId, second.userId]);
    expect(shared.length).toBeGreaterThan(0);
  }
  const people = [
    { session: first, work: await madeBy(installation, first, 'A ring of one') },
    { session: second, work: await madeBy(installation, second, 'A ring of the other') },
  ] as const;
  return { installation, people };
}

describe.each(MODES)('the private work of two people signed in, in %s mode', (mode) => {
  it('is reached by neither of them for the other, by identifier or by list, and stays as it was', async () => {
    const { installation, people } = await two(mode);
    const before = { rows: await workRows(installation), files: installation.files() };
    const [one, other] = people;
    const same = (real: string) => real;
    for (const [owner, stranger] of [[one, other], [other, one]] as const) {
      for (const [name, callOf] of CALLS) {
        const theirs = targetOf(name, owner.work);
        const foreign = answerOf(await installation.call(stranger.session, callOf(theirs, same)));
        expect(foreign, name).toEqual(answerOf(await installation.call(stranger.session, callOf(theirs, () => UNKNOWN))));
        expect(foreign, name).toMatchObject({ status: 404, error: { code: 'NOT_FOUND' } });
      }
      // the other's view or run named under one's own investigation
      for (const [name, key] of CHILDREN) {
        const callOf = CALLS.find(([label]) => label === name)?.[1];
        if (callOf === undefined) throw new Error(name);
        const mine = targetOf(name, stranger.work);
        const foreign = answerOf(await installation.call(stranger.session, callOf({ ...mine, [key]: targetOf(name, owner.work)[key] }, same)));
        expect(foreign, name).toEqual(answerOf(await installation.call(stranger.session, callOf({ ...mine, [key]: UNKNOWN }, same))));
        expect(foreign, name).toMatchObject({ status: 404, error: { code: 'NOT_FOUND' } });
      }
      await listsOnlyOwn(installation, stranger);
    }
    expect(await workRows(installation)).toBe(before.rows);
    expect(installation.files()).toEqual(before.files);
  });

  it('is reached by its own person with each of those calls', async () => {
    const installation = await install(mode);
    const owner = await installation.signIn(installation.people.first);
    let made = 0;
    for (const [name, callOf] of CALLS) {
      // fresh work for each call, as one call changes what the next would name
      const work = await madeBy(installation, owner, `A ring ${(made += 1)}`);
      await succeeds(installation, owner, callOf(targetOf(name, work), (real) => real));
    }
  });

  it('includes a shared pattern the other may read, run and copy, and not change', async () => {
    const { installation, people } = await two(mode);
    const [one, other] = people;
    const { patternId } = one.work;
    const pattern = `/v1/patterns/${patternId}`;
    await succeeds(installation, one.session, { method: 'PUT', url: pattern, payload: { visibility: 'shared', expectedVersion: 1 } });
    const original = () => installation.sql('SELECT * FROM saved_patterns WHERE id = $1', [patternId]);
    const before = await original();
    const listOf = async (session: Session) => patternListResponseSchema.parse((await succeeds(installation, session, { method: 'GET', url: '/v1/patterns?sourceId=demo' })).json()).items;

    expect((await listOf(other.session)).find((item) => item.id === patternId)).toMatchObject({ visibility: 'shared', ownedByYou: false });

    const reads = installation.executor.calls.length;
    const run = await succeeds(installation, other.session, { method: 'POST', url: `${pattern}/run`, payload: { anchor: { entityType: 'widget', stableId: 'W-1' } }, headers: { 'idempotency-key': `key-${randomUUID()}` } });
    expect(savedPatternRunResponseSchema.parse(run.json())).toMatchObject({ status: 'ok' });
    expect(installation.executor.calls.length).toBeGreaterThan(reads);

    const copy = savedPatternSchema.parse((await succeeds(installation, other.session, { method: 'POST', url: `${pattern}/copy` })).json());
    expect(copy.id).not.toBe(patternId);
    expect(copy.visibility).toBe('private');
    expect((await listOf(other.session)).find((item) => item.id === copy.id)).toMatchObject({ ownedByYou: true });
    expect((await listOf(one.session)).map((item) => item.id)).not.toContain(copy.id);

    for (const sent of [
      { method: 'PUT', url: pattern, payload: { name: 'Mine', expectedVersion: 2 } },
      { method: 'PUT', url: pattern, payload: { visibility: 'private', expectedVersion: 2 } },
      { method: 'DELETE', url: pattern, headers: { 'if-match': '"2"' } },
    ] as const) {
      expect(answerOf(await installation.call(other.session, sent)), sent.method).toMatchObject({ status: 403, error: { code: 'ACCESS_DENIED' } });
    }
    expect(await original()).toEqual(before);
  });
});

/** The routes under an investigation that the calls above do not make, each naming it in its path or its body. */
const ADMINISTRATOR_EXTRA: readonly (readonly [string, CallOn])[] = [
  ['its AI notes', (work, id) => ({ method: 'GET', url: `/v1/investigations/${id(work.investigationId)}/draft/ai-notes?mask=true` })],
  ['a write of AI notes', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/draft/ai-notes`, payload: { summaryToken: 'x', version: work.draft.version } })],
  ['a screening', (work, id) => ({ method: 'GET', url: `/v1/investigations/${id(work.investigationId)}/screenings/${randomUUID()}` })],
  ['a case summary', (work, id) => ({ method: 'POST', url: '/v1/summary', payload: { investigationId: id(work.investigationId), sourceId: 'demo', entities: [ANCHOR], edges: [], aggregates: [], derived: [] }, headers: { 'idempotency-key': `key-${randomUUID()}` } })],
  ['an assistant turn', (work, id) => ({ method: 'POST', url: '/v1/assistant/turns', payload: { sourceId: 'demo', investigationId: id(work.investigationId), message: 'hello', viewElementKeys: [] } })],
  ['a lookup of chats', (work, id) => ({ method: 'POST', url: '/v1/assistant/threads/lookup', payload: { investigationIds: [id(work.investigationId)] } })],
  ['its chat', (work, id) => ({ method: 'GET', url: `/v1/assistant/investigations/${id(work.investigationId)}/thread` })],
  ['a clearing of its chat', (work, id) => ({ method: 'POST', url: `/v1/assistant/investigations/${id(work.investigationId)}/thread/clear`, payload: {} })],
  ['an agent run', (work, id) => ({ method: 'POST', url: `/v1/agent/investigations/${id(work.investigationId)}/runs`, payload: { sourceId: 'demo', selection: [entityViewKey(ANCHOR)] }, headers: { 'idempotency-key': `key-${randomUUID()}` } })],
  ['a run', (work, id) => ({ method: 'GET', url: `/v1/agent/investigations/${id(work.investigationId)}/runs/${id(work.runId)}` })],
  ['a run result', (work, id) => ({ method: 'GET', url: `/v1/agent/investigations/${id(work.investigationId)}/runs/${id(work.runId)}/result` })],
  ['a run wait', (work, id) => ({ method: 'GET', url: `/v1/agent/investigations/${id(work.investigationId)}/runs/${id(work.runId)}/continuation` })],
  ['a run continuation', (work, id) => ({ method: 'POST', url: `/v1/agent/investigations/${id(work.investigationId)}/runs/${id(work.runId)}/continuation`, payload: { waitId: randomUUID(), decision: 'decline' } })],
  ['a run cancel', (work, id) => ({ method: 'POST', url: `/v1/agent/investigations/${id(work.investigationId)}/runs/${id(work.runId)}/cancel`, payload: {} })],
  ['a lookup outside', (work, id) => ({ method: 'POST', url: '/v1/lookup/prepare', payload: { investigationId: id(work.investigationId), destinationId: 'x', ref: { entityType: 'widget', stableId: 'W-1' } } })],
];

const NO_ID = 'takes no investigation or child ID';
/** Every route with no call above, with why it needs none. */
const ROUTES_WITHOUT_A_CALL: Readonly<Record<string, string>> = {
  'GET /v1/investigations/:id/oversight': 'the read-only open an Administrator has: proved by the oversight-open suites',
  'POST /v1/investigations': 'starts one of the caller\'s own: takes no investigation or child ID',
  'POST /v1/lookup/send': 'takes an approval the prepare route issued, refused for another person (lookup send tests)',
  'POST /v1/lookup/deny': 'takes an approval the prepare route issued, refused for another person (lookup send tests)',
  'GET /v1/investigations': 'the caller\'s own list: proved below',
  'GET /v1/views': 'the caller\'s own list: proved below',
  'GET /v1/assistant/threads': 'the caller\'s own list: proved below',
  'GET /v1/evidence-packs': 'the caller\'s own list: proved below',
  'GET /healthz': NO_ID,
  'GET /readyz': NO_ID,
  'GET /v1/auth/sign-in': NO_ID,
  'GET /v1/me': NO_ID,
  'GET /v1/me/preferences': NO_ID,
  'PUT /v1/me/preferences': NO_ID,
  'POST /v1/me/password': NO_ID,
  'GET /v1/ai/status': NO_ID,
  'GET /v1/evidence-packs/status': NO_ID,
  'POST /v1/auth/logout': NO_ID,
  'POST /v1/auth/local/links/redeem': NO_ID,
  'POST /v1/auth/local/login': NO_ID,
  'POST /v1/auth/local/mfa': NO_ID,
  'POST /v1/auth/links/verify': NO_ID,
  'GET /v1/sources': NO_ID,
  'GET /v1/admin/overview': NO_ID,
  'GET /v1/admin/users': NO_ID,
  'GET /v1/admin/invites': NO_ID,
  'DELETE /v1/admin/invites/:id': NO_ID,
  'GET /v1/admin/sources': NO_ID,
  'GET /v1/admin/policies/limits': NO_ID,
  'GET /v1/admin/ai-data': NO_ID,
  'POST /v1/admin/ai-data/connection-test': NO_ID,
  'GET /v1/admin/settings': NO_ID,
  'PUT /v1/admin/settings/:key': NO_ID,
  'PUT /v1/admin/policies/limits': NO_ID,
  'GET /v1/admin/users/:id/grants': NO_ID,
  'PUT /v1/admin/users/:id/grants': NO_ID,
  'PUT /v1/admin/users/:id/role': NO_ID,
  'POST /v1/admin/users/:id/reset-password': NO_ID,
  'POST /v1/admin/users/:id/reset-mfa': NO_ID,
  'POST /v1/admin/users/:id/disable': NO_ID,
  'POST /v1/admin/users/:id/enable': NO_ID,
  'POST /v1/admin/users/:id/transfer-investigations': NO_ID,
  'POST /v1/admin/users': NO_ID,
  'GET /v1/admin/audit': 'takes no investigation or child ID: what its events tell of one is proved in `audit/admin-view.integration.test.ts`',
  'POST /v1/admin/audit/exports': NO_ID,
  'GET /v1/sources/:id/profile': NO_ID,
  'POST /v1/sources/:id/test': NO_ID,
  'GET /v1/entities/:sourceId/:entityType/:stableId': NO_ID,
  'POST /v1/entities/lookup': NO_ID,
  'GET /v1/edges/:ref': NO_ID,
  'GET /v1/source-links/:ref': NO_ID,
  'POST /v1/search/entities': NO_ID,
  'POST /v1/search/entities/more': NO_ID,
  'POST /v1/graph/preview-expansion': NO_ID,
  'POST /v1/graph/derived-neighbors': NO_ID,
  'POST /v1/graph/paths': NO_ID,
  'POST /v1/graph/read-refs': NO_ID,
  'POST /v1/graph/coverage': NO_ID,
  'POST /v1/graph/expand': NO_ID,
  'GET /v1/templates': NO_ID,
  'POST /v1/templates/:id/run': NO_ID,
  'POST /v1/patterns/run': NO_ID,
  'POST /v1/patterns/validate': NO_ID,
  'POST /v1/patterns/preview': NO_ID,
  'GET /v1/patterns': NO_ID,
  'POST /v1/patterns': NO_ID,
  'POST /v1/ask': NO_ID,
  'POST /v1/ask/continue': NO_ID,
  'GET /v1/lookup/destinations': NO_ID,
  'GET /v1/watchlists': NO_ID,
  'GET /v1/agent/plan': NO_ID,
};

/** The calls that answer another person's ID otherwise than as not found. Each answers an unknown ID the same way. */
const ANSWERED_OTHERWISE: Readonly<Record<string, string>> = {
  // answers for the IDs that are the caller's own, so another person's is left out of the list as an unknown one is
  'a lookup of chats': '200',
  // the route answers an investigation that is not the caller's as refused access
  'a write of AI notes': '403 ACCESS_DENIED',
  // this installation offers no summaries, which is refused before the investigation is looked at
  'a case summary': '422 ASK_UNSUPPORTED',
};

/** The calls above that their owner is not asked to make here, each with why. */
const NOT_ASKED_OF_THE_OWNER: Readonly<Record<string, string>> = {
  'a case summary': 'no summaries are offered here; the held-work tests offer them, and ask as the owner and as an Administrator',
  'a write of AI notes': 'its token is one nobody holds, refused for anyone; the AI notes Postgres tests hold a draft and ask as another person',
  'an assistant turn': 'goes on to a model; the turn route’s own tests refuse another person’s investigation with no model call',
  'an agent run': 'goes on to a model, which this installation does not stand in for',
  'a screening': 'a screening that is not held is found for nobody; the held-work tests hold one, and ask as the owner and as an Administrator',
  'a lookup outside': 'an unknown destination is refused before the investigation is read; preparing reads it by the caller’s own ID',
  'a lookup of chats': 'asked of a chat that is there',
};

/** The status and the error code of an answer. */
const outcomeOf = (answer: { readonly status: number; readonly body: string }): string => `${answer.status} ${/"code":"([A-Z_]+)"/.exec(answer.body)?.[1] ?? ''}`.trim();

/** The registered routes that have neither a call of their own nor a reason, and the reasons left for a route that is not registered. */
function unregistered(routes: readonly string[], calls: readonly Call[], reasons: Readonly<Record<string, string>>): { readonly routes: readonly string[]; readonly reasons: readonly string[] } {
  const called = (route: string): boolean => {
    const [method = '', url = ''] = route.split(' ');
    const pattern = new RegExp(`^${url.replace(/:[A-Za-z]+/g, '[^/]+')}$`);
    return calls.some((call) => call.method === method && pattern.test(call.url.split('?')[0] ?? ''));
  };
  return { routes: routes.filter((route) => !called(route) && reasons[route] === undefined), reasons: Object.keys(reasons).filter((route) => !routes.includes(route)) };
}

const plainOf = (response: LightMyRequestResponse) => ({ status: response.statusCode, body: response.body.replace(/"traceId":"[^"]*"/g, '"traceId":"-"') });

async function ownerAndAdministrator() {
  const installation = await install('user_based');
  const owner = await installation.signIn(installation.people.first);
  const administrator = await installation.signIn(installation.people.second);
  await installation.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [administrator.userId]);
  const theirs = await madeBy(installation, owner, 'A ring of one');
  return { installation, owner, administrator, theirs };
}

describe('an Administrator and another person\'s investigation', () => {
  it('reaches nothing of it by any other route: each answers as for an ID that does not exist, with nothing read or changed', async () => {
    const { installation, owner, administrator, theirs } = await ownerAndAdministrator();
    await installation.sql('INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES ($1, $2, $3, clock_timestamp(), clock_timestamp())', [randomUUID(), theirs.investigationId, owner.userId]);
    const before = { rows: await workRows(installation), files: installation.files(), reads: installation.executor.calls.length };
    const same = (real: string) => real;
    const refused: Record<string, string> = {};
    for (const [name, callOf] of [...CALLS, ...ADMINISTRATOR_EXTRA]) {
      const work = targetOf(name, theirs);
      const foreign = plainOf(await installation.call(administrator, callOf(work, same)));
      const missing = plainOf(await installation.call(administrator, callOf(work, () => UNKNOWN)));
      expect({ name, ...foreign }).toEqual({ name, ...missing });
      refused[name] = outcomeOf(foreign);
    }
    expect(refused).toEqual(Object.fromEntries([...CALLS, ...ADMINISTRATOR_EXTRA].map(([name]) => [name, ANSWERED_OTHERWISE[name] ?? '404 NOT_FOUND'])));
    const chats = ADMINISTRATOR_EXTRA.find(([name]) => name === 'a lookup of chats')?.[1];
    if (chats === undefined) throw new Error('no lookup of chats');
    expect((await installation.call(administrator, chats(theirs, same))).json()).toEqual({ withChat: [] });
    expect(await workRows(installation)).toBe(before.rows);
    expect(installation.files()).toEqual(before.files);
    expect(installation.executor.calls.length).toBe(before.reads);
    // the same calls by the person whose work it is get further, so it is whose it is that refused them
    expect((await installation.call(owner, chats(theirs, same))).json()).toEqual({ withChat: [theirs.investigationId] });
    const same404: string[] = [];
    for (const [name, callOf] of ADMINISTRATOR_EXTRA) {
      if (NOT_ASKED_OF_THE_OWNER[name] !== undefined) continue;
      if (outcomeOf(plainOf(await installation.call(owner, callOf(targetOf(name, theirs), same)))) === '404 NOT_FOUND') same404.push(name);
    }
    expect(same404).toEqual([]);
  });

  it('is shown by the oversight open without anything of the results stored under it', async () => {
    const { installation, owner, administrator, theirs } = await ownerAndAdministrator();
    const threadId = randomUUID();
    await installation.sql('INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES ($1, $2, $3, clock_timestamp(), clock_timestamp())', [threadId, theirs.investigationId, owner.userId]);

    const answer = await installation.call(administrator, { method: 'GET', url: `/v1/investigations/${theirs.investigationId}/oversight` });

    expect(answer.statusCode, answer.body).toBe(200);
    expect(oversightOpenResponseSchema.parse(answer.json()).queryContext.loaded.nodes).toEqual([{ t: ANCHOR.entityType, id: ANCHOR.stableId }]);
    const stored = [threadId, theirs.viewId, theirs.exportId, theirs.patternId, theirs.packId, theirs.runId, theirs.unsavedRunId, theirs.deletedInvestigation.id, 'A view', 'A ring of one'];
    expect(stored.filter((marker) => answer.body.includes(marker))).toEqual([]);
  });

  it('has a call or a reason for every route of the application', async () => {
    const { installation, theirs } = await ownerAndAdministrator();
    const routes = registeredRoutesOf(installation.app).filter((route) => route.method !== 'HEAD').map((route) => `${route.method} ${route.url}`);
    const calls = [...CALLS, ...ADMINISTRATOR_EXTRA].map(([name, callOf]) => callOf(targetOf(name, theirs), (real) => real));
    expect(unregistered(routes, calls, ROUTES_WITHOUT_A_CALL)).toEqual({ routes: [], reasons: [] });
    expect(unregistered([...routes, 'GET /v1/investigations/:id/made-up'], calls, ROUTES_WITHOUT_A_CALL).routes).toEqual(['GET /v1/investigations/:id/made-up']);
  });

  it('is never in a list of the Administrator\'s own: views, chats, packs or investigations', async () => {
    const { installation, owner, administrator, theirs } = await ownerAndAdministrator();
    const thread = randomUUID();
    await installation.sql('INSERT INTO assistant_threads (id, investigation_id, user_id, created_at, last_turn_at) VALUES ($1, $2, $3, now(), now())', [thread, theirs.investigationId, owner.userId]);
    const listOf = async (session: Session, url: string) => (await succeeds(installation, session, { method: 'GET', url })).body;
    const ids = [theirs.investigationId, theirs.viewId, theirs.packId, theirs.patternId, thread];
    for (const url of ['/v1/investigations', '/v1/views', '/v1/assistant/threads', '/v1/evidence-packs', '/v1/patterns?sourceId=demo']) {
      const answered = await listOf(administrator, url);
      expect(ids.filter((id) => answered.includes(id)), url).toEqual([]);
    }
    for (const [url, id] of [['/v1/investigations', theirs.investigationId], ['/v1/views', theirs.viewId], ['/v1/assistant/threads', theirs.investigationId], ['/v1/evidence-packs', theirs.packId]] as const) {
      expect(await listOf(owner, url), url).toContain(id);
    }
  });
});
