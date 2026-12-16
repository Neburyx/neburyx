import { chmod, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidencePackListSchema, type PrincipalResolver, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute, createListRoutes, createLocalEvidencePackStore, createPackDownloadRoute, createPackReadRoute, type EvidenceDb } from '@neburyx/ee-evidence';
import { testSigner } from '@neburyx/ee-evidence/testing';
import type { LightMyRequestResponse } from 'fastify';
import { stringify } from 'yaml';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createAppStore } from '../app-store.js';
import { createAuditStore } from '../audit/store-sink.js';
import { POOL_SIZE } from '../db/pool.js';
import { clearRegisteredExtension, type ExtensionLoader } from '../profile/extension.js';
import type { Principal } from '../seams/seams.js';
import { fixtureFolder, removeFixtureFolders, rows, runInProcess, testPool } from '../testing/database.js';
import { el, exportWebRoot, startExportRig, type ExportRigOptions } from '../testing/export-rig.js';
import { registeredRoutesOf } from '../app.js';
import { PROVED, sessionGuard, UNPROVED } from '../testing/session-guard.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { queuedAudit } from '../testing/queued-audit.js';
import { uuidv7 } from './uuid.js';

const SHIPPED = fileURLToPath(new URL('../../migrations', import.meta.url));
const PREVIEW_MIGRATIONS = fileURLToPath(new URL('../../../../ee/migrations', import.meta.url));
const PREVIEW_FILE = join(fixtureFolder({ 'neburyx.yaml': stringify({ sources: [], ai: { preview: true } }) }), 'neburyx.yaml');
const loader: ExtensionLoader = { load: () => Promise.resolve({ name: 'preview', routeGroups: [], migrationsDirectory: PREVIEW_MIGRATIONS }) };
const UNKNOWN = '0192f000-0000-7000-8000-00000000ffff';

let postgres: TestPostgres;
const cleanups: (() => Promise<void>)[] = [];
beforeAll(async () => {
  postgres = await startPostgres();
});
afterAll(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup();
  await postgres.stop();
  removeFixtureFolders();
  clearRegisteredExtension();
  rmSync(exportWebRoot, { recursive: true, force: true });
});

