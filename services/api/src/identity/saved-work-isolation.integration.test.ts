import { randomUUID } from 'node:crypto';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { PrincipalResolver } from '@neburyx/contracts';
import type { LightMyRequestResponse } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createExportFileStore } from '../exports/store.js';
import type { ExecuteCall, ExecuteOutcome } from '../gate/executor.js';
import { createLogger } from '../logger.js';
import { uuidv7 } from './uuid.js';
import { parseMapping } from '../mapping/load.js';
import { communitySeams } from '../seams/community-seams.js';
import type { Principal } from '../seams/seams.js';
import { rows } from '../testing/database.js';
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

let postgres: TestPostgres;
const directories: string[] = [];

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await Promise.all(rigStores.map((store) => store.close()));
  await postgres.stop();
  for (const directory of [...directories, webRoot]) rmSync(directory, { recursive: true, force: true });
});

type Who = 'a' | 'b';

interface Call {
  readonly method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  readonly url: string;
  readonly payload?: object;
  readonly headers?: Readonly<Record<string, string>>;
}

async function started() {
  const directory = mkdtempSync(join(tmpdir(), 'nbx-isolation-'));
  directories.push(directory);
  const people: Partial<Record<Who, Principal>> = {};
  const principals: PrincipalResolver = { resolve: async ({ cookie }) => people[cookie === 'who=b' ? 'b' : 'a'] };
  const rig = await startRig(postgres, mapping, { exportFiles: createExportFileStore(directory), logger: createLogger({ write: (line: string) => void lines.push(line) }), seams: { ...communitySeams(), principals } }, patternRead);
  people.a = await rig.store.localPrincipal();
  const bId = uuidv7();
  await rows(rig.database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, 'issuer', 'second', 'Second person', 'investigator')`, [bId]);
  people.b = { id: bId, displayName: 'Second person', role: 'investigator' };
  const call = (who: Who, sent: Call) => rig.app.inject({ method: sent.method, url: sent.url, headers: { cookie: `who=${who}`, ...(sent.payload === undefined ? {} : JSON_BODY), ...sent.headers }, ...(sent.payload === undefined ? {} : { payload: sent.payload }) });
  const files = () => readdirSync(directory, { recursive: true, encoding: 'utf8' }).filter((name) => statSync(join(directory, name)).isFile()).sort().map((name) => [name, readFileSync(join(directory, name), 'base64')]);
  return { ...rig, call, files };
}

const answerOf = (response: LightMyRequestResponse): unknown => {
  const body = response.body === '' ? undefined : (response.json() as { error?: { traceId?: string } });
  if (body?.error !== undefined) delete body.error.traceId;
  return { status: response.statusCode, body };
};

const WORK_TABLES = ['investigations', 'saved_views', 'exports', 'saved_patterns'] as const;

async function workOf(url: string): Promise<string> {
  const held = await Promise.all(WORK_TABLES.map((table) => rows(url, `SELECT * FROM ${table} ORDER BY id`)));
  return JSON.stringify(held);
}

async function workOfA(context: Awaited<ReturnType<typeof started>>) {
  const { call } = context;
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
  const patterned = await call('a', { method: 'POST', url: '/v1/patterns', payload: { sourceId: 'demo', kind: 'definition', name: 'A ring', definition: DEFINITION } });
  expect(patterned.statusCode).toBe(201);
  const patternId = String((patterned.json() as { id: string }).id);
  expect((await call('a', { method: 'GET', url: `/v1/exports/${exportId}/download` })).statusCode).toBe(200);
  return { investigationId, viewId, exportId, patternId, draft };
}

type Work = Awaited<ReturnType<typeof workOfA>>;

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
];

describe('the saved work of one person', () => {
  it('answers another person by ID exactly as an unknown ID does, and stays as it was', async () => {
    const context = await started();
    const work = await workOfA(context);
    const before = await workOf(context.database.ownerUrl);
    const filesBefore = context.files();
    expect(filesBefore.length).toBeGreaterThan(0);
    for (const [name, callOf] of BY_ID) {
      const foreign = answerOf(await context.call('b', callOf(work, (real) => real)));
      const unknown = answerOf(await context.call('b', callOf(work, () => UNKNOWN)));
      expect(foreign, name).toEqual(unknown);
      expect(foreign, name).toMatchObject({ status: 404 });
    }
    expect(await workOf(context.database.ownerUrl)).toBe(before);
    expect(context.files()).toEqual(filesBefore);
    await context.app.close();
  });

  it('lets its own person do each thing another person is refused', async () => {
    const context = await started();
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
    const context = await started();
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
    const context = await started();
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
    const context = await started();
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
