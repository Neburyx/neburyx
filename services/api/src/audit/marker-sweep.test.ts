import { subscribe } from 'node:diagnostics_channel';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  agentRunStartResponseSchema,
  agentRunStatusResponseSchema,
  AGENT_RUN_ENDED_STATES,
  edgeRefSegmentOf,
  entityViewKey,
  expandResponseSchema,
  exportSchema,
  investigationResponseSchema,
  lookupPrepareResponseSchema,
  openInvestigationResponseSchema,
  savedPatternSchema,
  saveViewResponseSchema,
  searchResultSchema,
  sourceLinkSegmentOf,
  summaryResponseSchema,
  type AuditEvent,
  type ProfileExtension,
} from '@neburyx/contracts';
import { createScreeningRoute, createScreeningStore } from '@neburyx/ee-ask';
import { createIdentityExtension } from '@neburyx/ee-auth';
import { createCaptureRoute, createListRoutes, createPackDownloadRoute, createPackReadRoute, purgeExpiredPacks } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import { createRolePolicy } from '@neburyx/ee-policy';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import { assembleGate } from '../gate/assemble.js';
import type { SourceGateOptions } from '../gate/source-gate.js';
import { createSigner, deriveAuditPayloadKey, deriveSigningKey } from '../ask/signing-key.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { purgeDeletedInvestigations, purgeDeletedPatterns } from '../jobs/maintenance.js';
import { createLogger } from '../logger.js';
import { loadLookupConfig } from '../lookup/load.js';
import { createLookupTransport } from '../lookup/transport.js';
import { parseMapping } from '../mapping/load.js';
import { createNeo4jExecutor } from '../sources/executor.js';
import { runSourceRebindCommand } from '../source-rebind/command.js';
import { runTestSourceCommand } from '../source-test/command.js';
import { runTypeRulesCommand, type TypeRulesIo } from '../type-rules/command.js';
import { createSourceTester } from '../source-test/tester.js';
import { SCHEMA_INDEXES_ID } from '../gate/templates/schema-indexes.js';
import { communitySeams } from '../seams/community-seams.js';
import type { PolicyProvider, Principal } from '../seams/seams.js';
import { packRig } from '../testing/agent-pack-rig.js';
import { removeAgentBootFolders } from '../testing/agent-boot.js';
import { DONE, ROUTE_TO_W1, SUMMARY } from '../testing/ai-delivery-paths.js';
import { startDeliveryRig } from '../testing/ai-delivery-rig.js';
import { LOCAL_IDENTITY, memoryAppStore, memoryStoreWith } from '../testing/app-store.js';
import { removeAskFolders } from '../testing/ask-folder.js';
import { eventLog, MARKER, marked, markedSource, markerPaths } from '../testing/audit-markers.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { idleExportDeps } from '../testing/export-deps.js';
import { fakeProbeDriver } from '../testing/fake-probe-driver.js';
import { fakeDrivers } from '../testing/fake-source-driver.js';
import { sourceWith } from '../testing/gate-fixtures.js';
import { aggregateRef, el, exportWebRoot, idsOf, linkRef, startExportRig, widget, gadget } from '../testing/export-rig.js';
import { FUZZ_SOURCE, respond, startFuzzRig } from '../testing/fuzz-rig.js';
import { TestExecutor } from '../testing/gate.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { destinationOf, LOOKUP_HOST, lookupFileText, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { startStandin } from '../testing/lookup-standin.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { createMemoryAuditStore } from '../testing/memory-audit-store.js';
import { MEMORY_TRANSACTION } from '../testing/memory-transaction.js';
import { plainNode as sourceNode, plainRelationship } from '../testing/normalize-fixtures.js';
import { PACKS, repoRoot, type Pack } from '../testing/pack-fixtures.js';
import { RELATED_ENTITIES, searchMappingOf, startSearchApp } from '../testing/search-app.js';
import { searchModelOf, withOnlineIndexes } from '../testing/search-fixtures.js';
import { SSO_SECRET_ENV } from '../testing/sign-in-mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { fittingIndexes } from '../testing/fitting-schema.js';
import { fittingSchemaAnswer, SERVER_ROW, serverExecutor } from '../testing/source-tester.js';
import { makeWebRoot } from '../testing/web-root.js';
import { COMMAND_RULES, ROUTE_RULES, type AuditRule } from './route-rules.js';

/** The title value the pack rig gives every element it holds: a second marker. */
const PACK_TITLE = 'Hn604918273546';
const MARKERS = [MARKER, PACK_TITLE];

const RULES = { ...ROUTE_RULES, ...COMMAND_RULES };

/** The test that proves, over Postgres, what the sign-in routes and the account and grant commands record. */
const POSTGRES_PROOF = 'services/api/src/identity/account-event-markers.integration.test.ts';

const TURN_PROOF = 'ee/ask/src/assistant/turn-ask.test.ts';
/** The tests that prove, over Postgres, what the two database functions of the retention record. */
const RETENTION_PROOFS = { 'audit.partition.drop': 'services/api/src/audit/retention-drop.integration.test.ts', 'audit.pattern_events.purge': 'services/api/src/patterns/pattern-events-table.integration.test.ts' } as const;
const writtenByTheDatabase = (event: keyof typeof RETENTION_PROOFS): string => `the database function that removes it writes its event, and this sweep has no database; ${RETENTION_PROOFS[event]} proves it`;
const NEEDS_SIGN_IN_TABLES = `its event is written in the transaction of the account and session tables, which need Postgres; ${POSTGRES_PROOF} proves it`;
const NEEDS_ACCOUNT_TABLES = `the host command writes its event in the transaction of the account tables, which need Postgres; ${POSTGRES_PROOF} proves it`;
const NEEDS_DATABASE = 'writes no event, and needs a database or a source before it does anything';
const NO_WRITER = 'writes no event, and is given no audit writer';

/** The rules that name no event and have no scenario, and why. */
const NO_SCENARIO: Readonly<Record<string, string>> = {
  migrate: NEEDS_DATABASE,
  init: NEEDS_DATABASE,
  grants: NEEDS_DATABASE,
  'verify-audit': NEEDS_DATABASE,
  link: NO_WRITER,
  'verify-pack': NO_WRITER,
  'type-rules': NO_WRITER,
};

const because = (reason: string, rule: string, ...events: readonly string[]) => Object.fromEntries(events.map((event) => [`${rule} > ${event}`, reason]));