async function started(more: ExportRigOptions = {}) {
  const database = await postgres.newDatabase();
  const migrated = await runInProcess({ DATABASE_MIGRATION_URL: database.ownerUrl, DATABASE_APP_ROLE: database.appRole, NEBURYX_CONFIG: PREVIEW_FILE, NEBURYX_PROFILE: 'enterprise' }, SHIPPED, { extensionLoader: loader });
  expect(migrated.code).toBe(0);
  const directory = await mkdtemp(join(tmpdir(), 'pack-isolation-'));
  const pool = testPool(database.appUrl);
  const audit = createAuditStore({ databaseUrl: database.appUrl, poolSize: POOL_SIZE, connectionTimeoutMs: 5000, statementTimeoutMs: 5000, queryTimeoutMs: 5000, newId: uuidv7, onConnectionError: () => undefined });
  const evidence = createLocalEvidencePackStore({ directory, db: pool as EvidenceDb });
  const store = createAppStore(database.appUrl, () => undefined, { migrationsDirectory: SHIPPED });
  await store.initialize();
  const author = await store.localPrincipal();
  const otherId = uuidv7();
  await rows(database.ownerUrl, `INSERT INTO users (id, issuer, subject, display_name, role) VALUES ($1, 'issuer', 'second', 'Second person', 'investigator')`, [otherId]);
  const other: Principal = { id: otherId, displayName: 'Second person', role: 'investigator' };
  const principals: PrincipalResolver = { resolve: async ({ cookie }) => (cookie === 'who=other' ? other : author) };
  const durable = audit.sink;
  const deps = { current: () => ({ ready: true as const, store: evidence, signer: testSigner }), durable: () => durable, logger: () => undefined };
  const extension: ProfileExtension = { name: 'evidence', routeGroups: [{ routes: [createCaptureRoute({ current: deps.current, audit: () => durable }), ...createListRoutes({ current: () => ({ ready: true, store: evidence }), retentionDays: () => undefined }), createPackReadRoute(deps), createPackDownloadRoute(deps)] }] };
  const rig = await startExportRig({ extension, store, principals, auditMember: queuedAudit(durable).audit, ...more });
  cleanups.push(async () => {
    await rig.stop();
    await audit.close();
    await pool.end();
    await rm(directory, { recursive: true, force: true });
  });
  const as = (who: 'author' | 'other') => ({
    get: (url: string) => rig.app.inject({ url, headers: { cookie: `who=${who}` } }),
    capture: (investigationId: string) => rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigationId}/evidence-packs`, headers: { cookie: `who=${who}`, 'content-type': 'application/json', 'idempotency-key': `isolation-${uuidv7()}` }, payload: JSON.stringify({ entities: [el('widget', 'W-1'), el('widget', 'W-2')] }) }),
  });
  const packs = () => rows(database.ownerUrl, 'SELECT * FROM evidence_packs ORDER BY pack_id');
  const files = async () => {
    const names = (await readdir(directory, { recursive: true })).sort();
    const held = await Promise.all(names.map(async (name) => ((await stat(join(directory, name))).isFile() ? [name, await readFile(join(directory, name), 'base64')] : undefined)));
    return held.filter((entry) => entry !== undefined);
  };
  return { rig, as, packs, files, database, directory };
}

const answerOf = (response: LightMyRequestResponse): unknown => {
  const { error } = response.json() as { error?: Record<string, unknown> };
  return [response.statusCode, error === undefined ? response.body : { ...error, traceId: undefined }];
};

describe('the evidence packs of one person', () => {
  it('are made, listed, read and downloaded by that person, and another person can do none of it, by ID or by list', async () => {
    const { rig, as, packs, files } = await started();
    const investigationId = (await rig.open()).id;
    const created = await as('author').capture(investigationId);
    expect(created.statusCode, created.body).toBe(201);
    const packId = String((created.json() as { packId: string }).packId);
    const listed = async (who: 'author' | 'other', url: string) => {
      const response = await as(who).get(url);
      expect(response.statusCode, response.body).toBe(200);
      return evidencePackListSchema.parse(response.json()).items.length;
    };
    expect(await listed('author', '/v1/evidence-packs')).toBe(1);
    expect(await listed('author', `/v1/investigations/${investigationId}/evidence-packs`)).toBe(1);
    for (const suffix of ['', '/download']) expect((await as('author').get(`/v1/evidence-packs/${packId}${suffix}`)).statusCode).toBe(200);
    const before = JSON.stringify(await packs());
    const filesBefore = await files();
    expect(filesBefore.length).toBeGreaterThan(0);

    expect(await listed('other', '/v1/evidence-packs')).toBe(0);
    const pairs = [
      [() => as('other').get(`/v1/investigations/${investigationId}/evidence-packs`), () => as('other').get(`/v1/investigations/${UNKNOWN}/evidence-packs`)],
      [() => as('other').get(`/v1/evidence-packs/${packId}`), () => as('other').get(`/v1/evidence-packs/${UNKNOWN}`)],
      [() => as('other').get(`/v1/evidence-packs/${packId}/download`), () => as('other').get(`/v1/evidence-packs/${UNKNOWN}/download`)],
      [() => as('other').capture(investigationId), () => as('other').capture(UNKNOWN)],
    ] as const;
    for (const [index, [foreign, unknown]] of pairs.entries()) {
      const answer = answerOf(await foreign());
      expect(answer, String(index)).toEqual(answerOf(await unknown()));
      expect(answer, String(index)).toMatchObject([404, { code: 'NOT_FOUND' }]);
    }
    expect(JSON.stringify(await packs())).toBe(before);
    expect(await files()).toEqual(filesBefore);
    expect((await as('author').get(`/v1/evidence-packs/${packId}/download`)).statusCode).toBe(200);
  });
});

describe('a safe request under a session cookie with no proof', () => {
  it('changes no table, export file or pack file on any route, where the handlers run on real records', async () => {
    let denied = false;
    const { rig, as, files, database, directory } = await started({ deny: () => denied, signIn: sessionGuard() });
    const investigation = await rig.open();
    const exported = await rig.create(investigation.id, { kind: 'view', format: 'json', entities: [el('widget', 'W-1')] });
    expect(exported.statusCode, exported.body).toBe(201);
    const exportId = String((exported.json() as { id: string }).id);
    const captured = await as('author').capture(investigation.id);
    expect(captured.statusCode, captured.body).toBe(201);
    const packId = String((captured.json() as { packId: string }).packId);
    const tables = (await rows(database.ownerUrl, `SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' AND table_name !~ '^audit_events(_y[0-9]{4}m[0-9]{2})?$' ORDER BY table_name`)).map((row) => String(row['table_name']));
    const state = async () => JSON.stringify([
      await Promise.all(tables.map((table) => rows(database.ownerUrl, `SELECT * FROM "${table}" t ORDER BY t::text`))),
      await files(),
      (await readdir(rig.directory)).sort(),
    ]);
    const idOf = (url: string): string => (url.startsWith('/v1/exports/') ? exportId : url.startsWith('/v1/evidence-packs/') ? packId : url.startsWith('/v1/sources/') ? 'demo' : investigation.id);
    const safe = registeredRoutesOf(rig.app).filter((route) => route.permission === 'principal' && route.method === 'GET').map((route) => route.url.replace(':sourceId', 'demo').replace(':entityType', 'widget').replace(':stableId', 'W-1').replace(':id', idOf(route.url)));
    const sweep = async (): Promise<Map<string, number>> => new Map(await Promise.all(safe.map(async (url) => [url, (await rig.app.inject({ url, headers: UNPROVED })).statusCode] as const)));

    const before = await state();
    const allowed = await sweep();
    expect(await state()).toBe(before);
    for (const url of [`/v1/investigations/${investigation.id}`, `/v1/exports/${exportId}`, '/v1/evidence-packs', `/v1/investigations/${investigation.id}/evidence-packs`, '/v1/entities/demo/widget/W-1']) expect(allowed.get(url), url).toBe(200);
    const changing = [`/v1/exports/${exportId}/download`, `/v1/evidence-packs/${packId}`, `/v1/evidence-packs/${packId}/download`];
    for (const url of changing) expect(allowed.get(url), url).toBe(403);

    // the branches that write: the source is no longer the person's, and the stored pack is damaged
    for (const name of await readdir(directory, { recursive: true })) {
      if (!(await stat(join(directory, name))).isFile()) continue;
      await chmod(join(directory, name), 0o600);
      await writeFile(join(directory, name), 'damaged');
    }
    denied = true;
    const staged = await state();
    await sweep();
    expect(await state()).toBe(staged);
    denied = false;
    expect((await rig.app.inject({ url: `/v1/evidence-packs/${packId}/download`, headers: PROVED })).statusCode).toBe(500);
    denied = true;
    expect((await rig.app.inject({ url: `/v1/exports/${exportId}/download`, headers: PROVED })).statusCode).toBe(403);
    expect(await state()).not.toBe(staged);
  });
});
