import { adminOverviewResponseSchema, adminSourcesResponseSchema, adminUsersResponseSchema, edgeRefSegmentOf, meResponseSchema, pathSegmentOf, readyResponseSchema, sourceLinkSegmentOf, sourcesResponseSchema } from '@neburyx/contracts';
import { describe, expect, it, vi } from 'vitest';
import { registeredRoutesOf } from '../app.js';
import { useInstallations, type Installation, type Sent, type Session } from '../testing/installation.js';
import { initialDraftDocuments } from '../investigations/draft.js';

const install = useInstallations({ forgetCodeStatement: 'UPDATE local_credentials SET totp_last_step = NULL WHERE user_id = $1' });

const KNOWN = 'demo';
const UNKNOWN = 'nowhere';
const WIDGET = { entityType: 'widget', stableId: 'W-1' };
const GIZMO = { entityType: 'gizmo', stableId: 'gizmo-one' };
const NO_SUCH = '01a27c1e-0000-7000-8000-000000000000';
const DEFINITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] };
let keys = 0;
/** A new key for each call, so that a call is never taken for a replay or a change of an earlier one. */
const newKey = (): Readonly<Record<string, string>> => ({ 'idempotency-key': `grant-parity-key-${(keys += 1)}` });

interface Path {
  readonly label: string;
  readonly send: (sourceId: string, key?: Readonly<Record<string, string>>) => Sent;
  /** Set on a route that answers a repeated call under its own rule: the same key again after the grant is gone. */
  readonly keyed?: true;
  /** Whether the call of a person with a grant reaches the source. */
  readonly reads: boolean;
  /** Set where the request is valid as sent but a later check of what it asks for refuses it, after the access check. */
  readonly refusedLater?: true;
}

const post = (url: string, payload: object, headers?: Readonly<Record<string, string>>): Sent => ({ method: 'POST', url, payload, ...(headers === undefined ? {} : { headers }) });

/** Each route of a person that names a source in its path or its body, with a valid request for it. */
const PATHS: readonly Path[] = [
  { label: 'POST /v1/search/entities', reads: true, send: (sourceId) => post('/v1/search/entities', { sourceId, text: 'W-1' }) },
  { label: 'POST /v1/search/entities/more', reads: false, send: (sourceId) => post('/v1/search/entities/more', { sourceId, text: 'W-1', group: 'exact', cursor: 'x' }) },
  { label: 'POST /v1/graph/expand', reads: true, send: (sourceId) => post('/v1/graph/expand', { sourceId, ref: WIDGET, neighborTypes: ['gizmo'] }) },
  { label: 'POST /v1/graph/paths', reads: true, send: (sourceId) => post('/v1/graph/paths', { sourceId, from: WIDGET, to: GIZMO, relTypes: ['LINKS'], maxHops: 2, limit: 5 }) },
  { label: 'POST /v1/graph/coverage', reads: false, send: (sourceId) => post('/v1/graph/coverage', { sourceId, entities: [{ ref: { sourceId, ...WIDGET }, loadedRelationships: 0, loadedQuality: 'exact' }] }) },
  { label: 'POST /v1/graph/preview-expansion', reads: true, send: (sourceId) => post('/v1/graph/preview-expansion', { sourceId, ref: WIDGET }) },
  { label: 'POST /v1/graph/derived-neighbors', reads: false, send: (sourceId) => post('/v1/graph/derived-neighbors', { sourceId, ref: WIDGET }) },
  { label: 'POST /v1/graph/read-refs', reads: true, send: (sourceId) => post('/v1/graph/read-refs', { sourceId, entities: [{ sourceId, ...WIDGET }], edges: [], aggregates: [], derived: [] }) },
  { label: 'POST /v1/entities/lookup', reads: true, send: (sourceId) => post('/v1/entities/lookup', { sourceId, ref: WIDGET }) },
  { label: 'GET /v1/entities/:sourceId/:entityType/:stableId', reads: true, send: (sourceId) => ({ method: 'GET', url: `/v1/entities/${sourceId}/widget/${pathSegmentOf('W-1')}` }) },
  { label: 'GET /v1/edges/:ref', reads: false, refusedLater: true, send: (sourceId) => ({ method: 'GET', url: `/v1/edges/${encodeURIComponent(edgeRefSegmentOf({ sourceId, type: 'LINKS', from: 'widget', to: 'gizmo', stableId: 'L-1' }))}` }) },
  { label: 'GET /v1/source-links/:ref', reads: true, send: (sourceId) => ({ method: 'GET', url: `/v1/source-links/${encodeURIComponent(sourceLinkSegmentOf({ form: 'entity', ref: { sourceId, ...WIDGET } }))}`, headers: { accept: 'application/json' } }) },
  { label: 'POST /v1/templates/:id/run', reads: false, refusedLater: true, send: (sourceId, key) => post('/v1/templates/shared-attribute/run', { sourceId, params: {} }, key ?? newKey()) },
  { label: 'POST /v1/patterns/run', reads: true, keyed: true, send: (sourceId, key) => post('/v1/patterns/run', { sourceId, definition: DEFINITION, anchor: WIDGET }, key ?? newKey()) },
  { label: 'POST /v1/patterns/preview', reads: true, send: (sourceId) => post('/v1/patterns/preview', { sourceId, definition: DEFINITION }) },
  { label: 'POST /v1/patterns/validate', reads: false, send: (sourceId) => post('/v1/patterns/validate', { sourceId, definition: DEFINITION }) },
  { label: 'GET /v1/patterns', reads: false, send: (sourceId) => ({ method: 'GET', url: `/v1/patterns?sourceId=${sourceId}` }) },
  { label: 'POST /v1/patterns', reads: false, keyed: true, send: (sourceId, key) => post('/v1/patterns', { sourceId, kind: 'definition', name: 'A pattern', definition: DEFINITION }, key ?? newKey()) },
  { label: 'POST /v1/investigations', reads: true, send: (sourceId) => post('/v1/investigations', { sourceId, entity: { sourceId, ...WIDGET } }) },
  { label: 'POST /v1/ask', reads: false, refusedLater: true, send: (sourceId) => post('/v1/ask', { sourceId, question: 'who is W-1' }) },
  { label: 'POST /v1/sources/:id/test', reads: false, send: (sourceId) => ({ method: 'POST', url: `/v1/sources/${sourceId}/test` }) },
];