/** The named events the sweep does not see written as a success or a partial one, each with why. */
const NOT_WRITTEN: Readonly<Record<string, string>> = {
  ...because(writtenByTheDatabase('audit.partition.drop'), 'api', 'audit.partition.drop'),
  ...because(writtenByTheDatabase('audit.pattern_events.purge'), 'api', 'audit.pattern_events.purge'),
  ...because('a scheduled removal writes it in the transaction that deletes, which needs Postgres; jobs/thread-removal.test.ts and migrate/thread-tables.integration.test.ts pin the event', 'api', 'assistant.thread.removed'),
  ...because('a save that deletes kept chats writes it in its own transaction, which needs Postgres; identity/admin-settings.integration.test.ts pins the event', 'PUT /v1/admin/settings/:key', 'assistant.thread.removed'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/auth/local/mfa', 'auth.signin', 'auth.break_glass.signin'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/auth/local/links/redeem', 'user.invite.redeem', 'user.password_reset.redeem', 'user.authenticator_reset.redeem'),
  ...because(NEEDS_SIGN_IN_TABLES, 'GET /v1/auth/oidc/callback', 'auth.signin', 'user.role.changed', 'team.membership.changed'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/auth/logout', 'auth.signout'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/me/password', 'user.password.change'),
  ...because('its event is written in the transaction that changes the setting, which needs Postgres; identity/admin-settings.integration.test.ts pins the event', 'PUT /v1/admin/settings/:key', 'admin.settings.update'),
  ...because('its event is written in the transaction that saves the limits, which needs Postgres; identity/source-limits.integration.test.ts pins the event', 'PUT /v1/admin/policies/limits', 'admin.limits.update'),
  ...because('it needs a signed-in Administrator and a configured model; settings/connection-test.test.ts pins the events', 'POST /v1/admin/ai-data/connection-test', 'ai.connection.test_attempted', 'ai.connection.test'),
  ...because(NEEDS_SIGN_IN_TABLES, 'PUT /v1/admin/users/:id/grants', 'admin.grants.update'),
  ...because(NEEDS_SIGN_IN_TABLES, 'PUT /v1/admin/users/:id/role', 'user.role.changed', 'user.invite.revoke', 'user.recovery_link.revoke'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/admin/users/:id/reset-password', 'user.password_reset'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/admin/users/:id/reset-mfa', 'user.authenticator_reset'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/admin/users/:id/disable', 'user.disable', 'user.invite.revoke', 'user.recovery_link.revoke'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/admin/users/:id/enable', 'user.enable'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/admin/users/:id/transfer-investigations', 'user.investigations.transfer', 'investigation.transfer'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/admin/users', 'user.invite'),
  ...because(NEEDS_SIGN_IN_TABLES, 'GET /v1/admin/invites', 'user.invite.list'),
  ...because(NEEDS_SIGN_IN_TABLES, 'DELETE /v1/admin/invites/:id', 'user.invite.revoke'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/admin/teams', 'team.create'),
  ...because(NEEDS_SIGN_IN_TABLES, 'PUT /v1/admin/teams/:id', 'team.rename'),
  ...because(NEEDS_SIGN_IN_TABLES, 'DELETE /v1/admin/teams/:id', 'team.delete'),
  ...because(NEEDS_SIGN_IN_TABLES, 'POST /v1/admin/teams/:id/members', 'team.member.add'),
  ...because(NEEDS_SIGN_IN_TABLES, 'DELETE /v1/admin/teams/:id/members/:userId', 'team.member.remove'),
  ...because(NEEDS_ACCOUNT_TABLES, 'admin invite', 'user.invite'),
  ...because(NEEDS_ACCOUNT_TABLES, 'admin recovery-link', 'user.password_reset', 'user.authenticator_reset'),
  ...because(NEEDS_ACCOUNT_TABLES, 'admin disable', 'user.disable', 'user.invite.revoke', 'user.recovery_link.revoke'),
  ...because(NEEDS_ACCOUNT_TABLES, 'admin enable', 'user.enable'),
  ...because(NEEDS_ACCOUNT_TABLES, 'admin break-glass', 'user.break_glass.create', 'user.break_glass.replace', 'user.break_glass.unlock'),
  ...because(NEEDS_ACCOUNT_TABLES, 'grant', 'admin.grants.update'),
  ...because(NEEDS_ACCOUNT_TABLES, 'revoke', 'admin.grants.update'),
  ...because('the stand-in source of the probe’s run answers no schema, so the test stops before it looks for duplicates; the row of test-source proves the event', 'test-source --write-probe', 'source.stable_id_duplicates'),
  ...because(`a heavy step of this turn waits for a decision, so it offers no continue; ${TURN_PROOF} proves it`, 'POST /v1/assistant/turns', 'assistant.continue'),
  ...because('a denial is recorded with the result refused', 'POST /v1/lookup/deny', 'lookup.approval'),
  ...because('only a person something is hidden from has stored elements read again; profile/ee-thread-check.test.ts pins the event', 'GET /v1/assistant/investigations/:id/thread', 'graph.read_refs'),
  ...because('only a person something is hidden from has what a file holds read again; exports/export-download.test.ts pins the event', 'GET /v1/exports/:id', 'graph.read_refs'),
  ...because('only a person something is hidden from has what a file holds read again; exports/export-download.test.ts pins the event', 'GET /v1/exports/:id/download', 'graph.read_refs'),
  ...because('only a person something is hidden from has what a pack names read again; evidence/pack-read-route.test.ts pins the event', 'GET /v1/evidence-packs/:id', 'graph.read_refs'),
  ...because('only a person something is hidden from has what a pack names read again; evidence/pack-read-route.test.ts pins the event', 'GET /v1/evidence-packs/:id/download', 'graph.read_refs'),
  ...because('only a stored investigation of a source that changed is answered with no read; investigations/resume-and-read.test.ts pins the event', 'POST /v1/investigations', 'investigation.open'),
};

const log = eventLog();
/** The route each trace ID was asked of, so that an event is held to the row of the request that wrote it and not of a scenario that sent several. */
const routeOfTrace = new Map<string, string>();
const announces = (message: unknown): message is { readonly fastify: FastifyInstance } => typeof message === 'object' && message !== null && 'fastify' in message;
// Fastify announces every application it makes here, those of the rigs too
subscribe('fastify.initialization', (message) => {
  if (!announces(message)) return;
  message.fastify.addHook('onResponse', (request, _reply, done) => {
    const { url } = request.routeOptions;
    if (url !== undefined) routeOfTrace.set(request.id, `${request.method === 'HEAD' ? 'GET' : request.method} ${url}`);
    done();
  });
});
/** The events of each rule's own scenario. */
const ran = new Map<string, AuditEvent[]>();
/** The events of the requests made of each route with markers in its address, query, headers and body. */
const hostile = new Map<string, AuditEvent[]>();
const closing: (() => Promise<unknown>)[] = [];

const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

async function recording(into: Map<string, AuditEvent[]>, rule: string, act: () => Promise<unknown>): Promise<void> {
  const before = new Set(log.all());
  await act();
  await settle();
  into.set(rule, [...(into.get(rule) ?? []), ...log.all().filter((event) => !before.has(event))]);
}
const scenario = (rule: string, act: () => Promise<unknown>) => recording(ran, rule, act);

type App = Awaited<ReturnType<typeof startFuzzRig>>['app'];
type Method = 'GET' | 'POST' | 'PUT' | 'DELETE';
type Headers = Record<string, string>;

const send = (app: App, method: Method, url: string, payload?: object, headers: Headers = {}) => app.inject({ method, url, headers, ...(payload === undefined ? {} : { payload }) });
type Answer = Awaited<ReturnType<typeof send>>;

function ok(answer: Answer): Answer {
  expect(answer.statusCode, answer.body.slice(0, 400)).toBeLessThan(400);
  return answer;
}

let keys = 0;
const keyed = (): Headers => ({ 'idempotency-key': `${marked('key')}-${String((keys += 1)).padStart(12, '0')}` });
const ifMatch = (version: number): Headers => ({ 'if-match': `"${String(version)}"` });

const person = { ...LOCAL_IDENTITY.principal, displayName: marked('person') };
const principals = { resolve: () => Promise.resolve(person), current: () => Promise.resolve(person), again: () => Promise.resolve(person) };

const HOSTILE_HEADERS: Headers = { 'idempotency-key': marked('idempotency-key-header'), 'if-match': `"${MARKER}"`, 'user-agent': marked('agent'), 'x-trace-id': marked('trace'), 'accept-language': marked('language'), referer: `https://${MARKER}.example.test/${MARKER}` };
const HOSTILE_BODY = Object.fromEntries(['sourceId', 'entityType', 'stableId', 'text', 'question', 'message', 'title', 'name', 'notes', 'status'].map((field) => [field, marked(field)]));

/**
 * An extra, for leaks only: what it records counts towards the events of no rule. Every route of the table is asked of one application with a marker everywhere a request can hold text, once with a query, and once without
 * one for the routes that refuse any query first.
 */
async function askHostile(app: App): Promise<void> {
  for (const rule of Object.keys(ROUTE_RULES)) {
    const [method, path = ''] = rule.split(' ');
    if (method !== 'GET' && method !== 'POST' && method !== 'PUT' && method !== 'DELETE') throw new Error(`no such method: ${rule}`);
    const url = path.replace(/:(\w+)/g, (_all, name: string) => marked(name));
    await recording(hostile, rule, async () => {
      for (const query of [`?sourceId=${marked('source')}&mask=${MARKER}&${MARKER}=${encodeURIComponent(marked('query value'))}`, '']) {
        await send(app, method, `${url}${query}`, method === 'GET' || method === 'DELETE' ? undefined : HOSTILE_BODY, HOSTILE_HEADERS);
      }
    });
  }
}

const W1 = marked('W-1');
const ref = { entityType: 'widget', stableId: W1 };
const entity = { sourceId: FUZZ_SOURCE, ...ref };
const stored = { sourceId: FUZZ_SOURCE, type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId: marked('L-1') };
const invented = { entityType: marked('type'), stableId: marked('id') };
const inventedSource = marked('source');
const oneHop = { anchorType: 'widget', steps: [{ relationshipTypes: ['MADE_FROM'], direction: 'out', arrivesAt: 'gadget' }] };
const inventedHop = { anchorType: marked('type'), steps: [{ relationshipTypes: [marked('REL')], direction: 'out', arrivesAt: marked('type') }] };

/** A widget the source finds no neighbor of. */
const LONE = marked('W-lone');

const widgetNode = sourceNode(['Widget'], { widgetId: 'W-1' }, 'e-w');
const gadgetNode = sourceNode(['Gadget'], { gadgetId: 'GD-1' }, 'e-g');
const storedRow = { r: plainRelationship('MADE_FROM', widgetNode, gadgetNode, { linkId: 'L-1', recordId: 'R-1' }, 'e-l'), a: widgetNode, b: gadgetNode };

function graphSource(call: ExecuteCall): Promise<ExecuteOutcome> {
  const alone = (call.templateId.startsWith('expand') || call.templateId === 'derived-rule-run') && JSON.stringify(call.parameters).includes('W-lone');
  if (alone) return Promise.resolve({ status: 'rows', rows: [] });
  if (call.templateId === 'edge-load') return Promise.resolve({ status: 'rows', rows: [storedRow] });
  const refs = call.parameters['refs'];
  if (call.templateId === 'edge-load-many' && Array.isArray(refs)) return Promise.resolve({ status: 'rows', rows: refs.map((_ref, i) => ({ i, dup: false, ...storedRow })) });
  return respond(call);
}

async function sweepGraph(): Promise<void> {
  const store = memoryAppStore();
  store.localPrincipal = () => Promise.resolve(person);
  const rig = await startFuzzRig({ respond: markedSource(graphSource), store, seams: { policy: communitySeams().policy, audit: log.sink, readAudit: log.sink, privilegedAudit: log.sink } });
  const { app } = rig;
  closing.push(() => app.close());
  const get = (url: string) => send(app, 'GET', url);
  const post = (url: string, payload: object, headers: Headers = {}) => send(app, 'POST', url, payload, headers);

  await scenario('GET /healthz', async () => ok(await get('/healthz')));
  await scenario('GET /readyz', () => get('/readyz'));
  await scenario('GET /v1/me', async () => ok(await get('/v1/me')));
  await scenario('GET /v1/me/preferences', async () => ok(await get('/v1/me/preferences')));
  await scenario('PUT /v1/me/preferences', async () => {
    ok(await send(app, 'PUT', '/v1/me/preferences', { preferences: { tour: 'completed' } }));
    await send(app, 'PUT', '/v1/me/preferences', { preferences: { [MARKER]: marked('preference') } });
  });
  await scenario('GET /v1/admin/ai-data', () => get(`/v1/admin/ai-data?${MARKER}=${MARKER}`));
  await scenario('GET /v1/admin/settings', () => get(`/v1/admin/settings?${MARKER}=${MARKER}`));
  await scenario('PUT /v1/admin/settings/:key', () => send(app, 'PUT', `/v1/admin/settings/features.ask?${MARKER}=${MARKER}`, { value: false, expectedVersion: 1, [MARKER]: MARKER }));
  await scenario('GET /v1/ai/status', async () => ok(await get('/v1/ai/status')));
  await scenario('GET /v1/evidence-packs/status', () => get('/v1/evidence-packs/status'));
  await scenario('GET /v1/sources', async () => ok(await get('/v1/sources')));
  await scenario('GET /v1/sources/:id/profile', async () => {
    ok(await get(`/v1/sources/${FUZZ_SOURCE}/profile`));
    await get(`/v1/sources/${inventedSource}/profile`);
  });
  await scenario('GET /v1/templates', async () => {
    ok(await get(`/v1/templates?sourceId=${FUZZ_SOURCE}`));
    await get(`/v1/templates?sourceId=${inventedSource}`);
  });
  await scenario('GET /v1/watchlists', async () => {
    await get('/v1/watchlists');
    await get(`/v1/watchlists?${MARKER}=${MARKER}`);
  });
  await scenario('GET /v1/entities/:sourceId/:entityType/:stableId', async () => {
    expect(ok(await get(`/v1/entities/${FUZZ_SOURCE}/widget/${W1}`)).body).toContain(W1);
    await get(`/v1/entities/${FUZZ_SOURCE}/${invented.entityType}/${invented.stableId}`);
    await get(`/v1/entities/${inventedSource}/widget/${W1}`);
  });
  await scenario('POST /v1/entities/lookup', async () => {
    ok(await post('/v1/entities/lookup', { sourceId: FUZZ_SOURCE, ref }));
    await post('/v1/entities/lookup', { sourceId: FUZZ_SOURCE, ref: invented });
    await post('/v1/entities/lookup', { sourceId: inventedSource, ref });
  });
  const expanded = expandResponseSchema.parse(ok(await post('/v1/graph/expand', { sourceId: FUZZ_SOURCE, ref, neighborTypes: ['phone'], direction: 'out' })).json());
  const phone = expanded.nodes.find((node) => node.ref.entityType === 'phone');
  if (phone === undefined) throw new Error('the source answered no phone');
  await scenario('GET /v1/edges/:ref', async () => {
    ok(await get(`/v1/edges/${edgeRefSegmentOf(stored)}`));
    ok(await get(`/v1/edges/${edgeRefSegmentOf({ sourceId: FUZZ_SOURCE, aggregate: { type: 'USES', from: entity, to: phone.ref } })}`));
    ok(await get(`/v1/edges/${edgeRefSegmentOf({ sourceId: FUZZ_SOURCE, derived: { ruleId: 'shared-gadget', from: entity, to: { ...entity, stableId: marked('W-2') } } })}`));
    await get(`/v1/edges/${edgeRefSegmentOf({ ...stored, type: marked('REL') })}`);
    await get(`/v1/edges/${edgeRefSegmentOf({ ...stored, sourceId: inventedSource })}`);
  });
  await scenario('GET /v1/source-links/:ref', async () => {
    ok(await get(`/v1/source-links/${sourceLinkSegmentOf({ form: 'entity', ref: entity })}`));
    ok(await get(`/v1/source-links/${sourceLinkSegmentOf({ form: 'stored', ref: stored })}?record=${marked('R-1')}`));
    await get(`/v1/source-links/${sourceLinkSegmentOf({ form: 'entity', ref: { sourceId: FUZZ_SOURCE, ...invented } })}`);
    await get(`/v1/source-links/${sourceLinkSegmentOf({ form: 'stored', ref: { ...stored, type: marked('REL') } })}?record=${marked('record')}`);
    await get(`/v1/source-links/${sourceLinkSegmentOf({ form: 'entity', ref: { ...entity, sourceId: inventedSource } })}`);
  });
  let cursor = '';
  let relatedCursor = '';
  await scenario('POST /v1/search/entities', async () => {
    const found = searchResultSchema.parse(ok(await post('/v1/search/entities', { sourceId: FUZZ_SOURCE, text: marked('needle') })).json());
    cursor = found.exactNextCursor ?? '';
    relatedCursor = found.related.nextCursor ?? '';
    await post('/v1/search/entities', { sourceId: FUZZ_SOURCE, text: marked('search text nobody has') });
    await post('/v1/search/entities', { sourceId: inventedSource, text: marked('needle') });
  });
  await scenario('POST /v1/search/entities/more', async () => {
    ok(await post('/v1/search/entities/more', { sourceId: FUZZ_SOURCE, text: marked('needle'), group: 'exact', cursor }));
    ok(await post('/v1/search/entities/more', { sourceId: FUZZ_SOURCE, text: marked('needle'), group: 'related', cursor: relatedCursor, exactRefs: [entity] }));
    await post('/v1/search/entities/more', { sourceId: FUZZ_SOURCE, text: marked('needle'), group: 'exact', cursor: marked('cursor') });
  });
  await scenario('POST /v1/graph/expand', async () => {
    ok(await post('/v1/graph/expand', { sourceId: FUZZ_SOURCE, ref, neighborTypes: ['gadget'], direction: 'out' }));
    await post('/v1/graph/expand', { sourceId: FUZZ_SOURCE, ref, relTypes: [marked('REL')], neighborTypes: [marked('type')] });
    ok(await post('/v1/graph/expand', { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: LONE }, neighborTypes: ['gadget'], direction: 'out' }));
  });
  await scenario('POST /v1/graph/preview-expansion', async () => {
    await post('/v1/graph/preview-expansion', { sourceId: FUZZ_SOURCE, ref });
    await post('/v1/graph/preview-expansion', { sourceId: FUZZ_SOURCE, ref: invented });
  });
  await scenario('POST /v1/graph/derived-neighbors', async () => {
    ok(await post('/v1/graph/derived-neighbors', { sourceId: FUZZ_SOURCE, ref }));
    await post('/v1/graph/derived-neighbors', { sourceId: FUZZ_SOURCE, ref: invented });
    ok(await post('/v1/graph/derived-neighbors', { sourceId: FUZZ_SOURCE, ref: { entityType: 'widget', stableId: LONE } }));
  });
  await scenario('POST /v1/graph/coverage', async () => {
    ok(await post('/v1/graph/coverage', { sourceId: FUZZ_SOURCE, entities: [{ ref: entity, loadedRelationships: 0, loadedQuality: 'exact' }] }));
    await post('/v1/graph/coverage', { sourceId: FUZZ_SOURCE, entities: [{ ref: { sourceId: FUZZ_SOURCE, ...invented }, loadedRelationships: 0, loadedQuality: 'exact' }] });
  });
  await scenario('POST /v1/graph/paths', async () => {
    const asked = { sourceId: FUZZ_SOURCE, from: ref, to: { entityType: 'gadget', stableId: marked('GD-P') }, relTypes: ['MADE_FROM'], maxHops: 2, limit: 5 };
    ok(await post('/v1/graph/paths', asked));
    await post('/v1/graph/paths', { ...asked, relTypes: [marked('REL')] });
  });
  await scenario('POST /v1/graph/read-refs', async () => {
    ok(await post('/v1/graph/read-refs', { sourceId: FUZZ_SOURCE, entities: [entity], edges: [stored] }));
    await post('/v1/graph/read-refs', { sourceId: FUZZ_SOURCE, entities: [{ sourceId: FUZZ_SOURCE, ...invented }] });
  });
  await scenario('POST /v1/templates/:id/run', async () => {
    const run = { sourceId: FUZZ_SOURCE, params: { ref, maxHops: 2, direction: 'both' } };
    const key = keyed();
    ok(await post('/v1/templates/linked-widgets/run', run, key));
    ok(await post('/v1/templates/linked-widgets/run', run, key));
    ok(await post('/v1/templates/shared-gadgets/run', { sourceId: FUZZ_SOURCE, params: { ref } }, keyed()));
    await post(`/v1/templates/${marked('template')}/run`, run, keyed());
    await post('/v1/templates/shared-gadgets/run', { sourceId: FUZZ_SOURCE, params: { ref: invented, [MARKER]: marked('parameter') } }, keyed());
  });
  await scenario('POST /v1/patterns/validate', async () => {
    ok(await post('/v1/patterns/validate', { sourceId: FUZZ_SOURCE, definition: inventedHop }));
  });
  await scenario('POST /v1/patterns/preview', async () => {
    ok(await post('/v1/patterns/preview', { sourceId: FUZZ_SOURCE, definition: oneHop }));
    await post('/v1/patterns/preview', { sourceId: FUZZ_SOURCE, definition: inventedHop });
  });
  await scenario('POST /v1/patterns/run', async () => {
    const run = { sourceId: FUZZ_SOURCE, definition: oneHop, anchor: ref };
    const key = keyed();
    ok(await post('/v1/patterns/run', run, key));
    ok(await post('/v1/patterns/run', run, key));
    await post('/v1/patterns/run', { ...run, definition: inventedHop, anchor: invented }, keyed());
  });
  let pattern = '';
  let version = 0;
  await scenario('POST /v1/patterns', async () => {
    const saved = savedPatternSchema.parse(ok(await post('/v1/patterns', { sourceId: FUZZ_SOURCE, kind: 'definition', name: marked('pattern'), definition: oneHop, anchor: ref })).json());
    pattern = saved.id;
    version = saved.version;
    await post('/v1/patterns', { sourceId: FUZZ_SOURCE, kind: 'definition', name: marked('other pattern'), definition: inventedHop });
  });
  await scenario('PUT /v1/patterns/:id', async () => {
    for (const change of [{ name: marked('renamed pattern') }, { visibility: 'shared' }, { visibility: 'private' }]) {
      version = savedPatternSchema.parse(ok(await send(app, 'PUT', `/v1/patterns/${pattern}`, { expectedVersion: version, ...change })).json()).version;
    }
  });
  await scenario('GET /v1/patterns', async () => {
    expect(ok(await get(`/v1/patterns?sourceId=${FUZZ_SOURCE}`)).body).toContain(marked('renamed pattern'));
    await get(`/v1/patterns?sourceId=${inventedSource}`);
  });
  await scenario('POST /v1/patterns/:id/run', async () => {
    const key = keyed();
    ok(await post(`/v1/patterns/${pattern}/run`, { anchor: ref }, key));
    ok(await post(`/v1/patterns/${pattern}/run`, { anchor: ref }, key));
  });
  await scenario('POST /v1/patterns/:id/copy', async () => ok(await post(`/v1/patterns/${pattern}/copy`, {})));
  await scenario('DELETE /v1/patterns/:id', async () => ok(await send(app, 'DELETE', `/v1/patterns/${pattern}`, undefined, ifMatch(version))));
  await scenario('POST /v1/investigations', async () => {
    ok(await post('/v1/investigations', { sourceId: FUZZ_SOURCE, entity, caseRef: marked('case') }));
    await post('/v1/investigations', { sourceId: FUZZ_SOURCE, entity: { sourceId: FUZZ_SOURCE, ...invented } });
    await post('/v1/investigations', { sourceId: inventedSource, entity: { ...entity, sourceId: inventedSource } });
  });

  await askHostile(app);
}

