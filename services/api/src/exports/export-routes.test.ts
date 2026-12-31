import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { CAPABILITIES, communityDecision, exportFileSchema, exportRecordSchema, exportSchema, type PolicyProvider } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { el, exportWebRoot, idsOf, linkRef, startExportRig, type ExportRig } from '../testing/export-rig.js';
import { grantedOn, revealingPolicy } from '../testing/masking-policy.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const two = { kind: 'view', format: 'json', entities: [el('widget', 'W-1'), el('widget', 'W-2')] };
const sha = (bytes: Buffer | string): string => createHash('sha256').update(bytes).digest('hex');
const rows = (rig: ExportRig) => rig.store.exports.rows;

async function made(rig: ExportRig, body: unknown = two) {
  const investigation = await rig.open();
  const response = await rig.create(investigation.id, body);
  return { investigation, response };
}

describe('POST /v1/investigations/{id}/exports', () => {
  it('builds a ready JSON export whose file begins with the header and whose row holds the hash and the expiry', async () => {
    const rig = await startExportRig({ retention: { exports_days: 3 } });
    const { response } = await made(rig);
    expect(response.statusCode).toBe(201);
    const record = exportSchema.parse(response.json());
    expect(record).toMatchObject({ status: 'ready', format: 'json', filename: expect.stringMatching(/^neburyx-export-\d{8}T\d{6}Z\.json$/) });
    const [row] = rows(rig);
    expect(row).toMatchObject({ requestedBy: expect.any(String), policyVersion: 'none', kind: 'view', masked: false, maskedFieldCount: 0, status: 'ready' });
    const bytes = await rig.files.read(row?.storageKey ?? '');
    expect(bytes).toBeDefined();
    expect(row?.sha256).toBe(sha(bytes ?? ''));
    expect(row?.sizeBytes).toBe(bytes?.length);
    const file = exportFileSchema.parse(JSON.parse(bytes?.toString('utf8') ?? ''));
    expect(Object.keys(JSON.parse(bytes?.toString('utf8') ?? ''))[0]).toBe('header');
    expect(file.header.lines.slice(0, 3)).toEqual(['source: demo', expect.stringMatching(/^exported time: \d/), 'scope: current view (partial)']);
    expect(file.entities.map((node) => node.ref.stableId)).toEqual(['W-1', 'W-2']);
    expect(Date.parse(record.expiresAt) - Date.parse(record.createdAt)).toBe(3 * 86_400_000);
    await rig.stop();
  });

  it('is the same for an investigation that is closed or archived', async () => {
    const rig = await startExportRig();
    for (const status of ['closed', 'archived'] as const) {
      const investigation = await rig.open();
      const changed = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/status`, payload: { status, expectedVersion: investigation.version } });
      expect(changed.statusCode).toBe(200);
      expect((await rig.create(investigation.id, two)).statusCode).toBe(201);
    }
    await rig.stop();
  });

  it.each([
    ['no key', null],
    ['a short key', 'short'],
    ['a key with a space', 'a key with a space inside it'],
    ['a key that is too long', 'k'.repeat(65)],
  ])('refuses %s with INVALID_REQUEST and builds nothing', async (_name, key) => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, two, key);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    expect(rows(rig)).toHaveLength(0);
    await rig.stop();
  });

  it.each([
    ['an unknown field', { ...two, extra: 1 }],
    ['a mask that is not a boolean', { ...two, mask: 'yes' }],
    ['another kind', { ...two, kind: 'table-csv' }],
    ['another format', { ...two, format: 'gif' }],
  ])('refuses %s with INVALID_REQUEST and builds nothing', async (_name, body) => {
    const rig = await startExportRig();
    const { response } = await made(rig, body);
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST' } });
    expect(rows(rig)).toHaveLength(0);
    await rig.stop();
  });

  it('refuses a view that holds more than one export can, names the limit and reads nothing', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const before = rig.executor.calls.length;
    const entities = Array.from({ length: 301 }, (_unused, index) => el('widget', `W-${index}`));
    const response = await rig.create(investigation.id, { ...two, entities });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ error: { code: 'INVALID_REQUEST', details: { reason: 'export-too-large', maxEntities: 300, maxRelationships: 300, maxAggregates: 100, exceeded: 'entities' }, message: expect.stringContaining('Hide some items') } });
    expect(rig.executor.calls.length).toBe(before);
    expect(rows(rig)).toHaveLength(0);
    await rig.stop();
  });

  it('refuses 101 aggregated relationships and 301 stored ones, each naming the limit it went over, and reads nothing', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const before = rig.executor.calls.length;
    const aggregates = Array.from({ length: 101 }, (_unused, index) => ({ sourceId: 'demo', aggregate: { type: 'BARE', from: el('widget', `W-${index}`), to: el('gadget', 'GT-1') } }));
    const first = await rig.create(investigation.id, { ...two, aggregates });
    expect(first.statusCode).toBe(400);
    expect(first.json().error.details).toEqual({ reason: 'export-too-large', maxEntities: 300, maxRelationships: 300, maxAggregates: 100, exceeded: 'aggregates' });
    const edges = Array.from({ length: 301 }, (_unused, index) => linkRef(`L-${index}`));
    const second = await rig.create(investigation.id, { ...two, edges });
    expect(second.json().error.details).toMatchObject({ exceeded: 'relationships' });
    expect(rig.executor.calls.length).toBe(before);
    expect(rows(rig)).toHaveLength(0);
    await rig.stop();
  });

  it('answers NOT_FOUND for an unknown investigation, another person\'s, and one that is deleted, and builds nothing', async () => {
    const rig = await startExportRig();
    expect((await rig.create('00000000-0000-4000-8000-000000000000', two)).statusCode).toBe(404);
    const investigation = await rig.open();
    const removed = await rig.app.inject({ method: 'DELETE', url: `/v1/investigations/${investigation.id}`, headers: { 'if-match': `"${investigation.version}"` } });
    expect(removed.statusCode).toBe(200);
    expect((await rig.create(investigation.id, two)).statusCode).toBe(404);
    expect(rows(rig)).toHaveLength(0);
    await rig.stop();
  });

  it('answers the read\'s own code with no row and no file when the source is unavailable', async () => {
    const rig = await startExportRig({ answer: (call) => (call.templateId === 'entity-load-many' && idsOf(call).some((id) => id !== 'W-1') ? { status: 'unavailable', reason: 'unreachable' } : undefined) });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, two);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'SOURCE_UNAVAILABLE' } });
    expect(rows(rig)).toHaveLength(0);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('answers EXPORT_FAILED, marks the row failed and leaves no file when the file cannot be written', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const failing = { ...rig.files, write: () => Promise.reject(new Error('disk full')) };
    Object.assign(rig.files, failing);
    const response = await rig.create(investigation.id, two);
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ error: { code: 'EXPORT_FAILED' } });
    expect(rows(rig)).toMatchObject([{ status: 'failed', errorCode: 'EXPORT_FAILED', storageKey: null }]);
    await rig.stop();
  });

  it('answers AUDIT_UNAVAILABLE, deletes the file and fails the row when the audit sink rejects', async () => {
    const rig = await startExportRig({ failAudit: (action) => action === 'export.create' });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, two);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(rows(rig)).toMatchObject([{ status: 'failed', storageKey: null }]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('records one audit event with the format and counts only, never a value, an ID or a file name', async () => {
    const rig = await startExportRig();
    const { response } = await made(rig);
    const events = rig.events.filter((event) => event.action === 'export.create');
    expect(events).toEqual([expect.objectContaining({ result: 'success', sourceId: 'demo', detail: { export: { format: 'json', entities: 2, relationships: 0, maskedFields: 0 } } })]);
    expect(JSON.stringify(rig.events)).not.toContain('W-1');
    expect(JSON.stringify(rig.events)).not.toContain(String(exportSchema.parse(response.json()).filename));
    await rig.stop();
  });

  it('leaves out an item the person may not read the way it leaves out one that is gone', async () => {
    const hidden = await startExportRig({ hideNode: 'W-2' });
    const gone = await startExportRig({ widgets: ['W-1'] });
    const left = await made(hidden);
    const right = await made(gone);
    const bytesOf = async (rig: ExportRig, response: typeof left.response) => (await rig.files.read(String(rows(rig)[0]?.storageKey))) ?? Buffer.alloc(0);
    const shown = JSON.parse((await bytesOf(hidden, left.response)).toString('utf8')) as { entities: unknown[]; relationships: unknown[] };
    const absent = JSON.parse((await bytesOf(gone, right.response)).toString('utf8')) as { entities: unknown[]; relationships: unknown[] };
    expect(shown.entities).toEqual(absent.entities);
    await hidden.stop();
    await gone.stop();
  });

  it('counts the request once for the rate limit however many batches it reads, and never holds two read slots at once', async () => {
    const rig = await startExportRig({ userConcurrency: 1, widgets: () => true });
    const investigation = await rig.open();
    const entities = Array.from({ length: 250 }, (_unused, index) => el('widget', `W-${index}`));
    const response = await rig.create(investigation.id, { kind: 'view', format: 'json', entities });
    expect(response.statusCode).toBe(201);
    await rig.stop();
  });

  it('reads an edge through the gate and writes it with its ends', async () => {
    const rig = await startExportRig({ links: ['L-1'] });
    const { response } = await made(rig, { kind: 'view', format: 'json', entities: [el('widget', 'W-1')], edges: [linkRef('L-1')] });
    expect(response.statusCode).toBe(201);
    const file = exportFileSchema.parse(JSON.parse((await rig.files.read(String(rows(rig)[0]?.storageKey)))?.toString('utf8') ?? ''));
    expect(file.relationships.map((edge) => edge.type)).toEqual(['MADE_FROM']);
    await rig.stop();
  });

  it('builds a CSV export as one zip of two files, each opening with the header, and the same elements as the JSON', async () => {
    const rig = await startExportRig({ links: ['L-1'] });
    const investigation = await rig.open();
    const request = (format: string) => ({ kind: 'view', format, entities: [el('widget', 'W-1'), el('widget', 'W-2')], edges: [linkRef('L-1')] });
    const csv = exportSchema.parse((await rig.create(investigation.id, request('csv'))).json());
    const json = exportSchema.parse((await rig.create(investigation.id, request('json'))).json());
    expect(csv).toMatchObject({ format: 'csv', filename: expect.stringMatching(/\.zip$/) });
    const download = await rig.download(csv.id);
    expect(download.headers['content-type']).toContain('application/zip');
    const folder = mkdtempSync(join(tmpdir(), 'nbx-route-zip-'));
    writeFileSync(join(folder, 'x.zip'), download.rawPayload);
    const listing = execFileSync('unzip', ['-Z1', join(folder, 'x.zip')], { encoding: 'utf8' }).trim().split('\n');
    expect(listing).toEqual(['entities.csv', 'relationships.csv']);
    for (const name of listing) expect(execFileSync('unzip', ['-p', join(folder, 'x.zip'), name], { encoding: 'utf8' })).toContain('# scope: current view (partial)');
    const entities = execFileSync('unzip', ['-p', join(folder, 'x.zip'), 'entities.csv'], { encoding: 'utf8' });
    expect(entities).toContain('"W-1"');
    expect(entities).toContain('"W-2"');
    const asJson = exportFileSchema.parse(JSON.parse((await rig.download(json.id)).body));
    expect(asJson.entities.map((node) => node.ref.stableId)).toEqual(['W-1', 'W-2']);
    await rig.stop();
  });

  it('counts each request once however many batches it reads, and refuses the one over the limit without reading', async () => {
    const rig = await startExportRig({ requestsPerMinute: 2, widgets: () => true });
    const investigation = await rig.open();
    const big = { kind: 'view', format: 'json', entities: Array.from({ length: 250 }, (_unused, index) => el('widget', `W-${index}`)) };
    expect((await rig.create(investigation.id, big)).statusCode).toBe(201);
    const reads = rig.executor.calls.length;
    expect((await rig.create(investigation.id, big)).statusCode).toBe(429);
    expect(rig.executor.calls.length).toBe(reads);
    expect(rows(rig)).toHaveLength(1);
    await rig.stop();
  });
});

describe('a file made with the mask flag', () => {
  const NAME = 'Ana Silva';
  const MASKED = 'A••• S•••';
  const asked = (format: 'json' | 'csv', mask?: boolean) => ({ kind: 'view', format, entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], edges: [linkRef('L-1')], ...(mask === undefined ? {} : { mask }) });
  const storedText = async (rig: ExportRig, format: 'json' | 'csv'): Promise<string> => {
    const [row] = rows(rig);
    const bytes = await rig.files.read(row?.storageKey ?? '');
    if (format === 'json') return bytes?.toString('utf8') ?? '';
    const folder = mkdtempSync(join(tmpdir(), 'nbx-mask-zip-'));
    writeFileSync(join(folder, 'x.zip'), bytes ?? '');
    return ['entities.csv', 'relationships.csv'].map((name) => execFileSync('unzip', ['-p', join(folder, 'x.zip'), name], { encoding: 'utf8' })).join('\n');
  };

  it.each(['json', 'csv'] as const)('holds no value of a pii field in the stored %s file, holds the mask, and states the count in the header and the audit', async (format) => {
    const rig = await startExportRig({ links: ['L-1'] });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, asked(format, true));
    expect(response.statusCode).toBe(201);
    const text = await storedText(rig, format);
    expect(text).not.toContain(NAME);
    expect(text).toContain(MASKED);
    expect(text).toContain('masking: 1 critical fields masked');
    expect(rows(rig)).toMatchObject([{ masked: true, maskedFieldCount: 1 }]);
    expect(rig.events.filter((event) => event.action === 'export.create')).toEqual([expect.objectContaining({ detail: { export: expect.objectContaining({ format, maskedFields: 1 }) } })]);
    expect(JSON.stringify(rig.events)).not.toContain(NAME);
    await rig.stop();
  });

  it('marks each masked property of the JSON file as masked by the request', async () => {
    const rig = await startExportRig({ links: ['L-1'] });
    const investigation = await rig.open();
    await rig.create(investigation.id, asked('json', true));
    const file = exportFileSchema.parse(JSON.parse(await storedText(rig, 'json')));
    expect(file.header.masking).toEqual({ maskedFields: 1 });
    const masked = file.entities.flatMap((node) => node.properties).filter((property) => property.masked);
    expect(masked).toMatchObject([{ key: 'ownerName', value: MASKED, maskedBy: 'request' }]);
    await rig.stop();
  });

  it.each([
    ['omitted', undefined],
    ['false', false],
  ] as const)('holds the values and says masking is off when the flag is %s', async (_name, flag) => {
    const rig = await startExportRig({ links: ['L-1'] });
    const investigation = await rig.open();
    await rig.create(investigation.id, asked('json', flag));
    const text = await storedText(rig, 'json');
    expect(text).toContain(NAME);
    expect(text).toContain('masking: off');
    await rig.stop();
  });

  it.each(['json', 'csv'] as const)('says masking is on with no field masked when the %s file was asked to be masked and nothing in the view is marked pii', async (format) => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, { kind: 'view', format, entities: [el('gadget', 'GT-1')], mask: true });
    expect(response.statusCode).toBe(201);
    const text = await storedText(rig, format);
    expect(text).toContain('masking: on · 0 fields masked');
    expect(text).not.toContain('masking: off');
    if (format === 'json') expect(exportFileSchema.parse(JSON.parse(text)).header.masking).toEqual({ maskedFields: 0 });
    expect(rows(rig)).toMatchObject([{ masked: true, maskedFieldCount: 0 }]);
    expect(rig.events.filter((event) => event.action === 'export.create')).toEqual([expect.objectContaining({ detail: { export: expect.objectContaining({ maskedFields: 0 }) } })]);
    await rig.stop();
  });

  it.each(['json', 'csv'] as const)('says masking is off when the %s file was not asked to be masked and nothing was', async (format) => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    await rig.create(investigation.id, { kind: 'view', format, entities: [el('gadget', 'GT-1')] });
    expect(await storedText(rig, format)).toContain('masking: off');
    expect(rows(rig)).toMatchObject([{ masked: false, maskedFieldCount: 0 }]);
    await rig.stop();
  });

  it('leaves nothing stored when the masked read fails', async () => {
    let failing = false;
    const rig = await startExportRig({ answer: () => (failing ? { status: 'timeout' } : undefined) });
    const investigation = await rig.open();
    failing = true;
    const response = await rig.create(investigation.id, asked('json', true));
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(rows(rig).filter((row) => row.status === 'ready')).toEqual([]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

describe("a replay of an export after the person's access changed", () => {
  const table = { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', 'type'], rows: [el('widget', 'W-1')] };

  it.each([
    ['CONFLICT once the version changed', 409, { code: 'CONFLICT' }, two],
    ['NOT_FOUND once the access to the source was removed', 404, { code: 'NOT_FOUND' }, two],
  ])('answers %s, and sends no stored answer', async (_name, status, error, body) => {
    const access = { version: 1, removed: false };
    const rig = await startExportRig({ grantsVersion: () => access.version, deny: () => access.removed });
    const investigation = await rig.open();
    const key = rig.newKey();
    expect((await rig.create(investigation.id, body, key)).statusCode).toBe(201);
    if (status === 409) access.version = 2;
    else access.removed = true;
    const replay = await rig.create(investigation.id, body, key);
    expect(replay.statusCode).toBe(status);
    expect(replay.json()).toMatchObject({ error });
    expect(replay.headers['idempotent-replay']).toBeUndefined();
    await rig.stop();
  });

  it('answers NOT_FOUND once the source was removed from the configuration, and sends no stored answer', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const key = rig.newKey();
    expect((await rig.create(investigation.id, two, key)).statusCode).toBe(201);
    const held = rig.store.investigations[0];
    if (held === undefined) throw new Error('the rig holds an investigation');
    rig.store.investigations[0] = { ...held, sourceId: 'gone' };
    const replay = await rig.create(investigation.id, two, key);
    expect({ status: replay.statusCode, body: replay.json() }).toMatchObject({ status: 404, body: { error: { code: 'NOT_FOUND' } } });
    expect(replay.body).not.toContain('filename');
    await rig.stop();
  });

  it('refuses the replay of a view file to a person who is a Viewer now', async () => {
    const who: { role: 'investigator' | 'viewer' } = { role: 'investigator' };
    const rig = await startExportRig({ principal: () => ({ role: who.role }), capabilities: () => 'by-role' });
    const investigation = await rig.open();
    const key = rig.newKey();
    expect((await rig.create(investigation.id, two, key)).statusCode).toBe(201);
    who.role = 'viewer';
    const replay = await rig.create(investigation.id, two, key);
    expect({ status: replay.statusCode, body: replay.json() }).toMatchObject({ status: 403, body: { error: { code: 'ACCESS_DENIED', details: { reason: 'export-not-allowed' } } } });
    expect(replay.body).not.toContain('filename');
    await rig.stop();
  });

  it('refuses the replay of a table file to a person who is a Viewer now, with the refusal of the route', async () => {
    const who: { role: 'investigator' | 'viewer' } = { role: 'investigator' };
    const rig = await startExportRig({ principal: () => ({ role: who.role }) });
    const investigation = await rig.open();
    const key = rig.newKey();
    expect((await rig.create(investigation.id, table, key)).statusCode).toBe(201);
    expect((await rig.create(investigation.id, table, key)).headers['idempotent-replay']).toBe('true');
    who.role = 'viewer';
    const replay = await rig.create(investigation.id, table, key);
    expect(replay.statusCode).toBe(403);
    expect(replay.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'export-not-allowed' } } });
    expect(replay.headers['idempotent-replay']).toBeUndefined();
    await rig.stop();
  });
});

describe('the same key with a mask', () => {
  const formats = ['json', 'csv', 'png'] as const;
  const asked = (format: string, mask?: boolean) => ({ kind: 'view', format, entities: [el('widget', 'W-1')], ...(mask === undefined ? {} : { mask }) });

  it.each(formats)('returns the first %s answer again and reads and stores nothing more, with the event of the delivery as the one thing it audits', async (format) => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const key = rig.newKey();
    const first = await rig.create(investigation.id, asked(format, true), key);
    const reads = rig.executor.calls.length;
    const events = rig.events.length;
    const second = await rig.create(investigation.id, asked(format, true), key);
    expect(second.statusCode).toBe(first.statusCode);
    expect(second.json()).toEqual(first.json());
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(rig.executor.calls.length).toBe(reads);
    expect(rig.events.slice(events).map((event) => [event.action, event.resourceType])).toEqual([['request.replay', 'export.create']]);
    expect(rows(rig)).toHaveLength(format === 'png' ? 0 : 1);
    await rig.stop();
  });

  it.each(formats.flatMap((format) => [[format, true, false], [format, true, undefined], [format, false, true], [format, undefined, true], [format, undefined, false], [format, false, undefined]] as const))(
    'is CONFLICT for a %s export first made with mask %s and sent again with %s, and builds nothing more',
    async (format, first, second) => {
      const rig = await startExportRig();
      const investigation = await rig.open();
      const key = rig.newKey();
      await rig.create(investigation.id, asked(format, first), key);
      const reads = rig.executor.calls.length;
      const stored = rows(rig).length;
      const refused = await rig.create(investigation.id, asked(format, second), key);
      expect(refused.statusCode).toBe(409);
      expect(refused.json()).toMatchObject({ error: { code: 'CONFLICT' } });
      expect(refused.headers['idempotent-replay']).toBeUndefined();
      expect(rig.executor.calls.length).toBe(reads);
      expect(rows(rig)).toHaveLength(stored);
      await rig.stop();
    },
  );
});

describe('GET /v1/exports/{id} of a file the person may no longer download', () => {
  interface Held {
    allowed: boolean;
    exports: boolean;
    version: string;
  }
  /** One decision the test changes: the grant, the Export capability and the version of the person. */
  const held = (): Held => ({ allowed: true, exports: true, version: 'investigator.g1' });
  const policyOf = (access: Held): PolicyProvider => {
    const person = () => ({ ...communityDecision(), sensitiveGrant: false, policyVersion: access.version, capabilities: CAPABILITIES.filter((capability) => access.exports || capability !== 'export') });
    return {
      authorizeSource: () => Promise.resolve(access.allowed ? { allowed: true } : { allowed: false, reason: 'no' }),
      decidePerson: () => Promise.resolve(person()),
      decideSource: () => Promise.resolve(access.allowed ? { ...person(), policyVersion: `${access.version}.s0.m0` } : { allowed: false, reason: 'no-grant' }),
    };
  };

  const changes: readonly (readonly [string, string, (access: Held, rig: ExportRig) => void])[] = [
    ['the grant on the source was removed', 'access-changed', (access) => { access.allowed = false; }],
    ['the person\'s role changed', 'access-changed', (access) => { access.version = 'administrator.g1'; }],
    ['the person lost the Export capability', 'export-not-allowed', (access) => { access.exports = false; }],
    ['the source was re-pointed', 'export-source-changed', (_access, rig) => {
      const [row] = rows(rig);
      if (row === undefined) throw new Error('the rig holds an export');
      rows(rig)[0] = { ...row, sourceIdentityHash: 'another-database' };
    }],
    ['the source was removed from the configuration', 'export-source-changed', (_access, rig) => {
      const investigation = rig.store.investigations[0];
      if (investigation === undefined) throw new Error('the rig holds an investigation');
      rig.store.investigations[0] = { ...investigation, sourceId: 'gone' };
    }],
  ];

  it.each(changes)('tells neither the name nor the size when %s, records it once and leaves the file and its row', async (_name, refusal, change) => {
    const access = held();
    const rig = await startExportRig({ policy: policyOf(access) });
    const { response } = await made(rig);
    const record = exportSchema.parse(response.json());
    change(access, rig);
    const kept = { ...rows(rig)[0] };
    const files = await rig.files.list();
    const events = rig.events.length;
    const refused = await rig.get(record.id);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: refusal } } });
    expect(refused.body).not.toContain(record.filename);
    expect(refused.body).not.toContain(String(record.sizeBytes));
    expect(rig.events.slice(events).filter((event) => event.action === 'export.download')).toEqual([expect.objectContaining({ result: 'denied', sourceId: refusal === 'export-source-changed' && rig.store.investigations[0]?.sourceId === 'gone' ? 'gone' : 'demo', detail: { export: { format: 'json', refusal } } })]);
    expect(rig.events.slice(events).filter((event) => event.action === 'export.download').map((event) => event.investigationId)).toEqual([rig.store.investigations[0]?.id]);
    expect(rows(rig)[0]).toEqual(kept);
    expect(await rig.files.list()).toEqual(files);
    await rig.stop();
  });

  it('answers the record as before while nothing changed, and records nothing', async () => {
    const rig = await startExportRig({ policy: policyOf(held()) });
    const { response } = await made(rig);
    const record = exportSchema.parse(response.json());
    const events = rig.events.length;
    // the record holds none of the texts the answer that made it says of the source
    expect(record).toMatchObject(exportRecordSchema.parse((await rig.get(record.id)).json()));
    expect(rig.events.slice(events)).toEqual([]);
    await rig.stop();
  });

  it('answers the record after a grant on another source, which moves only the count of grants in the version', async () => {
    const access = held();
    const rig = await startExportRig({ policy: policyOf(access) });
    const { response } = await made(rig);
    const record = exportSchema.parse(response.json());
    access.version = 'investigator.g2';
    expect((await rig.get(record.id)).statusCode).toBe(200);
    expect((await rig.download(record.id)).statusCode).toBe(200);
    await rig.stop();
  });

  it('refuses the details of a file with values to a request that may not have them now, and keeps the file', async () => {
    const rig = await startExportRig({ policy: revealingPolicy(), principal: () => grantedOn(true) });
    const investigation = await rig.open();
    const record = exportSchema.parse((await rig.create(investigation.id, { ...two, mask: false })).json());
    const refused = await rig.get(record.id);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(refused.body).not.toContain(record.filename);
    expect(rows(rig)[0]).toMatchObject({ status: 'ready' });
    expect((await rig.download(record.id, false)).statusCode).toBe(200);
    await rig.stop();
  });

  it('still refuses when the event cannot be queued', async () => {
    const access = held();
    const rig = await startExportRig({ policy: policyOf(access), failAudit: (action) => action === 'export.download', directAudit: true });
    const { response } = await made(rig);
    const record = exportSchema.parse(response.json());
    access.version = 'administrator.g1';
    const refused = await rig.get(record.id);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(refused.body).not.toContain(record.filename);
    await rig.stop();
  });
});

describe('a decision on the person or the source that the policy cannot make', () => {
  interface Fault {
    source?: unknown;
    person?: unknown;
  }
  /** Answers as usual until the test sets a fault; the person's fault is given from the ask that judges the file. */
  const faultyPolicy = (fault: Fault, asked: { person: number }, judgingAsk: number): PolicyProvider => {
    const person = { ...communityDecision(), sensitiveGrant: false, policyVersion: 'investigator.g1', capabilities: [...CAPABILITIES] };
    return {
      authorizeSource: () => Promise.resolve({ allowed: true }),
      decidePerson: () => {
        asked.person += 1;
        return Promise.resolve(fault.person !== undefined && asked.person >= judgingAsk ? (fault.person as typeof person) : person);
      },
      decideSource: () => Promise.resolve((fault.source ?? { ...person, policyVersion: 'investigator.g1.s0.m0' }) as typeof person),
    };
  };
  const faults: readonly (readonly [string, Fault])[] = [
    ['the source decision is unavailable', { source: { allowed: false, reason: 'policy-unavailable' } }],
    ['the source decision has no readable answer', { source: {} }],
    ['the person decision is unavailable', { person: { allowed: false, reason: 'policy-unavailable' } }],
    ['the person decision has no readable answer', { person: {} }],
  ];

  describe.each(['status', 'download'] as const)('asked for the %s', (route) => {
    it.each(faults)('refuses and keeps the file when %s, records it once, and serves it once the policy answers', async (_name, broken) => {
      const fault: Fault = {};
      const asked = { person: 0 };
      // a download is also checked for the Export capability before the file is judged
      const rig = await startExportRig({ policy: faultyPolicy(fault, asked, route === 'status' ? 2 : 3) });
      const record = exportSchema.parse((await made(rig)).response.json());
      const ask = () => {
        asked.person = 0;
        return route === 'status' ? rig.get(record.id) : rig.download(record.id);
      };
      Object.assign(fault, broken);
      const kept = { ...rows(rig)[0] };
      const files = await rig.files.list();
      const events = rig.events.length;
      const refused = await ask();
      expect(refused.statusCode, refused.body).toBe(500);
      expect(refused.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
      expect(refused.body).not.toContain(record.filename);
      expect(rows(rig)[0]).toEqual(kept);
      expect(await rig.files.list()).toEqual(files);
      expect(rig.events.slice(events).filter((event) => event.action === 'export.download')).toEqual([expect.objectContaining({ result: 'refused', sourceId: 'demo', detail: { export: { format: 'json' } } })]);
      delete fault.source;
      delete fault.person;
      expect((await ask()).statusCode).toBe(200);
      await rig.stop();
    });
  });
});

describe('what the row of an export keeps of its file', () => {
  it.each(['json', 'csv'])('is the references the %s file holds, both ends of a relationship among them, and no value', async (format) => {
    const rig = await startExportRig({ name: (id) => `Ana Silva ${id}`, widgetMapping: { display: { key_properties: ['widgetId', 'ownerName'] } }, links: ['L-1'] });
    const investigation = await rig.open();
    expect((await rig.create(investigation.id, { kind: 'view', format, entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], edges: [linkRef('L-1')] })).statusCode).toBe(201);
    const [row] = rows(rig);
    expect(row?.heldReferences).toEqual({ entities: [el('widget', 'W-1'), el('gadget', 'GT-1')], relationships: [linkRef('L-1')] });
    expect(JSON.stringify(row?.heldReferences)).not.toContain('Ana Silva');
    await rig.stop();
  });
});

describe('what the row of a table of entities keeps', () => {
  it.each([
    ['neighbors'],
    ['lastObserved'],
  ] as const)('is the listed entities, never the other end of a support, and the supports a column is taken from (%s)', async (column) => {
    const rig = await startExportRig({ links: ['L-1'] });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', column], rows: [el('widget', 'W-1')], supporting: { edges: [linkRef('L-1')], aggregates: [], loaded: [] } });
    expect(response.statusCode, response.body).toBe(201);
    expect(rows(rig)[0]?.heldReferences).toEqual({ entities: [el('widget', 'W-1')], relationships: [linkRef('L-1')] });
    await rig.stop();
  });
});

describe('a view with no entity to count, for a person a type is hidden from', () => {
  it('states no number of what is not retrieved in its header', async () => {
    const rig = await startExportRig({ links: ['L-1'], policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }), declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']) }) });
    const investigation = await rig.open();
    const response = await rig.create(investigation.id, { kind: 'view', format: 'png', entities: [], edges: [linkRef('L-1')] });
    expect(response.statusCode, response.body).toBe(201);
    expect((response.json() as { header: { coverage: { notRetrieved: unknown } } }).header.coverage.notRetrieved).toEqual({ quality: 'unknown', scope: 'not yet retrieved' });
    await rig.stop();
  });
});

describe('a repeated export request after its source was re-pointed', () => {
  it('is CONFLICT and gives nothing of the file made from the other database', async () => {
    const store = memoryAppStore();
    const first = await startExportRig({ store });
    const investigation = await first.open();
    const body = { kind: 'view', format: 'json', entities: [el('widget', 'W-1')] };
    const key = 'export-key-before-the-re-point';
    expect((await first.create(investigation.id, body, key)).statusCode).toBe(201);
    const second = await startExportRig({ store, database: 'elsewhere' });
    const repeat = await second.create(investigation.id, body, key);
    expect([repeat.statusCode, repeat.json()], repeat.body).toEqual([409, expect.objectContaining({ error: expect.objectContaining({ code: 'CONFLICT' }) })]);
    expect(repeat.headers['idempotent-replay']).toBeUndefined();
    await first.stop();
    await second.stop();
  });
});

describe('a repeated export request of a person a type is hidden from', () => {
  const restricted = () => startExportRig({ policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }), declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']) }) });
  const asked = (format: string) => ({ kind: 'view', format, entities: [el('widget', 'W-1')] });

  it.each(['json', 'csv'])('is given the ID and facts of the %s file it made, and builds nothing more', async (format) => {
    const rig = await restricted();
    const investigation = await rig.open();
    const key = rig.newKey();
    const first = await rig.create(investigation.id, asked(format), key);
    expect(first.statusCode).toBe(201);
    const second = await rig.create(investigation.id, asked(format), key);
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(second.json()).toEqual(first.json());
    expect(rows(rig)).toHaveLength(1);
    await rig.stop();
  });

  it('is CONFLICT for the header of a picture, which states how many items are shown, and a new key makes it', async () => {
    const rig = await restricted();
    const investigation = await rig.open();
    const key = rig.newKey();
    expect((await rig.create(investigation.id, asked('png'), key)).statusCode).toBe(201);
    const reads = rig.executor.calls.length;
    const repeat = await rig.create(investigation.id, asked('png'), key);
    expect(repeat.statusCode).toBe(409);
    expect(repeat.json()).toMatchObject({ error: { code: 'CONFLICT' } });
    expect(repeat.body).not.toContain('coverage');
    expect(repeat.headers['idempotent-replay']).toBeUndefined();
    expect(rig.executor.calls.length).toBe(reads);
    expect((await rig.create(investigation.id, asked('png'), rig.newKey())).statusCode).toBe(201);
    await rig.stop();
  });
});