/** A type whose stable ID is personal data: a masked raw value of it is refused from the mapping, which would say that the source and its type exist. */
const KEYED_TYPE = { type: 'sprocket', label: 'Sprocket', stable_id: 'sprocketId', pii: ['sprocketId'] };
const RAW_VALUE = { entityType: KEYED_TYPE.type, value: 'raw-value-one' };
const RAW_VALUE_PATHS: readonly Pick<Path, 'label' | 'send'>[] = [
  { label: 'POST /v1/entities/lookup', send: (sourceId) => post('/v1/entities/lookup', { sourceId, value: RAW_VALUE, mask: true }) },
  { label: 'POST /v1/investigations', send: (sourceId) => post('/v1/investigations', { sourceId, entity: { sourceId, ...RAW_VALUE }, mask: true }) },
];

/** Routes that describe one source and read nothing: a source with no grant answers as one that is not configured, and nothing is recorded. */
const DESCRIPTIONS: readonly (Pick<Path, 'label' | 'send'> & { readonly action: string })[] = [
  { label: 'GET /v1/sources/:id/profile', action: 'source.profile', send: (sourceId) => ({ method: 'GET', url: `/v1/sources/${sourceId}/profile` }) },
  { label: 'GET /v1/templates', action: 'template.list', send: (sourceId) => ({ method: 'GET', url: `/v1/templates?sourceId=${sourceId}` }) },
];

/** Routes that list sources, with the ids each answer names. */
const LISTS: readonly { readonly label: string; readonly url: string; readonly ids: (body: unknown) => readonly string[] }[] = [
  { label: 'GET /v1/me', url: '/v1/me', ids: (body) => meResponseSchema.parse(body).sources.map((source) => source.sourceId) },
  { label: 'GET /v1/sources', url: '/v1/sources', ids: (body) => sourcesResponseSchema.parse(body).items.map((source) => source.id) },
];

interface InvestigationCase {
  readonly label: string;
  readonly send: (investigationId: string, key: Readonly<Record<string, string>>) => Sent;
}

/** Routes that take a saved investigation and reach its source: the answer for one of a source with no grant is the answer for an investigation that does not exist. */
const INVESTIGATION_CASES: readonly InvestigationCase[] = [
  { label: 'GET /v1/investigations/:id', send: (id) => ({ method: 'GET', url: `/v1/investigations/${id}` }) },
  { label: 'POST /v1/investigations/:id/evidence-packs', send: (id, key) => post(`/v1/investigations/${id}/evidence-packs`, {}, key) },
  { label: 'POST /v1/assistant/turns', send: (id) => post('/v1/assistant/turns', { sourceId: KNOWN, investigationId: id, message: 'hello', viewElementKeys: [] }) },
  { label: 'POST /v1/investigations/:id/exports', send: (id, key) => post(`/v1/investigations/${id}/exports`, { kind: 'view', format: 'json', entities: [{ sourceId: KNOWN, ...WIDGET }] }, key) },
];

const OWN_WORK = 'the person’s own stored work of an assistant, an agent, a screening or a file: what is shown of it after a grant is lost is a later feature';
const RUN_REFUSED = 'a run of a source with no grant answers as a run that does not exist, with one denied event; proved by the run routes’ cases in `profile/agent-start.test.ts`';
const VIEW = '01a27c1e-0000-7000-8000-000000000001';
const DRAFT = { notes: null, ...initialDraftDocuments({ entityType: 'widget', stableId: 'W-1' }) };