async function sweepEvidenceGroup(): Promise<void> {
  const widgetEnd = { elementId: '4:e:1', label: 'Widget', properties: { widgetId: W1 } };
  const gadgetEnd = { elementId: '4:e:2', label: 'Gadget', properties: { gadgetId: marked('GD-1') } };
  const record = marked('record');
  const relationships = Array.from({ length: 30 }, (_, index) => ({ elementId: `5:e:${String(index).padStart(3, '0')}`, type: 'SEEN_WITH', from: widgetEnd, to: gadgetEnd, properties: { recordId: record, seenAt: `2026-03-01T10:${String(index).padStart(2, '0')}:00Z` } }));
  // a type with no relationship, whose preview reads the node in place of a count
  const island = { type: 'island', label: 'Island', stable_id: 'islandId' };
  const islandId = marked('I-1');
  const mapping = searchMappingOf({ entities: [...RELATED_ENTITIES, island], relationships: [{ type: 'SEEN_WITH', from: 'widget', to: 'gadget', observed_at: 'seenAt', evidence: ['recordId'] }] });
  const searched = searchModelOf([widgetEnd, gadgetEnd], () => undefined, relationships);
  const respond = (call: ExecuteCall) => (call.templateId === 'entity-load' && call.cypher.includes('`Island`') ? Promise.resolve(entityRows(plainNode(['Island'], { islandId }))) : searched(call));
  const rig = await startSearchApp({ mapping, respond, audit: log.sink, readAudit: log.sink });
  closing.push(() => rig.app.close());
  const found = searchResultSchema.parse(ok(await send(rig.app, 'POST', '/v1/search/entities', { sourceId: 'demo', text: record })).json());
  await scenario('POST /v1/search/entities/more', async () => ok(await send(rig.app, 'POST', '/v1/search/entities/more', { sourceId: 'demo', text: record, group: 'evidence', cursor: found.evidence.nextCursor ?? '' })));
  await scenario('POST /v1/graph/preview-expansion', async () => ok(await send(rig.app, 'POST', '/v1/graph/preview-expansion', { sourceId: 'demo', ref: { entityType: 'island', stableId: islandId } })));
}

