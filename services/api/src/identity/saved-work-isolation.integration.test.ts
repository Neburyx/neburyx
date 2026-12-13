import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { entityViewKey, type PrincipalResolver, type ProfileExtension } from '@neburyx/contracts';
import { createPgAgentRunStore, createPgSavedListStore, createRunRecordReader, createSaveCheckedListRoute, createShowSavedListRoute } from '@neburyx/ee-ask';
import type { LightMyRequestResponse } from 'fastify';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createExportFileStore } from '../exports/store.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { createLogger } from '../logger.js';
import { uuidv7 } from './uuid.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess } from '../testing/database.js';
import { plainNode } from '../testing/entity-fixtures.js';
import { rigStores, startRig } from '../testing/investigation-rig.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { webRoot } from '../testing/start-api.js';

const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }, { type: 'gizmo', label: 'Gizmo', stable_id: 'gizmoId' }], relationships: [{ type: 'LINKS', from: 'widget', to: 'gizmo' }] })), 'neburyx.yaml');
const DEFINITION = { anchorType: 'widget', steps: [{ relationshipTypes: ['LINKS'], direction: 'out', arrivesAt: 'gizmo' }] };
const lines: string[] = [];
const NO_MATCH = { a: plainNode(['Widget'], { widgetId: 'W-1' }), bounded: false, stopListed: false, heavy: [], x: null, mid: [], r1: null, hops: 1 };
const patternRead = (call: ExecuteCall): ExecuteOutcome | undefined =>
  call.templateId === 'pattern' ? { status: 'rows', rows: [NO_MATCH] } : call.templateId === 'pattern-count' ? { status: 'rows', rows: [{ matches: 0, bounded: false, stopListed: false, supernodes: 0 }] } : undefined;
const UNKNOWN = '0192f000-0000-7000-8000-00000000ffff';
const JSON_BODY = { 'content-type': 'application/json' };

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };

let postgres: TestPostgres;
const directories: string[] = [];

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await Promise.all(opened.map((store) => store.close()));
  await Promise.all(rigStores.map((store) => store.close()));
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
  for (const directory of [...directories, webRoot]) rmSync(directory, { recursive: true, force: true });
});

type Who = 'a' | 'b';

interface Call {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly url: string;
  readonly payload?: object;
  readonly headers?: Readonly<Record<string, string>>;
}

const PLAN = 'plan.1';
const opened: { close(): Promise<void> }[] = [];

/** The routes of a saved checked list over their real stores, as the extension composes them. */
function checkedListRoutes(databaseUrl: () => string): ProfileExtension {
  let held: { runs: ReturnType<typeof createPgAgentRunStore>; lists: ReturnType<typeof createPgSavedListStore> } | undefined;
  // the database exists only once the rig is up, so the stores open at the first request
  const stores = () => {
    if (held === undefined) {
      const context = { databaseUrl: databaseUrl(), poolSize: 2, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: () => randomUUID(), onConnectionError: () => undefined };
      held = { runs: createPgAgentRunStore(context), lists: createPgSavedListStore(context) };
      opened.push(held.runs, held.lists);
    }
    return held;
  };
  const scope = { policyVersion: 'p1', mappingVersion: 'm1', patternListVersion: 'none', sourceId: 'demo', mask: false };
  const save = createSaveCheckedListRoute({
    get runs() {
      return stores().runs;
    },
    get lists() {
      return stores().lists;
    },
    get readRecord() {
      return createRunRecordReader({ store: stores().runs, planVersion: PLAN, resolveScope: () => Promise.resolve({ status: 'ok' as const, scope }) });
    },
    durable: () => ({ record: () => Promise.resolve() }),
    newId: () => randomUUID(),
  });
  const show = createShowSavedListRoute({
    get lists() {
      return stores().lists;
    },
    planVersion: () => PLAN,
  });
  return { name: 'preview', routeGroups: [{ routes: [save, show] }] };
}