/** Each route that answers or changes a saved investigation or a view of one. */
const SAVED_WORK: readonly InvestigationCase[] = [
  { label: 'PUT /v1/investigations/:id', send: (id) => ({ method: 'PUT', url: `/v1/investigations/${id}`, payload: { title: 'Another title', expectedVersion: 1 } }) },
  { label: 'DELETE /v1/investigations/:id', send: (id) => ({ method: 'DELETE', url: `/v1/investigations/${id}`, headers: { 'if-match': '"1"' } }) },
  { label: 'PUT /v1/investigations/:id/draft', send: (id) => ({ method: 'PUT', url: `/v1/investigations/${id}/draft`, headers: { 'if-match': '"1"' }, payload: DRAFT }) },
  { label: 'POST /v1/investigations/:id/status', send: (id) => post(`/v1/investigations/${id}/status`, { status: 'closed', expectedVersion: 1 }) },
  { label: 'POST /v1/investigations/:id/restore', send: (id) => post(`/v1/investigations/${id}/restore`, { expectedVersion: 1 }) },
  { label: 'GET /v1/investigations/:id/views', send: (id) => ({ method: 'GET', url: `/v1/investigations/${id}/views` }) },
  { label: 'POST /v1/investigations/:id/views', send: (id) => post(`/v1/investigations/${id}/views`, { name: 'A view', notes: null }, { 'if-match': '"1"' }) },
  { label: 'PUT /v1/investigations/:id/views/:viewId', send: (id) => ({ method: 'PUT', url: `/v1/investigations/${id}/views/${VIEW}`, headers: { 'if-match': '"1"' }, payload: { name: 'Another view' } }) },
  { label: 'POST /v1/investigations/:id/views/:viewId/delete', send: (id) => post(`/v1/investigations/${id}/views/${VIEW}/delete`, {}, { 'if-match': '"1"' }) },
  { label: 'POST /v1/investigations/:id/views/:viewId/restore', send: (id) => ({ method: 'POST', url: `/v1/investigations/${id}/views/${VIEW}/restore`, headers: { 'if-match': '"1"' } }) },
  { label: 'GET /v1/investigations/:id/draft/ai-notes', send: (id) => ({ method: 'GET', url: `/v1/investigations/${id}/draft/ai-notes?mask=true` }) },
  { label: 'GET /v1/investigations/:id/screenings/:screeningId', send: (id) => ({ method: 'GET', url: `/v1/investigations/${id}/screenings/${VIEW}` }) },
  { label: 'GET /v1/investigations/:id/checked-list', send: (id) => ({ method: 'GET', url: `/v1/investigations/${id}/checked-list` }) },
  { label: 'GET /v1/assistant/investigations/:id/thread', send: (id) => ({ method: 'GET', url: `/v1/assistant/investigations/${id}/thread` }) },
  { label: 'POST /v1/assistant/investigations/:id/thread/clear', send: (id) => post(`/v1/assistant/investigations/${id}/thread/clear`, {}) },
];
const REACHES_SOURCE = 'reaches the source through the check of the host (`access.require` or the `sourceReadable` of the extension mount); no case here, so it is not proved end to end';

/** Routes that have a case of their own in the saved-investigation test below. */
const RUN_BELOW: Readonly<Record<string, string>> = {
  'POST /v1/patterns/:id/run': 'a saved pattern of a source with no grant answers as a pattern that does not exist',
  'GET /v1/investigations/:id/oversight': 'an administrator without the grant of another person’s investigation is answered as for one that does not exist',
  'GET /v1/admin/sources': 'an Administrator’s table holds a source only while they hold its grant, and reads no source',
  'GET /v1/admin/overview': 'the overview lists a change of a source only while the Administrator holds its grant, and reads no source',
  'GET /v1/admin/users': 'an Administrator’s user directory names a source only while they hold its grant, and reads no source',
  'GET /v1/admin/invites': 'lists invites and reads no source',
  'DELETE /v1/admin/invites/:id': 'takes back one invite and reads no source; who is refused is proved in `identity/user-invites.integration.test.ts`',
};