// a screening is stored by a turn of the assistant; here one is put in the store as a turn leaves it, and read back through the real route, gate and reader
async function sweepScreening(): Promise<void> {
  const screenings = createScreeningStore();
  const route = createScreeningRoute({ store: () => screenings, durable: () => log.sink });
  const rig = await startExportRig({ extension: { name: 'screening', routeGroups: [{ routes: [route] }] }, principals, auditMember: log.sink, widgets: () => true, name: () => marked('shown text') });
  log.add(rig.events);
  closing.push(rig.stop);
  const { app } = rig;
  const { investigation } = openInvestigationResponseSchema.parse(ok(await send(app, 'POST', '/v1/investigations', { sourceId: 'demo', entity: el('widget', marked('W-5')), caseRef: marked('screened') })).json());
  const none = { quality: 'exact' as const, value: 0, scope: 'elements' };
  const elements = [{ key: entityViewKey(el('widget', marked('W-5'))), entityType: 'widget', state: 'screened' as const, notCompared: [], matches: [], matchedCount: 0 }];
  const coverage = { screened: none, partlyScreened: none, matched: none, skipped: none, skippedByReason: {}, notReached: none, matches: none, matchCap: 10, matchesNotShown: none, comparisons: { spent: 1, budget: 1000 }, complete: true };
  const screeningId = screenings.put({ userId: person.id, investigationId: investigation.id, sourceId: 'demo', mask: false }, { lists: [], elements, coverage });
  await scenario('GET /v1/investigations/:id/screenings/:screeningId', async () => ok(await send(app, 'GET', `/v1/investigations/${investigation.id}/screenings/${screeningId}?mask=false`)));
}

// something is hidden from this person, because only then do a draft save and a view restore read the stored elements again and record it
async function sweepInvestigations(): Promise<void> {
  const rig = await startExportRig({
    policy: restrictingPolicy({ [person.id]: { entityTypes: ['gadget'] } }),
    declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']), ruleDigestOf: () => '0123456789abcdef' }),
    principals,
    auditMember: log.sink,
    widgets: () => true,
    name: () => marked('shown text'),
    widgetProps: () => ({ note: marked('property') }),
  });
  log.add(rig.events);
  closing.push(rig.stop);
  const { app } = rig;
  const opened = openInvestigationResponseSchema.parse(ok(await send(app, 'POST', '/v1/investigations', { sourceId: 'demo', entity: el('widget', marked('W-5')), caseRef: marked('case') })).json()).investigation;
  const url = `/v1/investigations/${opened.id}`;
  const current = async () => investigationResponseSchema.parse(ok(await send(app, 'GET', url)).json());

  await scenario('GET /v1/investigations', async () => expect(ok(await send(app, 'GET', `/v1/investigations?q=${MARKER}`)).body).toContain(marked('case')));
  // the list of the person's own work writes nothing, though its row names what the list of everyone's writes
  expect(ran.get('GET /v1/investigations')).toEqual([]);
  await scenario('GET /v1/investigations/:id', current);
  await scenario('PUT /v1/investigations/:id', async () => ok(await send(app, 'PUT', url, { title: marked('title'), expectedVersion: (await current()).investigation.version })));
  await scenario('PUT /v1/investigations/:id/draft', async () => {
    const { draft } = await current();
    ok(await send(app, 'PUT', `${url}/draft`, { layout: draft.layout, queryContext: draft.queryContext, notes: marked('notes') }, ifMatch(draft.version)));
  });
  let viewId = '';
  await scenario('POST /v1/investigations/:id/views', async () => {
    const saved = saveViewResponseSchema.parse(ok(await send(app, 'POST', `${url}/views`, { name: marked('view'), notes: marked('view notes') }, ifMatch((await current()).draft.version))).json());
    viewId = saved.view.id;
  });
  await scenario('GET /v1/views', async () => expect(ok(await send(app, 'GET', '/v1/views')).body).toContain(marked('view')));
  await scenario('GET /v1/investigations/:id/views', async () => ok(await send(app, 'GET', `${url}/views`)));
  await scenario('PUT /v1/investigations/:id/views/:viewId', async () => ok(await send(app, 'PUT', `${url}/views/${viewId}`, { name: marked('renamed view') }, ifMatch(1))));
  await scenario('POST /v1/investigations/:id/views/:viewId/restore', async () => ok(await send(app, 'POST', `${url}/views/${viewId}/restore`, undefined, ifMatch((await current()).draft.version))));
  await scenario('POST /v1/investigations/:id/views/:viewId/delete', async () => ok(await send(app, 'POST', `${url}/views/${viewId}/delete`, { note: marked('deletion note') }, ifMatch(2))));
  await scenario('POST /v1/investigations/:id/status', async () => {
    for (const status of ['closed', 'open', 'archived', 'open']) await send(app, 'POST', `${url}/status`, { status, expectedVersion: (await current()).investigation.version });
  });
  let version = 0;
  await scenario('DELETE /v1/investigations/:id', async () => {
    const answer = ok(await send(app, 'DELETE', url, undefined, ifMatch((await current()).investigation.version)));
    version = Number(String(answer.headers['etag']).replaceAll('"', ''));
  });
  await scenario('POST /v1/investigations/:id/restore', async () => ok(await send(app, 'POST', `${url}/restore`, { expectedVersion: version })));
}

const OVERSEER = '0192f000-0000-7000-8000-000000000009';

// an Administrator, whom a type is hidden from, reads another person's investigation, so the stored elements are read again for them
async function sweepOversight(): Promise<void> {
  const grants = [{ sourceId: 'demo', viewSensitive: true }];
  let signedIn: Principal = { ...person, role: 'investigator', grantsVersion: 1, grants };
  const roles = createRolePolicy();
  const policy: PolicyProvider = {
    ...roles,
    decideSource: async (request) => {
      const decision = await roles.decideSource?.(request);
      if (decision === undefined) throw new Error('the role policy decides sources');
      return decision.allowed && request.principal.id === OVERSEER ? { ...decision, restrictedEntityTypes: ['gadget'] } : decision;
    },
  };
  const rig = await startExportRig({
    policy,
    declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget']), relationshipTypes: new Set(['MADE_FROM']), ruleDigestOf: () => '0123456789abcdef' }),
    principals: { resolve: () => Promise.resolve(signedIn), current: () => Promise.resolve(signedIn), again: () => Promise.resolve(signedIn) },
    auditMember: log.sink,
    widgets: () => true,
    name: () => marked('shown text'),
  });
  log.add(rig.events);
  closing.push(rig.stop);
  const { app } = rig;
  const opened = openInvestigationResponseSchema.parse(ok(await send(app, 'POST', '/v1/investigations', { sourceId: 'demo', entity: el('widget', marked('W-5')), caseRef: marked('overseen') })).json()).investigation;
  signedIn = { ...signedIn, id: OVERSEER, role: 'administrator' };
  await scenario('GET /v1/investigations', async () => expect(ok(await send(app, 'GET', `/v1/investigations?oversight=true&source=demo&q=${MARKER}`)).body).toContain(marked('overseen')));
  await scenario('GET /v1/investigations/:id/oversight', async () => ok(await send(app, 'GET', `/v1/investigations/${opened.id}/oversight`)));
}

async function sweepEvidence(): Promise<void> {
  const store = createStubEvidencePackStore();
  const deps = { current: () => ({ ready: true as const, store, signer: testSigner }), durable: () => log.sink, logger: () => undefined };
  const extension: ProfileExtension = {
    name: 'evidence',
    routeGroups: [{ routes: [createCaptureRoute({ current: deps.current, audit: () => log.sink }), createPackReadRoute(deps), createPackDownloadRoute(deps), ...createListRoutes({ current: () => ({ ready: true, store }), retentionDays: () => undefined })] }],
  };
  const rig = await startExportRig({ extension, principals, auditMember: log.sink, widgets: () => true, name: () => marked('shown text'), widgetProps: () => ({ note: marked('property') }) });
  log.add(rig.events);
  closing.push(rig.stop);
  const { app } = rig;
  const investigation = openInvestigationResponseSchema.parse(ok(await send(app, 'POST', '/v1/investigations', { sourceId: 'demo', entity: el('widget', marked('W-7')), caseRef: marked('case') })).json()).investigation;
  ok(await send(app, 'PUT', `/v1/investigations/${investigation.id}`, { title: marked('title'), expectedVersion: investigation.version }));
  const packs = `/v1/investigations/${investigation.id}/evidence-packs`;
  let packId = '';
  await scenario('POST /v1/investigations/:id/evidence-packs', async () => {
    const body = { entities: [el('widget', marked('W-7')), el('widget', marked('W-8'))] };
    const key = keyed();
    const captured = ok(await send(app, 'POST', packs, body, key));
    ok(await send(app, 'POST', packs, body, key));
    packId = captured.json<{ packId: string }>().packId;
    await send(app, 'POST', packs, { entities: [el(marked('type'), marked('id'))] }, keyed());
  });
  await scenario('GET /v1/evidence-packs', async () => ok(await send(app, 'GET', '/v1/evidence-packs')));
  await scenario('GET /v1/investigations/:id/evidence-packs', async () => ok(await send(app, 'GET', packs)));
  await scenario('GET /v1/evidence-packs/:id', async () => {
    ok(await send(app, 'GET', `/v1/evidence-packs/${packId}`));
    await send(app, 'GET', `/v1/evidence-packs/${marked('pack')}`);
  });
  await scenario('GET /v1/evidence-packs/:id/download', async () => {
    ok(await send(app, 'GET', `/v1/evidence-packs/${packId}/download`));
    await send(app, 'GET', `/v1/evidence-packs/${marked('pack')}/download`);
  });
  await askHostile(app);
}

/** Answers the loads of the widgets whose stable IDs hold the marker; the rig answers every other read. */
function markedWidgets(call: ExecuteCall): Promise<ExecuteOutcome> | undefined {
  const row = (id: string) => widget(id, marked('shown text'), { note: marked('property') });
  if (call.templateId === 'file-query') return Promise.resolve({ status: 'rows', rows: [{ n: row('W-1') }] });
  if (call.templateId === 'entity-load' && String(call.parameters['stableId']).includes(MARKER)) return Promise.resolve({ status: 'rows', rows: [{ n: row(String(call.parameters['stableId'])) }] });
  const ids = idsOf(call);
  if (call.templateId !== 'entity-load-many' || !ids.some((id) => id.includes(MARKER))) return undefined;
  return Promise.resolve({ status: 'rows', rows: ids.map((id, i) => ({ i, dup: false, n: id === 'GT-1' ? gadget() : row(id) })) });
}

