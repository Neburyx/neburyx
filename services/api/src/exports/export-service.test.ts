import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import type { ExportRequest } from '@neburyx/contracts';
import { AppError, RequestCancelled } from '../errors.js';
import { createSourceAccess, type SourceAccess } from '../investigations/source-access.js';
import type { MappingModel } from '../mapping/model.js';
import type { Restriction } from '../mapping/narrow.js';
import { exportWebRoot, startExportRig } from '../testing/export-rig.js';
import { principalFixture } from '../testing/principal-fixture.js';
import { wholeViewsOf } from '../testing/source-access.js';
import { communitySeams } from '../seams/community-seams.js';
import { createExportService } from './export-service.js';
import type { ShownReader } from './shown-reader.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const EMPTY = { nodes: [], edges: [], omitted: false, unresolved: false, unresolvedCount: 0, maskedFields: 0, uncounted: 0, notRetrieved: { value: 0, quality: 'exact' as const, scope: 'not yet retrieved' } };
const request: ExportRequest = { kind: 'view', format: 'json', entities: [], edges: [], aggregates: [], derived: [] };

/** The views of a person nothing is hidden from, whom the policy masks when `masks`. */
const maskingViewsOf = (mapping: MappingModel, masks: boolean, restriction?: Restriction): SourceAccess['requireView'] => (call) =>
  wholeViewsOf(mapping)
    .requireView(call)
    .then((held) => ({ ...held, view: restriction === undefined ? held.view : { ...held.view, restriction }, masksValues: (asked: boolean) => masks || asked }));

async function service(read: ShownReader['read'], audit: { record(event: { action: string; result: string }): Promise<void> } = { record: () => Promise.resolve() }, refusalAudit: { record(event: { action: string; result: string }): Promise<void> } = { record: () => Promise.resolve() }, masks = false, restriction?: Restriction) {
  const rig = await startExportRig();
  const opened = await rig.open();
  const exports = createExportService({
    retentionDays: () => Promise.resolve(7),
    store: rig.store,
    files: rig.files,
    reader: { read },
    mapping: rig.mapping,
    references: { toStored: (_source, _type, id) => id, entityId: (_source, _type, id) => id, rawValue: () => undefined },
      readRefs: { read: () => Promise.reject(new Error('nothing is downloaded here')) },
    access: { require: () => Promise.resolve('none'), requireView: maskingViewsOf(rig.mapping, masks, restriction), refuseNotOwner: () => Promise.reject(new Error('nothing of another person is changed here')), refuseUnreadable: () => Promise.reject(new Error('every source is readable here')), refuseType: () => Promise.reject(new Error('every type is there here')), hides: () => false, noteHidden: () => undefined, requireGrant: () => Promise.reject(new Error('no saved work is asked for here')), refuseHidden: () => Promise.reject(new Error('nothing is hidden here')), admit: () => undefined, readable: () => Promise.resolve([]), list: () => Promise.resolve({ version: 'none', sourceIds: [], restrictedOn: () => false, restrictionOn: () => undefined, versionOf: () => 'none' }), sourceVersion: () => Promise.resolve('none') },
    policy: { authorizeSource: () => Promise.resolve({ allowed: true }) },
    audit,
    refusalAudit,
    logger: { warn: () => undefined },
  });
  return { exports, rig, id: opened.id };
}

describe('an export whose policy version cannot be resolved', () => {
  it('is refused before anything is read, with no row and no file', async () => {
    const rig = await startExportRig();
    const opened = await rig.open();
    const reads: unknown[] = [];
    const exports = createExportService({
    retentionDays: () => Promise.resolve(7),
      store: rig.store,
      files: rig.files,
      reader: { read: (call) => (reads.push(call), Promise.resolve(EMPTY)) },
      mapping: rig.mapping,
      references: { toStored: (_source, _type, id) => id, entityId: (_source, _type, id) => id, rawValue: () => undefined },
      readRefs: { read: () => Promise.reject(new Error('nothing is downloaded here')) },
      // the version comes with the decision the export is planned from, so a decision that cannot be had refuses before any read
      access: createSourceAccess({ durableAudit: communitySeams().audit, mapping: rig.mapping, seams: { policy: { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'no' }) }, audit: communitySeams().audit }, logger: { warn: () => undefined } }),
      policy: { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'no' }) },
      audit: { record: () => Promise.resolve() },
      refusalAudit: { record: () => Promise.resolve() },
      logger: { warn: () => undefined },
    });
    await expect(exports.create({ traceId: 't', principal: principalFixture, investigationId: opened.id, request })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(reads).toEqual([]);
    expect(rig.store.exports.rows).toEqual([]);
    await rig.stop();
  });
});