/** Routes that reach a source and have no case in this file, with the reason; each is listed so that a new route cannot go unnoticed. */
const NOT_RUN_HERE: Readonly<Record<string, string>> = {
  'POST /v1/ask/continue': REACHES_SOURCE,
  'POST /v1/summary': 'the case summary is off in this installation, so it answers before it reaches the source',
  'POST /v1/assistant/threads/lookup': REACHES_SOURCE,
  'POST /v1/agent/investigations/:id/runs': REACHES_SOURCE,
  'POST /v1/agent/investigations/:id/runs/:runId/continuation': REACHES_SOURCE,
  'POST /v1/investigations/:id/checked-lists': REACHES_SOURCE,
  'POST /v1/investigations/:id/draft/ai-notes': REACHES_SOURCE,
  'POST /v1/lookup/prepare': REACHES_SOURCE,
  'POST /v1/lookup/send': REACHES_SOURCE,
  'POST /v1/lookup/deny': REACHES_SOURCE,
  'POST /v1/patterns/:id/copy': REACHES_SOURCE,
  'PUT /v1/patterns/:id': REACHES_SOURCE,
  'DELETE /v1/patterns/:id': REACHES_SOURCE,
  'GET /v1/evidence-packs/:id': 'the pack read refuses with its own reason when the grant is gone (`pack-routes.ts`); not run end to end here',
  'GET /v1/evidence-packs/:id/download': 'the pack download refuses with its own reason when the grant is gone (`pack-routes.ts`); not run end to end here',
  'GET /v1/admin/policies/limits': 'reads no source; that a source with no grant answers as one that is not configured is proved in `registry/admin-limits.test.ts`, with the refusal of every other role',
  'PUT /v1/admin/policies/limits': 'saves to the application’s own database and reads nothing of the source; that a source with no grant is refused as not found, with one denied event and nothing saved, is proved in `registry/admin-limits.test.ts`',
  'GET /v1/admin/audit': 'reads no source; that no event of a source with no grant is shown is proved in `audit/admin-view.integration.test.ts`, and the refusal of every other role in `audit/admin-view-route.test.ts`',
  'POST /v1/admin/audit/exports': 'makes a file of what the audit log lists for the Administrator: that no event of a source with no grant is in it is proved in `audit/admin-export.integration.test.ts`',
};

/** Routes of a person that name no source and read none, with the reason. */
const NAMES_NO_SOURCE: Readonly<Record<string, string>> = {
  'POST /v1/auth/logout': 'ends the session',
  'POST /v1/me/password': 'the person’s own password',
  'POST /v1/auth/links/verify': 'checks the signature and the expiry of a link: the source a link names is not looked up, so the answer is the same whatever the person is granted',
  'GET /v1/me/preferences': 'the person’s own preferences',
  'PUT /v1/me/preferences': 'the person’s own preferences',
  'GET /v1/watchlists': 'the watchlists of the mapping',
  'GET /v1/agent/plan': 'the plan of the agent',
  'GET /v1/ai/status': 'whether the AI features are on',
  'GET /v1/lookup/destinations': 'the destinations of the mapping',
  'GET /v1/investigations': 'the person’s own list, and with `oversight` an administrator’s list of everyone’s (readable sources only, proved in the other-paths cases)',
  'GET /v1/views': 'the person’s own list',
  'GET /v1/evidence-packs': 'the person’s own list',
  'GET /v1/evidence-packs/status': 'whether evidence packs are on',
  'GET /v1/assistant/threads': 'the person’s own list',
  'GET /v1/exports/:id/download': 'an export the person made while they held the grant: refused as `access-changed`, proved in the saved-investigation case below',
  'GET /v1/investigations/:id/evidence-packs': OWN_WORK,
  'GET /v1/agent/investigations/:id/runs/:runId': RUN_REFUSED,
  'GET /v1/agent/investigations/:id/runs/:runId/checked-list': RUN_REFUSED,
  'GET /v1/agent/investigations/:id/runs/:runId/continuation': RUN_REFUSED,
  'GET /v1/agent/investigations/:id/runs/:runId/result': RUN_REFUSED,
  'POST /v1/agent/investigations/:id/runs/:runId/cancel': RUN_REFUSED,
  'GET /v1/exports/:id': OWN_WORK,
  'GET /v1/admin/ai-data': 'what the AI features are configured to use: who is refused is proved in `identity/admin-settings.integration.test.ts`',
  'POST /v1/admin/ai-data/connection-test': 'whether the configured models answer: who is refused is proved in `settings/connection-test.test.ts`',
  'GET /v1/admin/settings': 'the switches of the console: who is refused is proved in `identity/admin-settings.integration.test.ts`',
  'PUT /v1/admin/settings/:key': 'writes a switch of the console: who is refused, and that nothing is then written, is proved in `identity/admin-settings.integration.test.ts`',
  'GET /v1/admin/users/:id/grants': 'an Administrator names every configured source there to assign it, holding no grant of it, and no source is read; who is refused is proved in `identity/person-grants.integration.test.ts`',
  'PUT /v1/admin/users/:id/grants': 'changes who holds a grant and reads no source; who is refused, and that nothing is then written, is proved in `identity/person-grants.integration.test.ts`',
  'PUT /v1/admin/users/:id/role': 'changes the role of an account and reads no source; who is refused, and that nothing is then written, is proved in `identity/admin-roles.integration.test.ts`',
  'POST /v1/admin/users/:id/reset-password': 'makes a recovery link for an account and reads no source; who is refused, and that nothing is then written, is proved in `identity/admin-recovery.integration.test.ts`',
  'POST /v1/admin/users/:id/reset-mfa': 'makes a recovery link for an account and reads no source; who is refused, and that nothing is then written, is proved in `identity/admin-recovery.integration.test.ts`',
  'POST /v1/admin/users/:id/disable': 'disables an account and reads no source; who is refused, and that nothing is then written, is proved in `identity/admin-status.integration.test.ts`',
  'POST /v1/admin/users/:id/enable': 'enables an account and reads no source; who is refused, and that nothing is then written, is proved in `identity/admin-status.integration.test.ts`',
  'POST /v1/admin/users/:id/transfer-investigations': 'moves investigations between accounts and reads no source; who is refused, and that nothing is then written, is proved in `identity/admin-transfer.integration.test.ts`',
  'GET /v1/admin/teams': 'lists teams, which give no access, and reads no source',
  'GET /v1/admin/teams/:id/members': 'lists the people in a team, and reads no source; a person’s grants are not in it',
  'POST /v1/admin/teams': 'changes a team, which gives no access, and reads no source; who is refused is proved in `identity/admin-teams.integration.test.ts`',
  'PUT /v1/admin/teams/:id': 'changes a team, which gives no access, and reads no source; who is refused is proved in `identity/admin-teams.integration.test.ts`',
  'DELETE /v1/admin/teams/:id': 'changes a team, which gives no access, and reads no source; who is refused is proved in `identity/admin-teams.integration.test.ts`',
  'POST /v1/admin/teams/:id/members': 'changes who is in a team, which gives no access, and reads no source; who is refused is proved in `identity/admin-teams.integration.test.ts`',
  'DELETE /v1/admin/teams/:id/members/:userId': 'changes who is in a team, which gives no access, and reads no source; who is refused is proved in `identity/admin-teams.integration.test.ts`',
  'POST /v1/admin/users': 'makes an invite and reads no source; who is refused, and that nothing is then written, is proved in `identity/user-invites.integration.test.ts`',
};