async function sweepAi(): Promise<void> {
  const rig = await startDeliveryRig({ sink: log.sink }, { agent: true, auditMember: log.sink, queued: log.sink, principals, name: (id) => marked(`shown text of ${id}`), answer: markedWidgets, sourceIdentity: marked('identity'), moreIntents: { byText: { parameters: ['id'], query: 'MATCH (n:Widget) WHERE n.widgetId = $id RETURN n LIMIT 5' } } });
  log.add(rig.events);
  closing.push(rig.stop);
  const { app, investigationId: id } = rig;
  const investigation = `/v1/investigations/${id}`;
  const W9 = marked('W-9');
  ok(await send(app, 'PUT', investigation, { title: marked('title'), expectedVersion: 1 }));

  let exportId = '';
  await scenario('POST /v1/investigations/:id/exports', async () => {
    const body = { kind: 'view', format: 'json', entities: [el('widget', 'W-1'), el('widget', W9)], edges: [linkRef('L-1')] };
    const key = keyed();
    exportId = exportSchema.parse(ok(await send(app, 'POST', `${investigation}/exports`, body, key)).json()).id;
    ok(await send(app, 'POST', `${investigation}/exports`, body, key));
    await send(app, 'POST', `${investigation}/exports`, { ...body, entities: [el(marked('type'), W9)], aggregates: [aggregateRef(marked('from'), marked('to'))] }, keyed());
  });
  await scenario('GET /v1/exports/:id', async () => ok(await send(app, 'GET', `/v1/exports/${exportId}`)));
  await scenario('GET /v1/exports/:id/download', async () => {
    expect(ok(await send(app, 'GET', `/v1/exports/${exportId}/download`)).body).toContain(W9);
    await send(app, 'GET', `/v1/exports/${marked('export')}/download`);
  });

  await scenario('POST /v1/ask', async () => {
    rig.stub.script(JSON.stringify({ intent: 'widgetById', entities: { id: W9 } }));
    expect(ok(await rig.ask(`Show widget ${W9}, ${marked('question')}`)).json()).toMatchObject({ answered: { outcome: 'complete' } });
    rig.stub.script(JSON.stringify({ intent: marked('intent'), entities: { id: marked('value') } }));
    await rig.ask(marked('question with no intent'));
    rig.stub.script(JSON.stringify({ intent: 'byText', entities: { id: 'W-1' } }));
    ok(await rig.ask(`Find widget W-1 by text, ${marked('question')}`));
  });
  await scenario('POST /v1/ask/continue', async () => {
    rig.stub.script(JSON.stringify({ intent: 'sharedGadget', entities: { id: 'W-1' } }));
    const token = (await rig.ask(`Which widgets share a gadget with W-1? ${marked('question')}`)).json<{ answered: { continueToken: string } }>().answered.continueToken;
    ok(await rig.post('/v1/ask/continue', { sourceId: 'demo', intent: 'sharedGadget', entities: { id: 'W-1' }, continueToken: token }));
    await rig.post('/v1/ask/continue', { sourceId: 'demo', intent: marked('intent'), entities: { id: marked('value') }, continueToken: marked('token') });
  });
  let token = '';
  await scenario('POST /v1/summary', async () => {
    rig.stub.script(SUMMARY);
    const key = 'sweep-summary-key-0000000001';
    const drafted = summaryResponseSchema.parse(ok(await rig.summary(key)).json());
    ok(await rig.summary(key));
    if (drafted.status !== 'ok') throw new Error(`the summary was not drafted: ${drafted.status}`);
    token = drafted.summaryToken;
  });
  await scenario('POST /v1/investigations/:id/draft/ai-notes', async () => {
    ok(await rig.copy(token, 1));
    await rig.copy(marked('token'), 1);
  });
  await scenario('GET /v1/investigations/:id/draft/ai-notes', async () => ok(await rig.get(rig.notesUrl)));
  await scenario('POST /v1/assistant/turns', async () => {
    rig.stub.script(ROUTE_TO_W1, DONE, JSON.stringify({ sentences: [{ text: 'Widget W-1 is listed.', cites: ['r1'] }] }));
    expect(ok(await rig.turn(`Which widgets are shown? ${marked('message')}`)).json()).toMatchObject({ status: 'answered' });
    await rig.threadWritten(1);

    const asked = (value: object) => JSON.stringify(value);
    const inView = { viewElementKeys: [entityViewKey(el('widget', 'W-1')), entityViewKey(el('widget', 'W-2'))] };
    const sentences = (cites: string) => asked({ sentences: [{ text: 'Widget W-1 is listed.', cites: [cites] }] });
    const turn = async (message: string, over: Record<string, unknown> = {}, stream = false) => ok(await rig.turn(`${message} ${marked('message')}`, over, stream));

    rig.stub.script(ROUTE_TO_W1, DONE, sentences('r1'));
    await turn('Which widgets are shown again?', {}, true);
    rig.stub.script(asked({ route: 'ask', intent: 'byText', entities: { id: 'W-1' } }), DONE, sentences('r1'));
    await turn('Find widget W-1 by text');
    // the overview beside a refused verdict draws the connections of what is shown, so a relationship is shown
    const linked = JSON.stringify(['edge', 'demo', 'stored', 'MADE_FROM', 'widget', 'gadget', 'L-1']);
    rig.stub.script(asked({ route: 'refuse', cause: 'verdict' }), sentences('e1'));
    await turn('Is widget W-1 a fraud?', { viewElementKeys: [...inView.viewElementKeys, linked] });
    rig.stub.script(ROUTE_TO_W1, asked({ tool: 'ai-summary', values: {} }), SUMMARY, DONE, sentences('r1'));
    await turn('Summarize what is shown', inView);
    rig.stub.script(SUMMARY);
    const drafted = summaryResponseSchema.parse(ok(await rig.summary()).json());
    if (drafted.status !== 'ok') throw new Error('the summary was not drafted');
    rig.stub.script(asked({ route: 'view' }), sentences('n1'));
    await turn('Describe these widgets', { ...inView, summaryToken: drafted.summaryToken });
    rig.stub.script(ROUTE_TO_W1, asked({ tool: 'sharedGadget', values: { id: 'W-1' } }), DONE, sentences('r1'));
    const waiting = (await turn('Show W-1 and the widgets that share a gadget with it')).json<{ pendingId: string; plan: unknown }>();
    await turn('Show W-1 and the widgets that share a gadget with it', { confirmation: { pendingId: waiting.pendingId, plan: waiting.plan, decision: 'confirm' } });
  });
  await scenario('GET /v1/assistant/investigations/:id/thread', async () => expect(ok(await rig.get(rig.threadUrl)).body).toContain(marked('message')));
  await scenario('GET /v1/assistant/threads', async () => ok(await rig.get('/v1/assistant/threads')));
  await scenario('POST /v1/assistant/threads/lookup', async () => ok(await rig.post('/v1/assistant/threads/lookup', { investigationIds: [id] })));
  await scenario('POST /v1/assistant/investigations/:id/thread/clear', async () => ok(await rig.post(`/v1/assistant/investigations/${id}/thread/clear`, {})));

  const runs = `/v1/agent/investigations/${id}/runs`;
  let runId = '';
  await scenario('GET /v1/agent/plan', async () => ok(await rig.get('/v1/agent/plan')));
  await scenario('POST /v1/agent/investigations/:id/runs', async () => {
    const body = { sourceId: 'demo', selection: [entityViewKey(el('widget', W9))] };
    const key = keyed();
    const started = ok(await rig.post(runs, body, key));
    ok(await rig.post(runs, body, key));
    runId = agentRunStartResponseSchema.parse(started.json()).runId;
    const ended: readonly string[] = AGENT_RUN_ENDED_STATES;
    await vi.waitFor(async () => expect(ended).toContain(agentRunStatusResponseSchema.parse((await rig.get(`${runs}/${runId}`)).json()).state), { timeout: 10_000 });
    await rig.post(runs, { sourceId: inventedSource, selection: [marked('key')] }, keyed());
  });
  await scenario('GET /v1/agent/investigations/:id/runs/:runId', async () => ok(await rig.get(`${runs}/${runId}`)));
  await scenario('GET /v1/agent/investigations/:id/runs/:runId/result', async () => ok(await rig.get(`${runs}/${runId}/result`)));
  await scenario('GET /v1/agent/investigations/:id/runs/:runId/checked-list', async () => ok(await rig.get(`${runs}/${runId}/checked-list`)));
  await scenario('POST /v1/investigations/:id/checked-lists', async () => ok(await rig.post(`${investigation}/checked-lists`, { runId })));
  await scenario('GET /v1/investigations/:id/checked-list', async () => ok(await rig.get(`${investigation}/checked-list`)));
  await scenario('POST /v1/agent/investigations/:id/runs/:runId/cancel', async () => ok(await rig.post(`${runs}/${runId}/cancel`, {})));
  await scenario('GET /v1/investigations/:id/screenings/:screeningId', () => rig.get(`${investigation}/screenings/0192f000-0000-7000-8000-0000000000ff`));

  await askHostile(app);
}

async function sweepDecision(pack: Pack): Promise<void> {
  const rig = await packRig(pack, { NEBURYX_AGENT_HEAVY_STEP_PERCENT: '1' });
  log.add(rig.durable);
  log.add(rig.app.events);
  closing.push(rig.stop);
  let runId = '';
  await scenario('POST /v1/agent/investigations/:id/runs', async () => {
    runId = await rig.begin();
    await vi.waitFor(async () => expect((await rig.status(runId)).state).toBe('waiting'), { timeout: 10_000 });
  });
  const url = `${rig.url}/${runId}/continuation`;
  await scenario('GET /v1/agent/investigations/:id/runs/:runId/continuation', async () => ok(await send(rig.app.app, 'GET', url)));
  await scenario('POST /v1/agent/investigations/:id/runs/:runId/continuation', async () => {
    await rig.decide(runId, 'decline');
    await send(rig.app.app, 'POST', url, { waitId: marked('wait'), decision: marked('decision') });
  });
  // a run that ends with no result has its record removed there and then, with the event that says so
  await scenario('POST /v1/agent/investigations/:id/runs', async () => {
    await send(rig.app.app, 'POST', `${rig.url}/${runId}/cancel`, {});
    await rig.ended(runId);
  });
}