describe.each([[request], [{ ...request, mask: true }]])('an export that the client abandons (%j)', (asked) => {
  it('leaves no row and no file when the client aborts during the reads', async () => {
    const { exports, rig, id } = await service(() => Promise.reject(new RequestCancelled()));
    await expect(exports.create({ traceId: 't', principal: principalFixture, investigationId: id, request: asked })).rejects.toBeInstanceOf(RequestCancelled);
    expect(rig.store.exports.rows).toEqual([]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('marks the row failed and leaves no file and no temporary file when the client aborts before the write', async () => {
    const controller = new AbortController();
    const { exports, rig, id } = await service(() => {
      controller.abort();
      return Promise.resolve(EMPTY);
    });
    await expect(exports.create({ traceId: 't', principal: principalFixture, investigationId: id, request: asked, signal: controller.signal })).rejects.toMatchObject({ code: 'EXPORT_FAILED' });
    expect(rig.store.exports.rows).toMatchObject([{ status: 'failed', storageKey: null }]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

describe('an export that holds more than one check of references reads', () => {
  const end = (entityType: string) => ({ sourceId: 'demo', entityType, stableId: 'X-1' });
  // the supports a rule-derived relationship names are held too, which is how a file within the export's own limits can pass the check's
  const many = (): Awaited<ReturnType<ShownReader['read']>> => ({
    ...EMPTY,
    edges: Array.from({ length: 301 }, (_unused, index) => ({ ref: { sourceId: 'demo', type: 'MADE_FROM', from: 'widget', to: 'gadget', stableId: `L-${index}` }, from: end('widget'), to: end('gadget'), type: 'MADE_FROM', direction: 'from-to' as const, semantics: 'stored' as const, properties: [], evidenceRefs: [], qualityFlags: [] })),
  });
  const restriction = { entityTypes: ['secret'], relationshipTypes: [] };

  it('is refused for a person something is hidden from, whose download could never check it, and keeps nothing', async () => {
    const { exports, rig, id } = await service(() => Promise.resolve(many()), undefined, undefined, false, restriction);
    await expect(exports.create({ traceId: 't', principal: principalFixture, investigationId: id, request })).rejects.toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-too-large', maxRelationships: 300, exceeded: 'relationships' } });
    expect(rig.store.exports.rows).toEqual([]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('is made as before for a person nothing is hidden from, with every reference in its row', async () => {
    const { exports, rig, id } = await service(() => Promise.resolve(many()));
    await exports.create({ traceId: 't', principal: principalFixture, investigationId: id, request });
    expect(rig.store.exports.rows[0]?.heldReferences?.relationships).toHaveLength(301);
    await rig.stop();
  });
});

describe('an export whose masked read fails', () => {
  it.each([['QUERY_TIMEOUT'], ['SOURCE_BUSY'], ['SOURCE_UNAVAILABLE']] as const)('keeps nothing and answers the gate\'s own %s', async (code) => {
    const { exports, rig, id } = await service(() => Promise.reject(new AppError(code)));
    await expect(exports.create({ traceId: 't', principal: principalFixture, investigationId: id, request: { ...request, mask: true } })).rejects.toMatchObject({ code });
    expect(rig.store.exports.rows).toEqual([]);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

describe('an export of an investigation whose source changed', () => {
  it.each([
    ['repointed', { sourceIdentityHash: 'another-database' }],
    ['removed', { sourceId: 'gone' }],
  ] as const)('is refused as source-changed (%s), reads nothing and keeps nothing', async (sourceState, change) => {
    const rig = await startExportRig();
    const opened = await rig.open();
    const [row] = rig.store.investigations;
    if (row === undefined) throw new Error('no investigation');
    rig.store.investigations[0] = { ...row, ...change };
    const readsBefore = rig.executor.calls.length;
    const response = await rig.create(opened.id, request);
    expect(response.statusCode).toBe(409);
    expect(response.json().error).toMatchObject({ code: 'CONFLICT', details: { reason: 'source-changed', sourceState } });
    expect(rig.store.exports.rows).toEqual([]);
    expect(await rig.files.list()).toEqual([]);
    expect(rig.executor.calls.length).toBe(readsBefore);
    await rig.stop();
  });
});

describe('the path of the events of an export', () => {
  it('writes the event of a created export through the direct member and none through the queued one, and the event of a refusal the other way round', async () => {
    const direct: string[] = [];
    const queued: string[] = [];
    const { exports, rig, id } = await service(
      () => Promise.resolve(EMPTY),
      { record: (event) => (direct.push(`${event.action}:${event.result}`), Promise.resolve()) },
      { record: (event) => (queued.push(`${event.action}:${event.result}`), Promise.resolve()) },
    );
    await exports.create({ traceId: 't', principal: principalFixture, investigationId: id, request });
    expect(direct).toEqual(['export.create:success']);
    expect(queued).toEqual([]);
    await expect(exports.create({ traceId: 't', principal: principalFixture, investigationId: id, request: { ...request, summaryToken: 'not-a-token' } })).rejects.toMatchObject({ code: 'ACCESS_DENIED' });
    expect(direct).toEqual(['export.create:success']);
    expect(queued).toEqual(['export.create:denied']);
    await rig.stop();
  });
});

describe('a file made from a read in which a policy masks a property', () => {
  const policy = { key: 'holder', value: 'J••• L•••', dataClass: 'name' as const, masked: true, maskedBy: 'policy' as const };
  const policyRead = (): Awaited<ReturnType<ShownReader['read']>> => ({
    ...EMPTY,
    nodes: [{ ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' }, display: { title: 'J••• L•••', type: 'Widget' }, properties: [policy], qualityFlags: [], provenanceRefs: [], authorization: { canInspect: true, canExport: true } }],
    maskedFields: 1,
  });

  it.each([
    ['json', undefined],
    ['json', false],
    ['json', true],
    ['csv', undefined],
    ['csv', false],
    ['csv', true],
  ] as const)('keeps the masked value, the policy marker and the count in the stored %s file when the flag is %s', async (format, flag) => {
    const asked: unknown[] = [];
    const { exports, rig, id } = await service((call) => (asked.push(call), Promise.resolve(policyRead())), undefined, undefined, true);
    await exports.create({ traceId: 't', principal: principalFixture, investigationId: id, request: { ...request, format, ...(flag === undefined ? {} : { mask: flag }) } });
    const [row] = rig.store.exports.rows;
    const bytes = await rig.files.read(row?.storageKey ?? '');
    expect(asked[0]).toMatchObject(flag === undefined ? {} : { mask: flag });
    expect(row).toMatchObject({ masked: true, maskedFieldCount: 1 });
    const folder = mkdtempSync(join(tmpdir(), 'nbx-policy-zip-'));
    writeFileSync(join(folder, 'x.zip'), bytes ?? '');
    const text = format === 'json' ? (bytes?.toString('utf8') ?? '') : execFileSync('unzip', ['-p', join(folder, 'x.zip'), 'entities.csv'], { encoding: 'utf8' });
    expect(text).toContain('masking: 1 critical fields masked');
    expect(text).toContain('J••• L•••');
    if (format === 'json') expect(JSON.parse(text).entities[0].properties[0]).toMatchObject({ value: 'J••• L•••', masked: true, maskedBy: 'policy' });
    await rig.stop();
  });
});

describe('an export while the saved retention cannot be read', () => {
  it('is refused before the source is read, with no row, file or event', async () => {
    const rig = await startExportRig();
    const opened = await rig.open();
    const reads: unknown[] = [];
    const events: unknown[] = [];
    const exports = createExportService({
      retentionDays: () => Promise.reject(new AppError('RETENTION_UNAVAILABLE')),
      store: rig.store,
      files: rig.files,
      reader: { read: (call) => (reads.push(call), Promise.resolve(EMPTY)) },
      mapping: rig.mapping,
      references: { toStored: (_source, _type, id) => id, entityId: (_source, _type, id) => id, rawValue: () => undefined },
      readRefs: { read: () => Promise.reject(new Error('nothing is downloaded here')) },
    access: { require: () => Promise.resolve('none'), requireView: maskingViewsOf(rig.mapping, false), refuseNotOwner: () => Promise.reject(new Error('nothing of another person is changed here')), refuseUnreadable: () => Promise.reject(new Error('every source is readable here')), refuseType: () => Promise.reject(new Error('every type is there here')), hides: () => false, noteHidden: () => undefined, requireGrant: () => Promise.reject(new Error('no saved work is asked for here')), refuseHidden: () => Promise.reject(new Error('nothing is hidden here')), admit: () => undefined, readable: () => Promise.resolve([]), list: () => Promise.resolve({ version: 'none', sourceIds: [], restrictedOn: () => false, restrictionOn: () => undefined, versionOf: () => 'none' }), sourceVersion: () => Promise.resolve('none') },
      policy: { authorizeSource: () => Promise.resolve({ allowed: true }) },
      audit: { record: (event) => (events.push(event), Promise.resolve()) },
      refusalAudit: { record: (event) => (events.push(event), Promise.resolve()) },
      logger: { warn: () => undefined },
    });
    await expect(exports.create({ traceId: 't', principal: principalFixture, investigationId: opened.id, request })).rejects.toMatchObject({ code: 'RETENTION_UNAVAILABLE' });
    expect(reads).toEqual([]);
    expect(events).toEqual([]);
    expect(rig.store.exports.rows).toEqual([]);
    await rig.stop();
  });
});