function plain(answer: { readonly statusCode: number; readonly body: string; readonly headers: Readonly<Record<string, unknown>> }) {
  const body = answer.body.replace(/"traceId":"[^"]*"/g, '"traceId":"-"');
  return { status: answer.statusCode, body, cache: answer.headers['cache-control'], type: answer.headers['content-type'], replay: answer.headers['idempotent-replay'] };
}

async function setUp(options: Parameters<typeof install>[1] = {}): Promise<{ installation: Installation; person: Session; grant: () => Promise<unknown>; revoke: () => Promise<unknown> }> {
  const installation = await install('user_based', options);
  const person = await installation.signIn(installation.people.first);
  const grant = () => installation.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'demo', $1) ON CONFLICT DO NOTHING", [person.userId]);
  const revoke = () => installation.sql("DELETE FROM source_grants WHERE user_id = $1 AND source_id = 'demo'", [person.userId]);
  return { installation, person, grant, revoke };
}

/** The events of denied calls, once the events still queued are written. */
const deniedEvents = async (installation: Installation, person: Session): Promise<readonly string[]> => {
  await vi.waitFor(async () => expect(readyResponseSchema.parse((await installation.call(undefined, { method: 'GET', url: '/readyz' })).json()).audit.queued).toBe(0), { timeout: 10_000 });
  return (await installation.sql("SELECT action, result, source_id FROM audit_events WHERE actor_id = $1 AND result = 'denied' ORDER BY at, id", [person.userId])).map((row) => JSON.stringify([row['action'], row['result'], row['source_id'] ?? null]));
};

