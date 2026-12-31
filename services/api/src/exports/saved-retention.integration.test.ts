import { randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { errorResponseSchema, exportSchema, investigationListResponseSchema, type AuditEvent } from '@neburyx/contracts';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import { rows } from '../testing/database.js';
import { rigStores, startRig } from '../testing/investigation-rig.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { startPostgres, type TestPostgres } from '../testing/postgres.js';
import { webRoot } from '../testing/start-api.js';
import { createExportFileStore } from './store.js';

const mapping = parseMapping(fileOf(baseSource({ id: 'demo', entities: [{ type: 'widget', label: 'Widget', stable_id: 'widgetId' }], relationships: [] })), 'neburyx.yaml');
const entity = { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' };
const DAY = 86_400_000;
const EXPORTS = 'retention.exports_days';
const DELETED = 'retention.deleted_investigations_days';

let postgres: TestPostgres;
const directories: string[] = [];

beforeAll(async () => {
  postgres = await startPostgres();
});

afterAll(async () => {
  await Promise.all(rigStores.map((store) => store.close()));
  await postgres.stop();
  rmSync(webRoot, { recursive: true, force: true });
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
});

async function running() {
  const directory = join(mkdtempSync(join(tmpdir(), 'nbx-retention-it-')), 'exports');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  directories.push(directory);
  const files = createExportFileStore(directory);
  const rig = await startRig(postgres, mapping, { exportFiles: files, logger: createLogger({ write: () => undefined }) });
  const principal = await rig.store.localPrincipal();
  const url = rig.database.ownerUrl;
  let version = 1;
  const save = async (key: string, value: unknown) => {
    version += 1;
    await rows(url, `INSERT INTO settings (key, version, value, updated_by) VALUES ($1, $2, $3::jsonb, $4)`, [key, version, JSON.stringify(value), principal.id]);
  };
  const exportOf = (id: string, key = `key-${randomUUID()}`, body: object = { kind: 'view', format: 'json', entities: [entity] }) =>
    rig.app.inject({ method: 'POST', url: `/v1/investigations/${id}/exports`, headers: { 'content-type': 'application/json', 'idempotency-key': key }, payload: body });
  const daysToExpiry = async (id: string) => {
    const [row] = await rows(url, 'SELECT expires_at, created_at FROM exports WHERE id = $1', [id]);
    return Math.round(((row?.['expires_at'] as Date).getTime() - (row?.['created_at'] as Date).getTime()) / DAY);
  };
  const daysToPurge = async (table: 'investigations' | 'saved_patterns', id: string) => {
    const [row] = await rows(url, `SELECT purge_after, deleted_at FROM ${table} WHERE id = $1`, [id]);
    return Math.round(((row?.['purge_after'] as Date).getTime() - (row?.['deleted_at'] as Date).getTime()) / DAY);
  };
  const savePattern = async () => {
    const events: AuditEvent[] = [];
    const result = await rig.store.savePattern(
      { sourceId: 'demo', name: `Ring ${randomUUID()}`, kind: 'preset-run', presetId: 'linked-makers', templateId: 'linked-entities', templateVersion: 1, params: { maxHops: 2 }, definition: null, anchor: null },
      { principal, traceId: 't', audit: { record: async (event) => void events.push(event) } },
    );
    if (result.outcome !== 'saved') throw new Error('not saved');
    return result.row.id;
  };
  const deletePattern = (id: string) => rig.app.inject({ method: 'DELETE', url: `/v1/patterns/${id}`, headers: { 'if-match': '"1"' } });
  return { rig, url, files, save, exportOf, daysToExpiry, daysToPurge, savePattern, deletePattern };
}

const codeOf = (response: { statusCode: number; json: () => unknown }) => [response.statusCode, errorResponseSchema.parse(response.json()).error.code];

describe('a retention saved in the console, against Postgres', () => {
  it('drives the date of a new export and of a new deletion, and moves none written before', async () => {
    const { rig, save, exportOf, daysToExpiry, daysToPurge, savePattern, deletePattern } = await running();
    const first = (await rig.open()).investigation.id;
    const key = `key-${randomUUID()}`;
    const early = exportSchema.parse((await exportOf(first, key)).json());
    expect((await rig.removeInvestigation(first, 1)).statusCode).toBe(200);
    await save(EXPORTS, 30);
    await save(DELETED, 14);

    expect(await daysToExpiry(early.id)).toBe(7);
    expect(await daysToPurge('investigations', first)).toBe(30);
    expect((await rig.restoreInvestigation(first, 2)).statusCode).toBe(200);
    expect(exportSchema.parse((await exportOf(first, key)).json()).expiresAt).toBe(early.expiresAt);
    expect(await daysToExpiry(exportSchema.parse((await exportOf(first)).json()).id)).toBe(30);
    expect((await rig.removeInvestigation(first, 3)).statusCode).toBe(200);
    expect(await daysToPurge('investigations', first)).toBe(14);
    const pattern = await savePattern();
    expect((await deletePattern(pattern)).statusCode).toBe(200);
    expect(await daysToPurge('saved_patterns', pattern)).toBe(14);
  });

  it('makes and deletes nothing while the saved value cannot be read, and works again once it can', async () => {
    const { rig, url, files, save, exportOf, savePattern, deletePattern } = await running();
    const id = (await rig.open()).investigation.id;
    const pattern = await savePattern();
    await save(EXPORTS, 0);
    await save(DELETED, 'soon');
    const state = async () => [
      await rows(url, 'SELECT version, deleted_at, purge_after FROM investigations WHERE id = $1', [id]),
      await rows(url, 'SELECT version, deleted_at, purge_after FROM saved_patterns WHERE id = $1', [pattern]),
      await rows(url, 'SELECT id FROM exports'),
      await rows(url, "SELECT action FROM audit_events WHERE result = 'success' AND action IN ('export.create', 'investigation.delete', 'pattern.delete')"),
      await files.list(),
    ];
    const before = await state();
    const key = `key-${randomUUID()}`;
    expect(codeOf(await exportOf(id, key))).toEqual([503, 'RETENTION_UNAVAILABLE']);
    expect(codeOf(await exportOf(id, `key-${randomUUID()}`, { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity'], rows: [entity] }))).toEqual([503, 'RETENTION_UNAVAILABLE']);
    expect(codeOf(await rig.removeInvestigation(id, 1))).toEqual([503, 'RETENTION_UNAVAILABLE']);
    expect(codeOf(await deletePattern(pattern))).toEqual([503, 'RETENTION_UNAVAILABLE']);
    expect(await state()).toEqual(before);
    expect(investigationListResponseSchema.parse((await rig.get('/v1/investigations')).json())).not.toHaveProperty('retention');

    await save(EXPORTS, 1);
    await save(DELETED, 1);
    expect((await exportOf(id, key)).statusCode).toBe(201);
    expect((await deletePattern(pattern)).statusCode).toBe(200);
    expect((await rig.removeInvestigation(id, 1)).statusCode).toBe(200);
  });
});