/** A finished run of the person on their investigation with one read step; its ID. */
async function insertRun(databaseUrl: string, userId: string, investigationId: string): Promise<string> {
  const runId = randomUUID();
  const entry = { stepId: 'step-1', stepKey: 'read-selection', tool: 'a_tool', kind: 'read', outcome: 'ok', coverage: ['exact'], cost: { reads: 1, pages: 1, rows: 1, timeMs: 3 }, references: [entityViewKey({ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' })] };
  await rows(
    databaseUrl,
    `INSERT INTO agent_runs (id, user_id, investigation_id, source_id, mask, policy_version, mapping_version, plan_version, pattern_list_version, state, limit_reads, limit_time_ms, limit_steps, limit_rows, limit_references, started_at, deadline_at, ended_at, expires_at, owner_id, lease_until, step_summary, steps, usage_steps, completed_calls, released)
     VALUES ($1, $2, $3, 'demo', false, 'p1', 'm1', $4, 'none', 'finished', 100, 60000, 10, 1000, 1000, now(), now() + interval '1 minute', now(), now() + interval '1 hour', $5, now(), $6::jsonb, $7::jsonb, 1, 1, true)`,
    [runId, userId, investigationId, PLAN, randomUUID(), JSON.stringify([{ key: 'read-selection', producesLeads: false, state: 'done' }]), JSON.stringify([entry])],
  );
  return runId;
}

async function started(shared: boolean) {
  const directory = mkdtempSync(join(tmpdir(), 'nbx-isolation-'));
  directories.push(directory);
  const people: Partial<Record<Who, Principal>> = {};
  const principals: PrincipalResolver = { resolve: async ({ cookie }) => people[cookie === 'who=b' ? 'b' : 'a'] };
  let ownerUrl = '';
  let appUrl = '';
  const rig = await startRig(postgres, mapping, { extension: checkedListRoutes(() => appUrl), previewOn: true, exportFiles: createExportFileStore(directory), logger: createLogger({ write: (line: string) => void lines.push(line) }), seams: { ...communitySeams(), principals } }, patternRead);
  ownerUrl = rig.database.ownerUrl;
  appUrl = rig.database.appUrl;
  people.a = await rig.store.localPrincipal();
  const bId = uuidv7();
  await rows(rig.database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, 'issuer', 'second', 'Second person', 'investigator')`, [bId]);
  people.b = { id: bId, displayName: 'Second person', role: 'investigator' };
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: rig.database.ownerUrl, DATABASE_APP_ROLE: rig.database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect([migrated.code, migrated.stderr]).toEqual([0, '']);
  if (shared) {
    const teamId = uuidv7();
    await rows(rig.database.ownerUrl, `INSERT INTO teams (id, origin, external_group_id, name) VALUES ($1, 'sso', 'one-team', 'one-team')`, [teamId]);
    await rows(rig.database.ownerUrl, 'INSERT INTO team_members (team_id, user_id) VALUES ($1, $2), ($1, $3)', [teamId, people.a.id, bId]);
  }
  const call = (who: Who, sent: Call) => rig.app.inject({ method: sent.method, url: sent.url, headers: { cookie: `who=${who}`, ...(sent.payload === undefined ? {} : JSON_BODY), ...sent.headers }, ...(sent.payload === undefined ? {} : { payload: sent.payload }) });
  const files = () => readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter((name) => statSync(join(directory, name)).isFile()).sort().map((name) => [name, readFileSync(join(directory, name), 'base64')]);
  return { ...rig, call, files, ownerUrl };
}

const answerOf = (response: LightMyRequestResponse): unknown => {
  const body = response.body === '' ? undefined : (response.json() as { error?: { traceId?: string } });
  if (body?.error !== undefined) delete body.error.traceId;
  return { status: response.statusCode, body };
};

const WORK_TABLES = ['investigations', 'saved_views', 'exports', 'saved_patterns', 'checked_lists'] as const;

async function workOf(url: string): Promise<string> {
  const held = await Promise.all(WORK_TABLES.map((table) => rows(url, `SELECT * FROM ${table} ORDER BY id`)));
  return JSON.stringify(held);
}

async function madeBy(context: Awaited<ReturnType<typeof started>>, who: Who) {
  const call = (_: 'a', sent: Call) => context.call(who, sent);
  const opened = await call('a', { method: 'POST', url: '/v1/investigations', payload: { sourceId: 'demo', entity: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' } } });
  expect(opened.statusCode).toBe(201);
  const investigationId = String((opened.json() as { investigation: { id: string } }).investigation.id);
  const read = await call('a', { method: 'GET', url: `/v1/investigations/${investigationId}` });
  const draft = (read.json() as { draft: { version: number; layout: object; queryContext: object } }).draft;
  const viewSaved = await call('a', { method: 'POST', url: `/v1/investigations/${investigationId}/views`, payload: { name: 'A view', notes: null }, headers: { 'if-match': `"${draft.version}"` } });
  expect(viewSaved.statusCode).toBe(201);
  const viewId = String((viewSaved.json() as { view: { id: string } }).view.id);
  const exported = await call('a', { method: 'POST', url: `/v1/investigations/${investigationId}/exports`, payload: { kind: 'view', format: 'json', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }] }, headers: { 'idempotency-key': `key-${randomUUID()}` } });
  expect(exported.statusCode).toBe(201);
  const exportId = String((exported.json() as { id: string }).id);
  const patterned = await call('a', { method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', kind: 'definition', name: `A ring of ${who}`, definition: DEFINITION } });
  expect(patterned.statusCode).toBe(201);
  const patternId = String((patterned.json() as { id: string }).id);
  expect((await call('a', { method: 'GET', url: `/v1/exports/${exportId}/download` })).statusCode).toBe(200);
  const [person] = await rows(context.ownerUrl, 'SELECT owner_id FROM investigations WHERE id = $1', [investigationId]);
  const runId = await insertRun(context.ownerUrl, String(person?.['owner_id']), investigationId);
  const listSaved = await call('a', { method: 'POST', url: `/v1/investigations/${investigationId}/checked-lists`, payload: { runId } });
  expect([listSaved.statusCode, listSaved.body]).toEqual([201, expect.any(String)]);
  expect((await call('a', { method: 'GET', url: `/v1/investigations/${investigationId}/checked-list` })).statusCode).toBe(200);
  return { investigationId, viewId, exportId, patternId, draft, runId };
}

const workOfA = (context: Awaited<ReturnType<typeof started>>) => madeBy(context, 'a');

type Work = Awaited<ReturnType<typeof madeBy>>;

const BY_ID: readonly (readonly [string, (work: Work, id: (real: string) => string) => Call])[] = [
  ['the investigation and its draft', (work, id) => ({ method: 'GET', url: `/v1/investigations/${id(work.investigationId)}` })],
  ['its view list', (work, id) => ({ method: 'GET', url: `/v1/investigations/${id(work.investigationId)}/views` })],
  ['a draft write', (work, id) => ({ method: 'PUT', url: `/v1/investigations/${id(work.investigationId)}/draft`, payload: { layout: work.draft.layout, queryContext: work.draft.queryContext, notes: null }, headers: { 'if-match': `"${work.draft.version}"` } })],
  ['a rename', (work, id) => ({ method: 'PUT', url: `/v1/investigations/${id(work.investigationId)}`, payload: { title: 'Mine', expectedVersion: 1 } })],
  ['a status change', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/status`, payload: { status: 'closed', expectedVersion: 1 } })],
  ['a delete', (work, id) => ({ method: 'DELETE', url: `/v1/investigations/${id(work.investigationId)}`, headers: { 'if-match': '"1"' } })],
  ['a restore', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/restore`, payload: { expectedVersion: 1 } })],
  ['a view save', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/views`, payload: { name: 'Mine', notes: null }, headers: { 'if-match': `"${work.draft.version}"` } })],
  ['a view rename', (work, id) => ({ method: 'PUT', url: `/v1/investigations/${id(work.investigationId)}/views/${id(work.viewId)}`, payload: { name: 'Mine' }, headers: { 'if-match': '"1"' } })],
  ['a view delete', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/views/${id(work.viewId)}/delete`, payload: {}, headers: { 'if-match': '"1"' } })],
  ['a view restore', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/views/${id(work.viewId)}/restore`, headers: { 'if-match': `"${work.draft.version}"` } })],
  ['an export creation', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/exports`, payload: { kind: 'view', format: 'json', entities: [{ sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }] }, headers: { 'idempotency-key': `key-${randomUUID()}` } })],
  ['an export record', (work, id) => ({ method: 'GET', url: `/v1/exports/${id(work.exportId)}` })],
  ['an export download', (work, id) => ({ method: 'GET', url: `/v1/exports/${id(work.exportId)}/download` })],
  ['a run of a private pattern', (work, id) => ({ method: 'POST', url: `/v1/patterns/${id(work.patternId)}/run`, payload: { anchor: { entityType: 'widget', stableId: 'W-1' } }, headers: { 'idempotency-key': `key-${randomUUID()}` } })],
  ['a copy of a private pattern', (work, id) => ({ method: 'POST', url: `/v1/patterns/${id(work.patternId)}/copy` })],
  ['a change of a private pattern', (work, id) => ({ method: 'PUT', url: `/v1/patterns/${id(work.patternId)}`, payload: { name: 'Mine', expectedVersion: 1 } })],
  ['a delete of a private pattern', (work, id) => ({ method: 'DELETE', url: `/v1/patterns/${id(work.patternId)}`, headers: { 'if-match': '"1"' } })],
  ['the saved checked list', (work, id) => ({ method: 'GET', url: `/v1/investigations/${id(work.investigationId)}/checked-list` })],
  ['a save of a checked list', (work, id) => ({ method: 'POST', url: `/v1/investigations/${id(work.investigationId)}/checked-lists`, payload: { runId: work.runId } })],
];

describe.each([
  ['with no team', false],
  ['who shares a team with the other', true],
])('the saved work of one person %s', (_, shared) => {
  it('answers either person for the other’s by ID exactly as an unknown ID does, and the work stays as it was', async () => {
    const context = await started(shared);
    const work = { a: await madeBy(context, 'a'), b: await madeBy(context, 'b') };
    const before = await workOf(context.ownerUrl);
    const filesBefore = context.files();
    expect(filesBefore.length).toBeGreaterThan(0);
    for (const [owner, other] of [['a', 'b'], ['b', 'a']] as const) {
      for (const [name, callOf] of BY_ID) {
        const foreign = answerOf(await context.call(other, callOf(work[owner], (real) => real)));
        const unknown = answerOf(await context.call(other, callOf(work[owner], () => UNKNOWN)));
        expect(foreign, `${other}: ${name}`).toEqual(unknown);
        expect(foreign, `${other}: ${name}`).toMatchObject({ status: 404 });
      }
      for (const url of ['/v1/investigations', '/v1/views', '/v1/patterns?sourceId=demo']) {
        const listed = await context.call(other, { method: 'GET', url });
        expect(listed.statusCode, url).toBe(200);
        for (const id of [work[owner].investigationId, work[owner].viewId, work[owner].patternId]) expect(listed.body, `${other}: ${url}`).not.toContain(id);
      }
    }
    expect(await workOf(context.ownerUrl)).toBe(before);
    expect(context.files()).toEqual(filesBefore);
    await context.app.close();
  });

  it('answers each person’s own source and saved-work reads the same with memberships and without', async () => {
    const context = await started(shared);
    const work = { a: await madeBy(context, 'a'), b: await madeBy(context, 'b') };
    const urlsOf = (own: Work) => [
      '/v1/me',
      '/v1/sources',
      '/v1/entities/demo/widget/W-1',
      '/v1/investigations',
      `/v1/investigations/${own.investigationId}/views`,
      `/v1/exports/${own.exportId}`,
      '/v1/patterns?sourceId=demo',
      `/v1/investigations/${own.investigationId}/checked-list`,
    ];
    const answers = async () => {
      const held: (readonly [string, { status: number }])[] = [];
      for (const who of ['a', 'b'] as const) for (const url of urlsOf(work[who])) held.push([`${who} ${url}`, answerOf(await context.call(who, { method: 'GET', url })) as { status: number }]);
      return held;
    };
    const teamOf = async (origin: 'sso' | 'local', name: string) => {
      const teamId = uuidv7();
      await rows(context.ownerUrl, 'INSERT INTO teams (id, origin, external_group_id, name) VALUES ($1, $2, $3, $4)', [teamId, origin, origin === 'sso' ? name : null, name]);
      await rows(context.ownerUrl, 'INSERT INTO team_members (team_id, user_id) SELECT $1, id FROM users', [teamId]);
    };
    await teamOf('sso', 'another-team');
    const within = await answers();
    await rows(context.ownerUrl, 'DELETE FROM team_members');
    const without = await answers();
    await teamOf('local', 'administrator');
    const inOneMadeHere = await answers();

    for (const [url, answer] of within) expect(answer.status, url).toBe(200);
    expect(without).toEqual(within);
    expect(inOneMadeHere).toEqual(within);
    await context.app.close();
  });

  it('lets its own person do each thing another person is refused', async () => {
    const context = await started(shared);
    const work = await workOfA(context);
    const investigation = `/v1/investigations/${work.investigationId}`;
    const succeeds = async (sent: Call) => {
      const response = await context.call('a', sent);
      expect(response.statusCode, `${sent.method} ${sent.url} ${response.body}`).toBeLessThan(300);
      return (response.body === '' ? {} : response.json()) as { draft?: { version: number }; view?: { version: number }; investigation?: { version: number }; version?: number };
    };
    const read = async () => {
      const answer = await succeeds({ method: 'GET', url: investigation });
      return { draft: answer.draft?.version ?? 0, investigation: answer.investigation?.version ?? 0 };
    };
    await succeeds({ method: 'GET', url: `${investigation}/views` });
    await succeeds({ method: 'PUT', url: `${investigation}/draft`, payload: { layout: work.draft.layout, queryContext: work.draft.queryContext, notes: 'changed' }, headers: { 'if-match': `"${(await read()).draft}"` } });
    const saved = await succeeds({ method: 'POST', url: `${investigation}/views`, payload: { name: 'Second view', notes: null }, headers: { 'if-match': `"${(await read()).draft}"` } });
    const viewId = String((saved as { view?: { id?: string } }).view?.id);
    const renamed = await succeeds({ method: 'PUT', url: `${investigation}/views/${viewId}`, payload: { name: 'Renamed view' }, headers: { 'if-match': `"${saved.view?.version}"` } });
    await succeeds({ method: 'POST', url: `${investigation}/views/${viewId}/restore`, headers: { 'if-match': `"${(await read()).draft}"` } });
    await succeeds({ method: 'POST', url: `${investigation}/views/${viewId}/delete`, payload: {}, headers: { 'if-match': `"${renamed.view?.version ?? renamed.version}"` } });
    await succeeds({ method: 'GET', url: `/v1/exports/${work.exportId}` });
    await succeeds({ method: 'POST', url: `/v1/patterns/${work.patternId}/run`, payload: { anchor: { entityType: 'widget', stableId: 'W-1' } }, headers: { 'idempotency-key': `key-${randomUUID()}` } });
    await succeeds({ method: 'POST', url: `/v1/patterns/${work.patternId}/copy` });
    await succeeds({ method: 'PUT', url: `/v1/patterns/${work.patternId}`, payload: { name: 'Mine', expectedVersion: 1 } });
    await succeeds({ method: 'DELETE', url: `/v1/patterns/${work.patternId}`, headers: { 'if-match': '"2"' } });
    await succeeds({ method: 'PUT', url: investigation, payload: { title: 'Renamed', expectedVersion: (await read()).investigation } });
    await succeeds({ method: 'POST', url: `${investigation}/status`, payload: { status: 'closed', expectedVersion: (await read()).investigation } });
    await succeeds({ method: 'POST', url: `${investigation}/status`, payload: { status: 'open', expectedVersion: (await read()).investigation } });
    const last = (await read()).investigation;
    const deleted = await succeeds({ method: 'DELETE', url: investigation, headers: { 'if-match': `"${last}"` } });
    await succeeds({ method: 'POST', url: `${investigation}/restore`, payload: { expectedVersion: deleted.version ?? deleted.investigation?.version ?? last + 1 } });
    await context.app.close();
  });

  it('is in none of another person\'s lists, but for a pattern its owner shares, which others may read, run and copy and not change', async () => {
    const context = await started(shared);
    const work = await workOfA(context);
    for (const url of ['/v1/investigations', '/v1/views', '/v1/patterns?sourceId=demo', '/v1/evidence-packs']) {
      const answer = await context.call('b', { method: 'GET', url });
      if (url === '/v1/evidence-packs') expect(answer.json(), url).toMatchObject({ error: { code: 'EVIDENCE_UNAVAILABLE' } });
      else expect(answer.statusCode, url).toBe(200);
      for (const id of [work.investigationId, work.viewId, work.patternId]) expect(answer.body, url).not.toContain(id);
    }
    expect((await context.call('a', { method: 'PUT', url: `/v1/patterns/${work.patternId}`, payload: { visibility: 'shared', expectedVersion: 1 } })).statusCode).toBe(200);
    expect((await context.call('b', { method: 'GET', url: '/v1/patterns?sourceId=demo' })).body).toContain(work.patternId);
    expect((await context.call('b', { method: 'POST', url: `/v1/patterns/${work.patternId}/run`, payload: { anchor: { entityType: 'widget', stableId: 'W-1' } }, headers: { 'idempotency-key': `key-${randomUUID()}` } })).statusCode, lines.filter((line) => line.includes('"level":50')).join('')).toBe(200);
    expect((await context.call('b', { method: 'POST', url: `/v1/patterns/${work.patternId}/copy` })).statusCode).toBe(201);
    for (const sent of [
      { method: 'PUT', url: `/v1/patterns/${work.patternId}`, payload: { name: 'Mine', expectedVersion: 2 } },
      { method: 'PUT', url: `/v1/patterns/${work.patternId}`, payload: { visibility: 'private', expectedVersion: 2 } },
      { method: 'DELETE', url: `/v1/patterns/${work.patternId}`, headers: { 'if-match': '"2"' } },
    ] as const) {
      expect((await context.call('b', sent)).json(), sent.method).toMatchObject({ error: { code: 'ACCESS_DENIED' } });
    }
    await context.app.close();
  });

  it('keeps a deleted investigation from being restored by another person', async () => {
    const context = await started(shared);
    const work = await workOfA(context);
    const investigation = `/v1/investigations/${work.investigationId}`;
    const current = (await context.call('a', { method: 'GET', url: investigation })).json() as { investigation: { version: number } };
    expect((await context.call('a', { method: 'DELETE', url: investigation, headers: { 'if-match': `"${current.investigation.version}"` } })).statusCode).toBeLessThan(300);
    const before = await workOf(context.database.ownerUrl);
    const restore = (id: string) => context.call('b', { method: 'POST', url: `/v1/investigations/${id}/restore`, payload: { expectedVersion: current.investigation.version + 1 } });
    const foreign = answerOf(await restore(work.investigationId));
    expect(foreign).toEqual(answerOf(await restore(UNKNOWN)));
    expect(foreign).toMatchObject({ status: 404 });
    expect(await workOf(context.database.ownerUrl)).toBe(before);
    await context.app.close();
  });

  it('keeps each person\'s preferences apart', async () => {
    const context = await started(shared);
    const write = (who: Who, status: 'completed' | 'skipped') => context.call(who, { method: 'PUT', url: '/v1/me/preferences', payload: { preferences: { tour: status } } });
    const read = async (who: Who) => (await context.call(who, { method: 'GET', url: '/v1/me/preferences' })).json() as unknown;
    expect((await write('a', 'completed')).statusCode).toBe(200);
    expect(await read('b')).toEqual({ preferences: {} });
    expect((await write('b', 'skipped')).statusCode).toBe(200);
    expect(await read('a')).toEqual({ preferences: { tour: 'completed' } });
    expect(await read('b')).toEqual({ preferences: { tour: 'skipped' } });
    await context.app.close();
  });
});