describe('a source with no grant', () => {
  it('has a case for every route that names a source, and every other route says why it has none', async () => {
    const { installation } = await setUp();
    const principal = registeredRoutesOf(installation.app).filter((route) => route.permission === 'principal' && route.method !== 'HEAD');
    const labels = principal.map((route) => `${route.method} ${route.url}`);
    const cases = [...PATHS, ...DESCRIPTIONS, ...LISTS, ...INVESTIGATION_CASES, ...SAVED_WORK].map((each) => each.label);
    const named = new Set([...cases, ...Object.keys(NAMES_NO_SOURCE), ...Object.keys(NOT_RUN_HERE), ...Object.keys(RUN_BELOW)]);
    expect([...named].length).toBe(cases.length + Object.keys(NAMES_NO_SOURCE).length + Object.keys(NOT_RUN_HERE).length + Object.keys(RUN_BELOW).length);
    const stray = labels.filter((label) => !named.has(label));
    expect(stray).toEqual([]);
    expect([...named].filter((label) => !labels.includes(label))).toEqual([]);
  });

  it.each(PATHS)('answers $label as a source that is not configured, and reads nothing', async ({ label, send, refusedLater }) => {
    const { installation, person, grant, revoke } = await setUp();
    await grant();
    const held = plain(await installation.call(person, send(KNOWN)));
    if (refusedLater !== true) expect(held.status, held.body).not.toBe(400);

    const eventsBefore = (await deniedEvents(installation, person)).length;
    const unknownReads = installation.executor.calls.length;
    const unknown = plain(await installation.call(person, send(UNKNOWN)));
    const unknownEvents = (await deniedEvents(installation, person)).slice(eventsBefore);
    expect(installation.executor.calls.length).toBe(unknownReads);

    await revoke();
    const afterUnknown = (await deniedEvents(installation, person)).length;
    const ungrantedReads = installation.executor.calls.length;
    const ungranted = plain(await installation.call(person, send(KNOWN)));
    const ungrantedEvents = (await deniedEvents(installation, person)).slice(afterUnknown);
    expect(installation.executor.calls.length).toBe(ungrantedReads);

    expect(ungranted).toEqual(unknown);
    expect(ungrantedEvents.map((event) => JSON.parse(event)[0])).toEqual(unknownEvents.map((event) => JSON.parse(event)[0]));
    expect(ungrantedEvents).toHaveLength(1);
    expect(unknownEvents).toHaveLength(1);

    await grant();
    const deniedBefore = (await deniedEvents(installation, person)).length;
    await installation.call(person, send(KNOWN));
    expect(await deniedEvents(installation, person)).toHaveLength(deniedBefore);
  });

  it.each(PATHS.filter((path) => path.keyed === true))('answers the same key again for $label as it does for a source that is not configured, once the grant is gone', async ({ send }) => {
    const { installation, person, grant, revoke } = await setUp();
    await grant();
    const keyHeld = newKey();
    const keyUnknown = newKey();
    expect((await installation.call(person, send(KNOWN, keyHeld))).statusCode).not.toBe(400);
    await installation.call(person, send(UNKNOWN, keyUnknown));
    await revoke();
    const reads = installation.executor.calls.length;
    const replayed = plain(await installation.call(person, send(KNOWN, keyHeld)));
    const unknown = plain(await installation.call(person, send(UNKNOWN, keyUnknown)));
    expect(installation.executor.calls.length).toBe(reads);
    expect(replayed).toEqual(unknown);
    expect([403, 404]).toContain(replayed.status);
  });

  it.each(PATHS.filter((path) => path.keyed === true))('answers the same key again for $label as it does for a source that is not configured, to a person without the grant from the start', async ({ send }) => {
    const { installation, person, revoke } = await setUp();
    await revoke();
    const keyHeld = newKey();
    const keyUnknown = newKey();
    await installation.call(person, send(KNOWN, keyHeld));
    await installation.call(person, send(UNKNOWN, keyUnknown));
    const known = plain(await installation.call(person, send(KNOWN, keyHeld)));
    expect(known).toEqual(plain(await installation.call(person, send(UNKNOWN, keyUnknown))));
  });

  it.each(PATHS.filter((path) => path.reads))('answers $label as a source that is not configured when the grant is on a source that is not in the mapping, and reads nothing', async ({ send }) => {
    const { installation, person } = await setUp();
    await installation.sql("INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('retired', 'retired', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')");
    await installation.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'retired', $1)", [person.userId]);
    const reads = installation.executor.calls.length;
    const retired = plain(await installation.call(person, send('retired')));
    const unknown = plain(await installation.call(person, send(UNKNOWN)));
    expect(installation.executor.calls.length).toBe(reads);
    expect(retired).toEqual(unknown);
    expect((await installation.sql("SELECT 1 FROM source_grants WHERE user_id = $1 AND source_id = 'retired'", [person.userId])).length).toBe(1);
  });
});

describe('a masked raw value that names a source with no grant', () => {
  it.each(RAW_VALUE_PATHS)('answers $label as a source that is not configured, records the one denied event of the route and reads nothing', async ({ send }) => {
    const { installation, person, grant, revoke } = await setUp({ moreEntities: [KEYED_TYPE] });
    await grant();
    expect((await installation.call(person, send(KNOWN))).statusCode).toBe(400);

    await revoke();
    const reads = installation.executor.calls.length;
    const before = (await deniedEvents(installation, person)).length;
    const unknown = plain(await installation.call(person, send(UNKNOWN)));
    const unknownEvents = (await deniedEvents(installation, person)).slice(before);
    const ungranted = plain(await installation.call(person, send(KNOWN)));
    const ungrantedEvents = (await deniedEvents(installation, person)).slice(before + unknownEvents.length);

    expect(ungranted).toEqual(unknown);
    expect(ungranted.status).toBe(404);
    expect(ungrantedEvents).toEqual([JSON.stringify(['entity.load', 'denied', KNOWN])]);
    expect(unknownEvents).toEqual([JSON.stringify(['entity.load', 'denied', null])]);
    expect(installation.executor.calls.length).toBe(reads);
  });
});

describe('what describes a source with no grant', () => {
  it.each(DESCRIPTIONS)('answers $label as for a source that is not configured, records each refusal as denied, and answers once the grant is back', async ({ send, action }) => {
    const { installation, person, grant, revoke } = await setUp();
    await revoke();
    const before = (await deniedEvents(installation, person)).length;
    const unknown = plain(await installation.call(person, send(UNKNOWN)));
    expect(plain(await installation.call(person, send(KNOWN)))).toEqual(unknown);
    expect(unknown.status).toBe(404);
    expect((await deniedEvents(installation, person)).slice(before)).toEqual([JSON.stringify([action, 'denied', null]), JSON.stringify([action, 'denied', KNOWN])]);
    await grant();
    expect((await installation.call(person, send(KNOWN))).statusCode).toBe(200);
  });

  it.each(LISTS)('leaves it out of $label while there is no grant', async ({ url, ids }) => {
    const { installation, person, grant, revoke } = await setUp();
    const listed = async () => ids((await installation.call(person, { method: 'GET', url })).json());
    await revoke();
    expect(await listed()).toEqual([]);
    await grant();
    expect(await listed()).toEqual([KNOWN]);
    await revoke();
    expect(await listed()).toEqual([]);
  });
});