async function sweepLookup(webRoot: string): Promise<void> {
  const standin = await startStandin();
  closing.push(() => standin.close());
  standin.handle((_request, response) => void response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ status: 'found', items: [{ data: { [MARKER]: marked('returned text') } }] })));
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'node_a', label: 'NodeA', stable_id: 'id', title: 'NodeA {id}', search: ['code'], filterable: ['status'], pii: [{ property: 'name', class: 'name' }] }, { type: 'node_b', label: 'NodeB', stable_id: 'key' }] })), 'neburyx.yaml');
  const [source] = mapping.sources;
  if (source === undefined) throw new Error('the mapping has a source');
  const subject = { entityType: 'node_a', stableId: marked('A-1') };
  const executor = new TestExecutor(withOnlineIndexes(source, () => Promise.resolve(entityRows(plainNode(['NodeA'], { id: subject.stableId, name: marked('name'), code: marked('code'), status: 'open' })))));
  const gate = testSourceGate(mapping, { executor, seams: { ...communitySeams(), audit: log.sink, readAudit: log.sink } }).gate;
  const fields = [{ entityType: 'node_a', property: 'name', parameter: 'subject_name' }, { entityType: 'node_a', property: 'code', parameter: 'subject_code' }];
  const lookup = loadLookupConfig(makeLookupFile(lookupFileText(destinationOf({ url: `https://${LOOKUP_HOST}:${standin.port}/v1/check`, fields }))), mapping);
  const lookupTransport = createLookupTransport({ resolve: () => Promise.resolve(['127.0.0.1']), ca: standin.ca, permitAddress: (address) => address === '127.0.0.1' });
  const material = Buffer.alloc(32, 9);
  const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, gate, signingKey: deriveSigningKey(material), auditPayloadKey: deriveAuditPayloadKey(material), seams: { ...communitySeams(), principals, audit: log.sink, readAudit: log.sink }, lookup, lookupTransport });
  closing.push(() => app.close());
  const investigation = openInvestigationResponseSchema.parse(ok(await send(app, 'POST', '/v1/investigations', { sourceId: 'demo', entity: { sourceId: 'demo', ...subject }, caseRef: marked('case') })).json()).investigation;
  const asked = { investigationId: investigation.id, destinationId: 'outside-one', ref: subject };
  const prepare = async () => lookupPrepareResponseSchema.parse(ok(await send(app, 'POST', '/v1/lookup/prepare', asked)).json()).approvalToken;

  await scenario('GET /v1/lookup/destinations', async () => ok(await send(app, 'GET', '/v1/lookup/destinations?sourceId=demo')));
  let approval = '';
  await scenario('POST /v1/lookup/prepare', async () => {
    approval = await prepare();
    await send(app, 'POST', '/v1/lookup/prepare', { ...asked, destinationId: marked('destination') });
    await send(app, 'POST', '/v1/lookup/prepare', { ...asked, ref: invented });
  });
  await scenario('POST /v1/lookup/send', async () => {
    expect(ok(await send(app, 'POST', '/v1/lookup/send', { approvalToken: approval })).body).toContain(marked('returned text'));
    await send(app, 'POST', '/v1/lookup/send', { approvalToken: approval });
    await send(app, 'POST', '/v1/lookup/send', { approvalToken: marked('token') });
  });
  await scenario('POST /v1/lookup/deny', async () => {
    ok(await send(app, 'POST', '/v1/lookup/deny', { approvalToken: await prepare() }));
    await send(app, 'POST', '/v1/lookup/deny', { approvalToken: marked('token') });
  });
  await askHostile(app);
}

async function sweepSourceTest(): Promise<void> {
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');
  // the name and version of a supported server, or the schema and degree reads are not made
  const server = { status: 'rows' as const, rows: [{ name: 'Neo4j Kernel', version: '5.26.32', edition: marked('edition') }] };
  const privileges = { status: 'rows' as const, rows: [{ access: 'GRANTED', action: marked('action'), resource: marked('resource'), graph: MARKER, segment: marked('scope') }] };
  const seams = { ...communitySeams(), audit: log.sink, readAudit: log.sink, privilegedAudit: log.sink };
  // no constraint holds a stable id unique, so the source is also read for duplicates of one
  const unconstrained = (call: ExecuteCall): ExecuteOutcome => {
    if (call.templateId !== SCHEMA_INDEXES_ID) return fittingSchemaAnswer(call);
    const found = fittingIndexes(call.parameters);
    return { status: 'rows', rows: [{ ...found, indexes: found.indexes.map((index) => ({ ...index, constrained: false })) }] };
  };
  const gate = testSourceGate(mapping, { executor: serverExecutor(server, privileges, unconstrained), seams }).gate;
  const tester = createSourceTester({ gate, mapping, store: memoryAppStore(), clock: () => Date.UTC(2026, 10, 2, 10, 0, 0) });
  const rig = await startSearchApp({ mapping, audit: log.sink, readAudit: log.sink, appOptions: { sourceTester: tester } });
  closing.push(() => rig.app.close());
  await scenario('POST /v1/sources/:id/test', async () => {
    ok(await send(rig.app, 'POST', '/v1/sources/demo/test'));
    await send(rig.app, 'POST', `/v1/sources/${inventedSource}/test`);
  });
  await scenario('test-source', () => tester.run({ traceId: 'command', principal: person, sourceId: 'demo' }));
}

// each of these three commands writes an event of its own; the address, the database and both logins it is given hold the marker
async function sweepCommands(): Promise<void> {
  const folder = mkdtempSync(join(tmpdir(), 'nbx-marker-commands-'));
  const file = join(folder, 'neburyx.yaml');
  const auth = { kind: 'basic', username_env: 'QZMK_USER_NAME', password_env: 'QZMK_USER_SECRET' };
  writeFileSync(file, fileOf(sourceWith('demo', { uri: `neo4j+s://${MARKER}-host.example.test:7687`, database: marked('database'), auth })));
  const env = { DATABASE_URL: `postgres://${MARKER}_role:${marked('store password')}@${MARKER}-store.example.test:5432/neburyx`, NEBURYX_CONFIG: file, QZMK_USER_NAME: marked('login'), QZMK_USER_SECRET: marked('password') };
  const audit = createMemoryAuditStore();
  log.add(audit.events);
  let said = '';
  const io = { stdout: { write: () => undefined }, stderr: { write: (text: string) => (said += text) }, openAuditStore: () => audit };
  const store = memoryAppStore();
  store.localPrincipal = () => Promise.resolve(person);
  const openSourceGate = (options: SourceGateOptions) => {
    const defaults = communitySeams();
    const executor = createNeo4jExecutor({ sources: options.mapping.sources, env: options.env, logger: options.logger, createDriver: fakeDrivers({ rows: [SERVER_ROW], privileges: [] }).factory });
    const parts = assembleGate({ mapping: options.mapping, seams: { policy: defaults.policy, coordinator: defaults.coordinator, audit: defaults.audit, readAudit: options.seams.readAudit ?? defaults.audit }, executor, logger: options.logger });
    return { ...parts, close: () => executor.close() };
  };

  await scenario('test-source --write-probe', async () => {
    const code = await runTestSourceCommand(['--name', 'demo', '--write-probe'], env, { ...io, openStore: () => store, openSourceGate, openProbeDriver: fakeProbeDriver().factory });
    expect(code, said).toBe(0);
  });
  await scenario('source rebind', async () => {
    const change = { investigations: 1, oldIdentityHashes: ['0'.repeat(64)], oldIdentityHashCount: 1 };
    const openStore = () => ({ rebindSource: (_sourceId: string, _identityHash: string, beforeCommit: Parameters<typeof store.rebindSource>[2]) => beforeCommit(change, MEMORY_TRANSACTION).then(() => ({ outcome: 'rebound' as const, count: 1 })), close: () => Promise.resolve() });
    expect(await runSourceRebindCommand(['rebind', 'demo', '--confirm', 'demo'], env, { ...io, openStore }), said).toBe(0);
  });
  await scenario('type-rules record', async () => {
    const hidden = { entities: ['widget'], labels: ['Widget'], relationships: [] };
    const changes = [{ sourceId: 'demo', after: undefined, roles: [{ role: 'viewer' as const, hidden, shown: { entities: [], labels: [], relationships: [] } }] }];
    const openRecorder: TypeRulesIo['openRecorder'] = () => ({ recordRules: (_file, _sourceIds, beforeCommit) => beforeCommit(changes, MEMORY_TRANSACTION).then(() => changes), close: () => Promise.resolve() });
    expect(await runTypeRulesCommand(['record'], env, { ...io, openRecorder }), said).toBe(0);
  });
  rmSync(folder, { recursive: true, force: true });
}

async function signInExtension(mode: 'sso' | 'user_based') {
  const identity = createIdentityExtension();
  const sso = { issuer: 'https://id.example.test', clientId: 'neburyx', clientSecretEnv: 'OIDC_CLIENT_SECRET' };
  const publicOrigin = 'http://localhost:8080';
  const links = { secretEnv: 'LINK_SECRET', requireSignature: false };
  const signIn = mode === 'sso' ? { mode, sso, publicOrigin, links } : { mode, publicOrigin, totpKeyEnv: 'TOTP_KEY', links };
  const bytes = Buffer.alloc(32, 3).toString('base64');
  expect(await identity.configure?.({}, { ...SSO_SECRET_ENV, TOTP_KEY: bytes, LINK_SECRET: bytes }, { sourceIds: [], signIn })).toMatchObject({ ok: true });
  identity.attachAudit?.(log.sink);
  identity.attachDurableAudit?.(log.sink);
  return { identity, auth: mode === 'sso' ? { mode, sso } : { mode } };
}