describe('the Administrator’s table of sources', () => {
  it('leaves a source out while there is no grant, and reads no source', async () => {
    const { installation, person, grant, revoke } = await setUp();
    await installation.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    const reads = installation.executor.calls.length;
    const listed = async () => adminSourcesResponseSchema.parse((await installation.call(person, { method: 'GET', url: '/v1/admin/sources' })).json()).items.map((source) => source.id);
    await revoke();
    expect(await listed()).toEqual([]);
    await grant();
    expect(await listed()).toEqual([KNOWN]);
    await revoke();
    expect(await listed()).toEqual([]);
    expect(installation.executor.calls.length).toBe(reads);
  });
});

describe('the Administrator’s user directory', () => {
  it('names a source on no account while there is no grant, and reads no source', async () => {
    const { installation, person, grant, revoke } = await setUp();
    await installation.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    const reads = installation.executor.calls.length;
    const named = async () => [...new Set(adminUsersResponseSchema.parse((await installation.call(person, { method: 'GET', url: '/v1/admin/users' })).json()).items.flatMap((user) => user.sources.map((source) => source.sourceId)))];
    // a second account holds the source throughout, so only the caller’s own grant can hide it
    await installation.signIn(installation.people.second);
    await revoke();
    expect(await named()).toEqual([]);
    await grant();
    expect(await named()).toEqual([KNOWN]);
    await revoke();
    expect(await named()).toEqual([]);
    expect(installation.executor.calls.length).toBe(reads);
  });
});

describe('the overview of the console', () => {
  it('lists a change of a source only while there is a grant, and reads no source', async () => {
    const { installation, person, grant, revoke } = await setUp();
    await installation.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    // a minute ahead, so that it is the newest change whatever setting the installation up wrote itself
    await installation.sql("INSERT INTO audit_events (id, at, actor_id, actor_role, action, result, source_id, trace_id) VALUES (gen_random_uuid(), now() + interval '1 minute', $1, 'administrator', 'admin.limits.update', 'success', 'demo', 'parity')", [person.userId]);
    const reads = installation.executor.calls.length;
    const named = async () => adminOverviewResponseSchema.parse((await installation.call(person, { method: 'GET', url: '/v1/admin/overview' })).json()).recentChanges?.flatMap((change) => (change.source === null ? [] : [change.source.id]));
    await revoke();
    expect(await named()).toEqual([]);
    await grant();
    expect(await named()).toEqual([KNOWN]);
    await revoke();
    expect(await named()).toEqual([]);
    expect(installation.executor.calls.length).toBe(reads);
  });
});

describe('a saved investigation of a source with no grant', () => {
  it('is left out of the list, cannot be read or exported, and reads nothing', async () => {
    const { installation, person, grant, revoke } = await setUp();
    await grant();
    const made = await installation.call(person, post('/v1/investigations', { sourceId: KNOWN, entity: { sourceId: KNOWN, ...WIDGET } }));
    expect(made.statusCode, made.body).toBe(201);
    const id = String((made.json() as { investigation: { id: string } }).investigation.id);
    const listed = async (): Promise<number> => (await installation.call(person, { method: 'GET', url: '/v1/investigations' }).then((answer) => (answer.json() as { items: unknown[] }).items)).length;
    expect(await listed()).toBe(1);
    const made2 = await installation.call(person, post(`/v1/investigations/${id}/exports`, { kind: 'view', format: 'json', entities: [{ sourceId: KNOWN, ...WIDGET }] }, newKey()));
    expect(made2.statusCode, made2.body).toBe(201);
    for (const { label, send } of INVESTIGATION_CASES) {
      if (label.endsWith('/exports')) continue;
      expect((await installation.call(person, send(id, newKey()))).statusCode, `${label} with the grant`).not.toBe(404);
    }
    const saved = await installation.call(person, post('/v1/patterns', { sourceId: KNOWN, kind: 'definition', name: 'Saved pattern', definition: DEFINITION }, newKey()));
    expect(saved.statusCode, saved.body).toBe(201);
    const patternId = String((saved.json() as { id: string }).id);
    const run = (patternIdToRun: string, key: Readonly<Record<string, string>>) => post(`/v1/patterns/${patternIdToRun}/run`, { anchor: WIDGET }, key);
    expect((await installation.call(person, run(patternId, newKey()))).statusCode).not.toBe(404);
    const exportId = String((made2.json() as { export?: { id: string }; id?: string }).export?.id ?? (made2.json() as { id?: string }).id);

    await revoke();
    const reads = installation.executor.calls.length;
    expect(await listed()).toBe(0);
    for (const { label, send } of INVESTIGATION_CASES) {
      const ungranted = plain(await installation.call(person, send(id, newKey())));
      const missing = plain(await installation.call(person, send(NO_SUCH, newKey())));
      expect({ label, ...ungranted }).toEqual({ label, ...missing });
      expect(ungranted.status).toBe(404);
    }
    const savedRun = plain(await installation.call(person, run(patternId, newKey())));
    const missingRun = plain(await installation.call(person, run(NO_SUCH, newKey())));
    expect(savedRun).toEqual(missingRun);
    const exported = await installation.call(person, post(`/v1/investigations/${id}/exports`, { kind: 'view', format: 'json' }, newKey()));
    expect(exported.statusCode, exported.body).toBe(404);
    // an export the person made while they held the grant keeps its own refusal: it is their earlier work, so the source is known to them
    const download = await installation.call(person, { method: 'GET', url: `/v1/exports/${exportId}/download` });
    expect(download.statusCode, download.body).toBe(403);
    expect(download.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(installation.executor.calls.length).toBe(reads);

    expect(await deniedEvents(installation, person)).toContainEqual(JSON.stringify(['investigation.open', 'denied', KNOWN]));
    const stored = async (): Promise<string> => JSON.stringify([await installation.sql('SELECT * FROM investigations ORDER BY id'), await installation.sql('SELECT * FROM saved_views ORDER BY id')]);
    const before = await stored();
    for (const { label, send } of SAVED_WORK) {
      const ungranted = plain(await installation.call(person, send(id, newKey())));
      const missing = plain(await installation.call(person, send(NO_SUCH, newKey())));
      expect({ label, ...ungranted }).toEqual({ label, ...missing });
      expect({ label, status: ungranted.status }).toEqual({ label, status: 404 });
    }
    expect(await stored()).toBe(before);

    await grant();
    expect(await listed()).toBe(1);
    expect((await installation.call(person, { method: 'GET', url: `/v1/investigations/${id}` })).statusCode).toBe(200);
  });

  it('is not listed or opened under oversight by an administrator without the grant, and reads nothing', async () => {
    const { installation, person, grant, revoke } = await setUp();
    const owner = await installation.signIn(installation.people.second);
    await installation.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'demo', $1) ON CONFLICT DO NOTHING", [owner.userId]);
    const made = await installation.call(owner, post('/v1/investigations', { sourceId: KNOWN, entity: { sourceId: KNOWN, ...WIDGET } }));
    expect(made.statusCode, made.body).toBe(201);
    const id = String((made.json() as { investigation: { id: string } }).investigation.id);
    await installation.sql("UPDATE users SET role = 'administrator' WHERE id = $1", [person.userId]);
    const open = (target: string): Sent => ({ method: 'GET', url: `/v1/investigations/${target}/oversight` });
    const listed = async (): Promise<number> => (await installation.call(person, { method: 'GET', url: '/v1/investigations?oversight=true' }).then((answer) => (answer.json() as { items: unknown[] }).items)).length;

    await grant();
    expect(await listed()).toBe(1);
    const held = await installation.call(person, open(id));
    expect(held.statusCode, held.body).toBe(200);

    await revoke();
    const reads = installation.executor.calls.length;
    expect(await listed()).toBe(0);
    const ungranted = plain(await installation.call(person, open(id)));
    expect(ungranted).toEqual(plain(await installation.call(person, open(NO_SUCH))));
    expect(ungranted.status).toBe(404);
    expect(installation.executor.calls.length).toBe(reads);
  });
});

describe('the chat of a source that has since been removed', () => {
  it('is read and cleared by a signed-in person who holds its grant, with no denied event', async () => {
    const { installation, person, grant } = await setUp();
    await grant();
    const made = await installation.call(person, post('/v1/investigations', { sourceId: KNOWN, entity: { sourceId: KNOWN, ...WIDGET } }));
    expect(made.statusCode, made.body).toBe(201);
    const id = String((made.json() as { investigation: { id: string } }).investigation.id);
    await installation.sql("INSERT INTO sources (id, alias, connector, uri, database, secret_ref, config_hash, identity_hash) VALUES ('retired', 'retired', 'neo4j', 'bolt://x', 'neo4j', 'a:b', 'h', 'i')");
    await installation.sql("INSERT INTO source_grants (user_id, source_id, granted_by) VALUES ($1, 'retired', $1)", [person.userId]);
    await installation.sql("UPDATE investigations SET source_id = 'retired' WHERE id = $1", [id]);
    const before = (await deniedEvents(installation, person)).length;
    const read = await installation.call(person, { method: 'GET', url: `/v1/assistant/investigations/${id}/thread` });
    expect(read.statusCode, read.body).toBe(200);
    const cleared = await installation.call(person, post(`/v1/assistant/investigations/${id}/thread/clear`, {}));
    expect(cleared.statusCode, cleared.body).toBe(200);
    expect(await deniedEvents(installation, person)).toHaveLength(before);
  });
});