async function sweepSignIn(webRoot: string): Promise<void> {
  const mapping = parseMapping(fileOf(baseSource({ id: 'demo' })), 'neburyx.yaml');
  const appOf = async (options: Partial<Parameters<typeof buildApp>[0]>) => {
    const app = await buildApp({ webRoot, logger: createLogger({ write: () => undefined }), store: memoryAppStore(), mapping, ...options });
    closing.push(() => app.close());
    return app;
  };
  const seams = { ...communitySeams(), audit: log.sink, readAudit: log.sink };
  const sso = await signInExtension('sso');
  const local = await signInExtension('user_based');
  const ssoApp = await appOf({ identity: sso.identity, seams, mapping: { ...mapping, auth: sso.auth } });
  const localApp = await appOf({ identity: local.identity, seams, mapping: { ...mapping, auth: local.auth } });
  // the same routes for a person who is already known, since there is no session table to find one in
  const signedIn = await appOf({ extension: local.identity, previewOn: true, seams: { ...seams, principals } });
  const admin = { ...person, id: OVERSEER, role: 'administrator' as const, grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: true }] };
  const sources = [{ id: 'demo', alias: marked('alias'), state: 'unknown' as const, stateReason: null, lastTestAt: null, synthetic: true }];
  const consoleApp = await appOf({
    exportFiles: idleExportDeps().files,
    // the export download sits with the routes that need a gate
    gate: testSourceGate(mapping, { seams }).gate,
    identity: { ...local.identity, directoryAccountKind: async () => 'ordinary' as const, personGrants: { read: async () => ({ role: 'viewer', disabled: false, version: 1, grants: [] }), save: async () => ({ outcome: 'saved' as const, version: 2 }) }, userDirectory: async () => ({ mode: 'user_based', total: 1, accounts: [{ id: OVERSEER, name: marked('name'), email: null, role: 'administrator', status: 'active', lastActiveAt: null, signInName: null, locked: false, breakGlass: false, version: 1, grants: [] }] }), consoleTeams: () => ({ list: async () => ({ mode: 'user_based' as const, total: 1, teams: [{ id: OVERSEER, name: marked('team'), memberCount: 1, version: 1, createdAt: null, syncedAt: null }] }), members: async () => ({ mode: 'user_based' as const, version: 1, total: 1, members: [{ id: OVERSEER, name: marked('person'), email: null, signInName: null, role: 'viewer' as const, status: 'active' as const, locked: false, syncedAt: null }] }), changes: { create: async () => ({ outcome: 'saved' as const, id: OVERSEER, version: 1 }), rename: async () => ({ outcome: 'saved' as const, id: OVERSEER, version: 2 }), remove: async () => ({ outcome: 'removed' as const }), addMember: async () => ({ outcome: 'saved' as const, id: OVERSEER, version: 2 }), removeMember: async () => ({ outcome: 'saved' as const, id: OVERSEER, version: 3 }) } }), requestGuard: () => ({ allows: () => true, allowsNavigation: () => true, accepted: async () => {}, sessionProof: () => undefined, preSession: () => ({ cookie: undefined, proof: '' }) }) },
    server: { publicAddress: { host: "localhost:8080", origin: "http://localhost:8080", https: false }, isTrustedProxy: () => false },
    mapping: { ...mapping, auth: local.auth },
    store: memoryStoreWith({ sources }),
    seams: { ...seams, policy: createRolePolicy(), principals: { resolve: async () => admin, current: async () => admin, again: async () => admin } },
  });
  await scenario('GET /v1/admin/sources', async () => expect(ok(await send(consoleApp, 'GET', '/v1/admin/sources', undefined, { host: 'localhost:8080' })).body).toContain(marked('alias')));
  await scenario('GET /v1/admin/audit', async () => {
    ok(await send(consoleApp, 'GET', '/v1/admin/audit', undefined, { host: 'localhost:8080' }));
    await send(consoleApp, 'GET', `/v1/admin/audit?action=${marked('asked-action')}&actorId=${marked('asked-actor')}&cursor=${marked('cursor')}`, undefined, { host: 'localhost:8080' });
  });
  let auditExportId = '';
  await scenario('POST /v1/admin/audit/exports', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const made = await send(consoleApp, 'POST', '/v1/admin/audit/exports', { from: today, to: today }, { host: 'localhost:8080', 'idempotency-key': 'audit-export-key-1' });
    ok(made);
    auditExportId = (JSON.parse(made.body) as { id: string }).id;
    ok(await send(consoleApp, 'POST', '/v1/admin/audit/exports', { from: today, to: today, action: marked('asked-action') }, { host: 'localhost:8080', 'idempotency-key': marked('key').padEnd(16, 'k') }));
  });
  await scenario('GET /v1/exports/:id/download', async () => ok(await send(consoleApp, 'GET', `/v1/exports/${auditExportId}/download`, undefined, { host: 'localhost:8080' })));
  await scenario('GET /v1/admin/overview', async () => ok(await send(consoleApp, 'GET', '/v1/admin/overview', undefined, { host: 'localhost:8080' })));
  await scenario('GET /v1/admin/teams', async () => expect(ok(await send(consoleApp, 'GET', '/v1/admin/teams', undefined, { host: 'localhost:8080' })).body).toContain(marked('team')));
  await scenario('GET /v1/admin/teams/:id/members', async () => expect(ok(await send(consoleApp, 'GET', `/v1/admin/teams/${OVERSEER}/members`, undefined, { host: 'localhost:8080' })).body).toContain(marked('person')));
  await scenario('POST /v1/admin/teams', async () => ok(await send(consoleApp, 'POST', '/v1/admin/teams', { name: marked('new team') }, { host: 'localhost:8080' })));
  await scenario('PUT /v1/admin/teams/:id', async () => ok(await send(consoleApp, 'PUT', `/v1/admin/teams/${OVERSEER}`, { name: marked('renamed team'), expectedVersion: 1 }, { host: 'localhost:8080' })));
  await scenario('DELETE /v1/admin/teams/:id', async () => ok(await send(consoleApp, 'DELETE', `/v1/admin/teams/${OVERSEER}`, undefined, { host: 'localhost:8080', 'if-match': '"1"' })));
  await scenario('POST /v1/admin/teams/:id/members', async () => ok(await send(consoleApp, 'POST', `/v1/admin/teams/${OVERSEER}/members`, { userId: OVERSEER, expectedVersion: 1 }, { host: 'localhost:8080' })));
  await scenario('DELETE /v1/admin/teams/:id/members/:userId', async () => ok(await send(consoleApp, 'DELETE', `/v1/admin/teams/${OVERSEER}/members/${OVERSEER}`, undefined, { host: 'localhost:8080', 'if-match': '"2"' })));
  await scenario('GET /v1/admin/users', async () => expect(ok(await send(consoleApp, 'GET', '/v1/admin/users', undefined, { host: 'localhost:8080' })).body).toContain(marked('name')));
  await scenario('PUT /v1/admin/policies/limits', () => send(consoleApp, 'PUT', `/v1/admin/policies/limits?${MARKER}=${MARKER}`, { sourceId: MARKER, limits: {}, expectedVersion: 0, [MARKER]: MARKER }, { host: 'localhost:8080' }));
  await scenario('GET /v1/admin/policies/limits', async () => ok(await send(consoleApp, 'GET', '/v1/admin/policies/limits?sourceId=demo', undefined, { host: 'localhost:8080' })));
  const grantsPath = `/v1/admin/users/${OVERSEER}/grants`;
  await scenario('GET /v1/admin/users/:id/grants', async () => expect(ok(await send(consoleApp, 'GET', grantsPath, undefined, { host: 'localhost:8080' })).body).toContain(marked('alias')));
  await scenario('PUT /v1/admin/users/:id/grants', async () => {
    ok(await send(consoleApp, 'PUT', grantsPath, { expectedVersion: 1, changes: [{ sourceId: inventedSource, held: true, sensitive: false }] }, { host: 'localhost:8080' }));
    await send(consoleApp, 'PUT', grantsPath, { expectedVersion: 1, changes: [], [marked('field')]: marked('value') }, { host: 'localhost:8080' });
  });
  const credentials = { name: `${MARKER}@example.test`, password: marked('password phrase') };
  // the shape of a token or a challenge, so the request is read and not only refused for its form
  const token = marked('token').padEnd(43, 'a');

  await scenario('GET /v1/auth/sign-in', async () => ok(await send(localApp, 'GET', '/v1/auth/sign-in')));
  await scenario('POST /v1/auth/local/login', () => send(localApp, 'POST', '/v1/auth/local/login', credentials));
  await scenario('POST /v1/auth/local/mfa', () => send(localApp, 'POST', '/v1/auth/local/mfa', { challenge: token, code: '000000' }));
  await scenario('POST /v1/auth/local/links/redeem', () => send(localApp, 'POST', '/v1/auth/local/links/redeem', { token, password: credentials.password, code: '000000' }));
  await scenario('POST /v1/auth/links/verify', async () => {
    ok(await send(signedIn, 'POST', '/v1/auth/links/verify', { sourceId: MARKER, entityType: marked('type'), stableId: marked('id'), caseRef: marked('case'), expires: MARKER, signature: marked('signature') }));
    ok(await send(signedIn, 'POST', '/v1/auth/links/verify', {}));
  });
  await scenario('POST /v1/auth/oidc/login', () => send(ssoApp, 'POST', '/v1/auth/oidc/login', { returnPath: `/${MARKER}` }));
  await scenario('GET /v1/auth/oidc/callback', () => send(ssoApp, 'GET', `/v1/auth/oidc/callback?code=${marked('code')}&state=${marked('state')}`));
  await scenario('GET /v1/auth/oidc/logout', () => send(ssoApp, 'GET', `/v1/auth/oidc/logout?${MARKER}=${MARKER}`));
  await scenario('POST /v1/auth/logout', () => send(signedIn, 'POST', '/v1/auth/logout', {}));
  await scenario('POST /v1/me/password', () => send(signedIn, 'POST', '/v1/me/password', { currentPassword: credentials.password, code: '000000', newPassword: marked('next password phrase') }));
  await askHostile(localApp);
  await askHostile(ssoApp);
}

async function sweepRemovals(): Promise<void> {
  const store = memoryAppStore();
  const id = '0192f000-0000-7000-8000-0000000000c9';
  store.investigations.push({ id, sourceId: 'demo', sourceIdentityHash: 'identity', ownerId: person.id, title: marked('title'), caseRef: marked('case'), startingEntityType: 'widget', startingStableId: marked('W-1'), status: 'open', createdAt: '2026-10-01T10:00:00.000Z', lastEditedAt: '2026-10-01T10:00:00.000Z', closedAt: null, archivedAt: null, version: 1 });
  await store.deleteInvestigation({ investigationId: id, ownerId: person.id, expectedVersion: 1, retentionDays: async () => -1, beforeCommit: () => Promise.resolve() });
  const deps = { ...idleExportDeps(), audit: log.sink, logger: createLogger({ write: () => undefined }) };
  const directory = mkdtempSync(join(tmpdir(), 'nbx-marker-packs-'));
  const packId = 'pack-0001';
  writeFileSync(join(directory, `${packId}.zip`), MARKER);
  const row = { pack_id: packId, source_id: 'demo', storage_key: `${packId}.zip`, size_bytes: MARKER.length, created_by: marked('person'), created_text: '2026-01-01T00:00:00Z' };
  const client = {
    query: (text: string) => Promise.resolve({ rows: text.includes('evidence_packs_claim') || text.includes('evidence_packs_purge') ? [row] : [], command: text }),
    release: () => undefined,
  };
  await scenario('api', async () => {
    expect(await purgeDeletedInvestigations({ ...deps, store })).toBe(1);
    await purgeDeletedPatterns({ ...deps, store: { ...store, purgeExpiredPatterns: async (beforeDelete) => beforeDelete({ id: marked('pattern'), sourceId: 'demo' }, MEMORY_TRANSACTION).then(() => 1) } });
    await purgeExpiredPacks({ pool: { query: () => Promise.resolve({ rows: [row] }), connect: () => Promise.resolve(client) }, audit: log.sink, directory, logger: { warn: () => undefined, info: () => undefined } }, 1);
  });
  rmSync(directory, { recursive: true, force: true });
}

const webRoot = makeWebRoot();

beforeAll(async () => {
  await sweepGraph();
  await sweepEvidenceGroup();
  await sweepInvestigations();
  await sweepOversight();
  await sweepScreening();
  await sweepEvidence();
  await sweepAi();
  await sweepDecision(PACKS[0]);
  await sweepLookup(webRoot);
  await sweepSourceTest();
  await sweepCommands();
  await sweepSignIn(webRoot);
  await sweepRemovals();
}, 50_000);

afterAll(async () => {
  for (const close of closing.reverse()) await close();
  for (const folder of [webRoot, exportWebRoot]) rmSync(folder, { recursive: true, force: true });
  removeAskFolders();
  removeAgentBootFolders();
  removeLookupFolders();
});

const namedBy = (rule: string): readonly string[] => {
  const found = RULES[rule];
  return found !== undefined && 'events' in found ? [...new Set(found.events.map((event) => event.name))] : [];
};
const succeeded = (events: readonly AuditEvent[]): ReadonlySet<string> => new Set(events.filter((event) => event.result === 'success' || event.result === 'partial').map((event) => event.action));
const excepted = (rule: string): boolean => namedBy(rule).length > 0 && namedBy(rule).every((event) => `${rule} > ${event}` in NOT_WRITTEN);
const uncovered = (rules: readonly string[]): string[] => rules.filter((rule) => !ran.has(rule) && !(rule in NO_SCENARIO) && !excepted(rule));
const leaksOf = (events: readonly AuditEvent[]): string[] => events.flatMap((event) => markerPaths(event, MARKERS).map((path) => `${event.action} ${path}`));

/** The gate reads a source's indexes for whichever request needs them first, and records that read; no row that reads a source names it for that. */
const THE_GATES_SCHEMA_READ = 'source.schema_indexes';
/** Written before any read of a person who asks for values without the mask, by whichever route reads the source for them. */
const THE_REVEAL = 'sensitive.access';
/** What a read by references writes of its own, its counts among them; `graph.read_refs` in a row stands for these. */
const BY_REFERENCE = ['entity.load', 'edge.load', 'edge.aggregate_sample', 'edge.aggregate_summary', 'edge.derived_support', 'entity.degree_preview'];
/** The routes that run one named read: their events are the ones a route that runs asked reads may write. */
const NAMED_READ_ROUTES = [
  'GET /v1/entities/:sourceId/:entityType/:stableId',
  'GET /v1/edges/:ref',
  'POST /v1/search/entities',
  'POST /v1/graph/expand',
  'POST /v1/graph/preview-expansion',
  'POST /v1/graph/derived-neighbors',
  'POST /v1/graph/paths',
  'POST /v1/graph/coverage',
  'POST /v1/templates/:id/run',
  'POST /v1/patterns/run',
];

function allowedOf(rule: AuditRule | undefined, rules: Readonly<Record<string, AuditRule>>): ReadonlySet<string> {
  const names = (each: AuditRule | undefined) => (each !== undefined && 'events' in each ? each.events.map((event) => event.name) : []);
  const named = names(rule);
  const asked = rule?.runsAskedReads === true ? NAMED_READ_ROUTES.flatMap((route) => names(rules[route])).filter((name) => name !== 'request.replay') : [];
  // a row that records nothing is allowed nothing
  const gates = named.length === 0 ? [] : [THE_GATES_SCHEMA_READ, ...(rule?.releases === 'source' ? [THE_REVEAL] : [])];
  return new Set([...gates, ...named, ...asked, ...(named.includes('graph.read_refs') ? BY_REFERENCE : [])]);
}

/** An event of a run carries the run's own trace and no request's: it is held to the row of the route that writes it. */
function routeOf(event: AuditEvent): string | undefined {
  if (!event.traceId.startsWith('run-')) return routeOfTrace.get(event.traceId);
  return event.action === 'agent.run.decision' ? 'POST /v1/agent/investigations/:id/runs/:runId/continuation' : 'POST /v1/agent/investigations/:id/runs';
}

const delivered = (events: readonly AuditEvent[]): AuditEvent[] => events.filter((event) => event.result === 'success' || event.result === 'partial');

/** The events a row leaves out: each as the rule and the action. Refusals are not listed in the table, so only what was delivered is held to it. */
function unlisted(written: readonly (readonly [string, AuditEvent])[], rules: Readonly<Record<string, AuditRule>>): string[] {
  const out = written.filter(([rule, event]) => !allowedOf(rules[rule], rules).has(event.action)).map(([rule, event]) => `${rule} > ${event.action}`);
  return [...new Set(out)].sort();
}

describe('what every route and command records', () => {
  it('has a scenario or a reason for every rule', () => {
    expect(uncovered(Object.keys(RULES))).toEqual([]);
    expect(uncovered([...Object.keys(RULES), 'GET /v1/new-read'])).toEqual(['GET /v1/new-read']);
    // a reason for a rule with no scenario is of a rule that is there, names no event and indeed has none
    expect(Object.keys(NO_SCENARIO).filter((rule) => !(rule in RULES) || namedBy(rule).length > 0 || ran.has(rule))).toEqual([]);
  });

  it('holds every event of every rule, written as a success or a partial one', () => {
    const missing = Object.keys(RULES).flatMap((rule) => namedBy(rule).filter((event) => !succeeded(ran.get(rule) ?? []).has(event)).map((event) => `${rule} > ${event}`));
    expect(missing.filter((each) => !(each in NOT_WRITTEN))).toEqual([]);
  });

  it('names in the row of a route every event it writes when it does what it is for, and in the row of a command', () => {
    const everything = delivered(log.all());
    const byRoute = everything.flatMap((event) => {
      const rule = routeOf(event);
      return rule === undefined ? [] : [[rule, event] as const];
    });
    const byCommand = Object.keys(COMMAND_RULES).flatMap((rule) => delivered(ran.get(rule) ?? []).map((event) => [rule, event] as const));
    expect(byRoute.length).toBeGreaterThan(200);
    expect(unlisted([...byRoute, ...byCommand], RULES)).toEqual([]);

    // what was written outside a request and outside a run, by a job or a command, is named somewhere
    const somewhere = new Set(Object.values(RULES).flatMap((rule) => [...allowedOf(rule, RULES)]));
    expect([...new Set(everything.filter((event) => routeOf(event) === undefined && !somewhere.has(event.action)).map((event) => event.action))]).toEqual([]);

    // a row that loses an event is found, whether a request or a run wrote it
    for (const [route, lost] of [['POST /v1/investigations/:id/status', 'graph.read_refs'], ['POST /v1/agent/investigations/:id/runs', 'agent.run.closed']] as const) {
      const rule = RULES[route];
      if (rule === undefined || !('events' in rule)) throw new Error(`no events: ${route}`);
      const without = { ...RULES, [route]: { ...rule, events: rule.events.filter((event) => event.name !== lost) } };
      expect(unlisted(byRoute, without)).toContain(`${route} > ${lost}`);
    }
  });

  it('records no open of an investigation for the list of them or for the details of an export', () => {
    for (const rule of ['GET /v1/investigations', 'GET /v1/exports/:id']) {
      expect(ran.has(rule)).toBe(true);
      expect((ran.get(rule) ?? []).map((event) => event.action)).not.toContain('investigation.open');
    }
  });

  it('has a reason only for an event that a rule names and that was not written so', () => {
    const stale = Object.keys(NOT_WRITTEN).filter((key) => {
      const [rule = '', event = ''] = key.split(' > ');
      return !namedBy(rule).includes(event) || succeeded([...(ran.get(rule) ?? []), ...(hostile.get(rule) ?? [])]).has(event);
    });
    expect(stale).toEqual([]);
  });

  it('names a test that is there, and that holds the rule, wherever a reason says the event is proved elsewhere', () => {
    const provedBy = (proof: string) => Object.keys(NOT_WRITTEN).filter((key) => NOT_WRITTEN[key]?.includes(proof)).map((key) => key.split(' > '));
    const postgres = readFileSync(join(repoRoot, POSTGRES_PROOF), 'utf8');
    expect(provedBy(POSTGRES_PROOF).length).toBeGreaterThan(0);
    expect(provedBy(POSTGRES_PROOF).filter(([rule]) => !postgres.includes(`'${rule}'`))).toEqual([]);
    const turns = readFileSync(join(repoRoot, TURN_PROOF), 'utf8');
    expect(provedBy(TURN_PROOF).length).toBeGreaterThan(0);
    expect(provedBy(TURN_PROOF).filter(([, event]) => !turns.includes(`eventOfAction(r.events, '${event}')).toBeDefined()`))).toEqual([]);
    for (const [event, proof] of Object.entries(RETENTION_PROOFS)) {
      expect(provedBy(proof)).toEqual([['api', event]]);
      expect(readFileSync(join(repoRoot, proof), 'utf8')).toContain(`action = '${event}'`);
    }
  });

  it('keeps no marker in any stored event, whichever writer took it', () => {
    const attributed = [...ran, ...hostile].flatMap(([rule, events]) => leaksOf(events).map((leak) => `${rule}: ${leak}`));
    expect([...new Set(attributed)]).toEqual([]);
    expect([...new Set(leaksOf(log.all()))]).toEqual([]);
    expect(log.all().length).toBeGreaterThan(100);
  });

  it('finds a marker an event holds: in any case, percent-encoded, in base64, as a field name and as the pack title', () => {
    const event: AuditEvent = { actorId: 'a', actorRole: null, action: 'entity.load', result: 'success', traceId: 'QZMK-trace', sourceId: 'q%7Amk', resourceRef: Buffer.from(marked('W-1')).toString('base64'), resourceType: PACK_TITLE.toLowerCase() };
    expect(leaksOf([event])).toEqual(['entity.load traceId', 'entity.load sourceId', 'entity.load resourceRef', 'entity.load resourceType']);
    expect(markerPaths({ detail: { [marked('key')]: 1, list: ['clean', marked('value')] } }, MARKERS)).toEqual([`detail.${marked('key')} (field name)`, 'detail.list.1']);
    expect(leaksOf([{ actorId: 'a', actorRole: null, action: 'entity.load', result: 'success', traceId: 'clean' }])).toEqual([]);
  });
});
