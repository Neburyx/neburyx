import { createHash } from 'node:crypto';
import http from 'node:http';
import { MEMORY_TRANSACTION } from '../testing/memory-transaction.js';
import { rmSync } from 'node:fs';
import { exportSchema, type ElementRef } from '@neburyx/contracts';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { declaredTypesIn } from '../identity/source-decision.js';
import { expireExports, purgeDeletedInvestigations, removePurgedFiles, type MaintenanceDeps } from '../jobs/maintenance.js';
import { createLogger } from '../logger.js';
import { identityHashOf } from '../registry/identity-hash.js';
import type { Principal } from '../seams/seams.js';
import { LOCAL_IDENTITY } from '../testing/app-store.js';
import { canonicalJson } from '../gate/cursor/binding.js';
import { communitySeams } from '../seams/community-seams.js';
import { changingRecord } from '../testing/changing-record.js';
import { changingRule } from '../testing/changing-rule.js';
import { el, exportMapping, exportWebRoot, gadget, idsOf, linkRef, startExportRig, type ExportRig } from '../testing/export-rig.js';
import { LOCAL_PRINCIPAL, TEST_REFERENCE_KEYS } from '../testing/gate.js';
import { makeToken } from '../reference/token.js';
import { PROVED, sessionGuard, UNPROVED } from '../testing/session-guard.js';
import type { ExecuteOutcome } from '../gate/executor.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import type { AuditEvent } from '../seams/seams.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const body = (format: 'json' | 'csv' = 'json') => ({ kind: 'view', format, entities: [el('widget', 'W-1'), el('widget', 'W-2')] });
const DAY = 86_400_000;
const silent = createLogger({ write: () => undefined });
const firstRow = (rig: ExportRig) => {
  const [row] = rig.store.exports.rows;
  if (row === undefined) throw new Error('the rig holds an export');
  return row;
};
const firstKey = (rig: ExportRig) => {
  const [key] = rig.store.exports.keys;
  if (key === undefined) throw new Error('the rig holds a key');
  return key;
};
const maintenance = (rig: ExportRig) => ({ store: { ensureAuditPartition: () => Promise.resolve(), purgeExpiredPatterns: () => Promise.resolve(0), purgeExpiredInvestigations: rig.store.purgeExpiredInvestigations }, exports: rig.store, files: rig.files, audit: { record: () => Promise.resolve() }, logger: silent });

async function ready(rig: ExportRig, format: 'json' | 'csv' = 'json') {
  const investigation = await rig.open();
  const response = await rig.create(investigation.id, body(format));
  expect(response.statusCode).toBe(201);
  return { investigation, record: exportSchema.parse(response.json()) };
}

describe('GET /v1/exports/{id}', () => {
  it.each([
    ['is past its expiry and the task has not run', false],
    ['was expired by the task', true],
  ])('tells neither the name nor the size of a file that %s, and changes nothing', async (_name, ran) => {
    const rig = await startExportRig({ retention: { exports_days: 2 } });
    const { record } = await ready(rig);
    rig.store.exports.clock.now += 2 * DAY;
    if (ran) await expireExports(maintenance(rig));
    const kept = { ...firstRow(rig) };
    const files = await rig.files.list();
    const events = rig.events.length;
    const response = await rig.get(record.id);
    expect(response.statusCode, response.body).toBe(200);
    expect(exportSchema.parse(response.json())).toEqual({ ...record, status: 'expired', filename: null, sizeBytes: null });
    expect(response.body).not.toContain(record.filename);
    expect(firstRow(rig)).toEqual(kept);
    expect(await rig.files.list()).toEqual(files);
    expect(rig.events.slice(events)).toEqual([]);
    await rig.stop();
  });

  it('tells neither the name nor the size of a failed export', async () => {
    const rig = await startExportRig();
    const { record } = await ready(rig);
    rig.store.exports.rows[0] = { ...firstRow(rig), status: 'failed', errorCode: 'EXPORT_FAILED' };
    expect((await rig.get(record.id)).json()).toEqual({ ...record, status: 'failed', filename: null, sizeBytes: null });
    await rig.stop();
  });

  it('gives the row of the requester without its key or hash, whatever its status', async () => {
    const rig = await startExportRig();
    const { record } = await ready(rig);
    const response = await rig.get(record.id);
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual(record);
    expect(JSON.stringify(response.json())).not.toMatch(/storage|sha256/);
    rig.store.exports.rows[0] = { ...firstRow(rig), status: 'failed', errorCode: 'EXPORT_FAILED' };
    expect((await rig.get(record.id)).json()).toMatchObject({ status: 'failed' });
    await rig.stop();
  });

  it.each(['pending', 'failed'] as const)('gives a %s row to a person the policy masks, for whom no file with values was made', async (status) => {
    const rig = await startExportRig({ policy: maskingPolicy() });
    const { record } = await ready(rig);
    rig.store.exports.rows[0] = { ...firstRow(rig), status, masked: false, filename: null, storageKey: null, sizeBytes: null, sha256: null, errorCode: status === 'failed' ? 'EXPORT_FAILED' : null };
    const response = await rig.get(record.id);
    expect(response.statusCode, response.body).toBe(200);
    expect(response.json()).toMatchObject({ status });
    await rig.stop();
  });

  it('answers NOT_FOUND with one body for an unknown export and for another person\'s', async () => {
    const rig = await startExportRig();
    const { record } = await ready(rig);
    const recorded = rig.events.length;
    const unknown = await rig.get('00000000-0000-4000-8000-000000000000');
    rig.store.exports.rows.splice(0, 1, { ...firstRow(rig), requestedBy: '00000000-0000-4000-8000-0000000000aa' });
    const other = await rig.get(record.id);
    // an ID that is nobody's, or another person's, names no record of the caller, so there is nothing to put on their trail
    expect(rig.events.slice(recorded)).toEqual([]);
    expect(unknown.statusCode).toBe(404);
    expect(other.statusCode).toBe(404);
    expect({ ...other.json(), error: { ...other.json().error, traceId: 'x' } }).toEqual({ ...unknown.json(), error: { ...unknown.json().error, traceId: 'x' } });
    await rig.stop();
  });
});

describe('GET /v1/exports/{id}/download', () => {
  it('sends the file as an attachment with the row\'s name and a hash that matches the row', async () => {
    const rig = await startExportRig();
    const { record } = await ready(rig);
    const response = await rig.download(record.id);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');
    expect(response.headers['content-disposition']).toBe(`attachment; filename="${record.filename}"`);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(createHash('sha256').update(response.rawPayload).digest('hex')).toBe(rig.store.exports.rows[0]?.sha256);
    expect(rig.events.filter((event) => event.action === 'export.download')).toEqual([expect.objectContaining({ detail: { export: { format: 'json' } } })]);
    await rig.stop();
  });

  it('serves a closed and an archived investigation\'s export', async () => {
    const rig = await startExportRig();
    const { investigation, record } = await ready(rig);
    await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/status`, payload: { status: 'closed', expectedVersion: investigation.version } });
    expect((await rig.download(record.id)).statusCode).toBe(200);
    await rig.stop();
  });

  it('answers NOT_FOUND, with the file kept, for an export of a deleted investigation', async () => {
    const rig = await startExportRig();
    const { investigation, record } = await ready(rig);
    await rig.app.inject({ method: 'DELETE', url: `/v1/investigations/${investigation.id}`, headers: { 'if-match': `"${investigation.version}"` } });
    expect((await rig.download(record.id)).statusCode).toBe(404);
    expect((await rig.get(record.id)).statusCode).toBe(404);
    expect(await rig.files.list()).toHaveLength(1);
    await rig.stop();
  });

  it('refuses with ACCESS_DENIED when the source is no longer authorized, deletes the file and expires the row, and a second download is NOT_FOUND', async () => {
    let denied = false;
    const rig = await startExportRig({ deny: () => denied });
    const { record } = await ready(rig);
    denied = true;
    const refused = await rig.download(record.id);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' }, message: expect.stringContaining('Export again') } });
    expect(JSON.stringify(refused.json())).not.toMatch(/source|policy|owner/i);
    expect(await rig.files.list()).toEqual([]);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'expired', storageKey: null });
    denied = false;
    expect((await rig.download(record.id)).statusCode).toBe(404);
    await rig.stop();
  });

  it('records the identity of the source on the row when the export is made', async () => {
    const rig = await startExportRig();
    const [source] = rig.mapping.sources;
    if (source === undefined) throw new Error('the rig has a source');
    await ready(rig);
    expect(firstRow(rig).sourceIdentityHash).toBe(identityHashOf(source));
    await rig.stop();
  });

  describe('when the source of the export changed', () => {
    const refusedBody = { error: { code: 'ACCESS_DENIED', details: { reason: 'export-source-changed' }, message: 'The source of this export changed since it was made. The file is no longer available.' } };
    const changes: readonly (readonly [string, (rig: ExportRig) => void])[] = [
      ['was re-pointed', (rig) => rig.store.exports.rows.splice(0, 1, { ...firstRow(rig), sourceIdentityHash: 'another-database' })],
      ['was removed from the configuration', (rig) => {
        const held = rig.store.investigations[0];
        if (held === undefined) throw new Error('the rig holds an investigation');
        rig.store.investigations[0] = { ...held, sourceId: 'gone' };
      }],
      ['was made before the identity was recorded', (rig) => rig.store.exports.rows.splice(0, 1, { ...firstRow(rig), sourceIdentityHash: null })],
    ];

    it.each(changes)('refuses the download, sends no bytes and expires the export when it %s', async (_name, change) => {
      const rig = await startExportRig();
      const { record } = await ready(rig);
      change(rig);
      const refused = await rig.download(record.id);
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject(refusedBody);
      expect(refused.headers['content-disposition']).toBeUndefined();
      expect(await rig.files.list()).toEqual([]);
      expect(firstRow(rig)).toMatchObject({ status: 'expired', storageKey: null });
      expect((await rig.download(record.id)).statusCode).toBe(404);
      await rig.stop();
    });

    // a file of a source this process does not hold: the record says whether another file, with rules for it, still serves it
    async function downloadedWithout(record: (held: ReturnType<typeof changingRecord>) => void) {
      const held = changingRecord('gone');
      const rig = await startExportRig({ declaredTypesOf: declaredTypesIn(exportMapping(), TEST_REFERENCE_KEYS.ruleVersion, held.read) });
      const { record: made } = await ready(rig);
      const investigation = rig.store.investigations[0];
      if (investigation === undefined) throw new Error('the rig holds an investigation');
      rig.store.investigations[0] = { ...investigation, sourceId: 'gone' };
      record(held);
      const refused = await rig.download(made.id);
      return { rig, made, held, refused };
    }

    it.each([
      ['rules are recorded for it', (held: ReturnType<typeof changingRecord>) => held.differ(), 503, 'SOURCE_UNAVAILABLE'],
      ['the record cannot be read', (held: ReturnType<typeof changingRecord>) => held.fail(), 500, 'INTERNAL_ERROR'],
    ])('refuses a file of a source it does not hold where %s, and keeps the file and the export', async (_name, record, status, code) => {
      const { rig, made, refused } = await downloadedWithout(record);

      expect([refused.statusCode, refused.json()]).toMatchObject([status, { error: { code } }]);
      expect(refused.headers['content-disposition']).toBeUndefined();
      expect(await rig.files.list()).toHaveLength(1);
      expect(firstRow(rig)).toMatchObject({ status: 'ready' });
      expect((await rig.download(made.id)).statusCode).toBe(refused.statusCode);
      await rig.stop();
    });

    it('expires a file of a source it does not hold where nothing is recorded for it, as before', async () => {
      const { rig, refused } = await downloadedWithout(() => undefined);

      expect(refused.json()).toMatchObject(refusedBody);
      expect(await rig.files.list()).toEqual([]);
      expect(firstRow(rig)).toMatchObject({ status: 'expired', storageKey: null });
      await rig.stop();
    });

    it.each([
      ['rules are recorded for it', (held: ReturnType<typeof changingRecord>) => held.differ()],
      ['nothing is recorded for it', () => undefined],
    ])('answers a person who no longer holds the grant of a source it does not hold the same where %s, and asks no record', async (_name, record) => {
      const held = changingRecord('gone');
      const person: { grants: readonly string[] } = { grants: ['demo', 'gone'] };
      const rig = await startExportRig({
        policy: createRolePolicy({ typeRestrictionsOf: () => undefined }),
        declaredTypesOf: declaredTypesIn(exportMapping(), TEST_REFERENCE_KEYS.ruleVersion, held.read),
        principal: () => ({ role: 'investigator', grantsVersion: 1, grants: person.grants.map((sourceId) => ({ sourceId, viewSensitive: false })) }),
      });
      const { record: made } = await ready(rig);
      const investigation = rig.store.investigations[0];
      if (investigation === undefined) throw new Error('the rig holds an investigation');
      rig.store.investigations[0] = { ...investigation, sourceId: 'gone' };
      person.grants = ['demo'];
      record(held);
      const asked = held.reads();
      const refused = await rig.download(made.id);

      expect(refused.json()).toMatchObject(refusedBody);
      expect(held.reads()).toBe(asked);
      await rig.stop();
    });

    it('audits the refusal once, as denied, with the format and the reason only', async () => {
      const rig = await startExportRig();
      const { record } = await ready(rig);
      rig.store.exports.rows.splice(0, 1, { ...firstRow(rig), sourceIdentityHash: 'another-database' });
      await rig.download(record.id);
      const downloads = rig.events.filter((event) => event.action === 'export.download');
      expect(downloads).toEqual([expect.objectContaining({ result: 'denied', sourceId: 'demo', detail: { export: { format: 'json', refusal: 'export-source-changed' } } })]);
      await rig.stop();
    });

    it('tells the sink of each refusal record it could not write', async () => {
      const lost: AuditEvent[] = [];
      const rig = await startExportRig({ auditMember: { record: (event) => (event.action === 'export.download' ? Promise.reject(new Error('the sink is down')) : Promise.resolve()), failed: (event) => void lost.push(event) } });
      const { record } = await ready(rig);
      rig.store.exports.rows.splice(0, 1, { ...firstRow(rig), sourceIdentityHash: 'another-database' });
      expect((await rig.get(record.id)).statusCode).toBe(403);
      expect((await rig.download(record.id)).statusCode).toBe(403);
      expect(lost).toEqual([expect.objectContaining({ action: 'export.download', result: 'denied' }), expect.objectContaining({ action: 'export.download', result: 'denied' })]);
      await rig.stop();
    });

    it('still refuses when the audit sink is down', async () => {
      const rig = await startExportRig({ directAudit: true, failAudit: (action) => action === 'export.download' });
      const { record } = await ready(rig);
      rig.store.exports.rows.splice(0, 1, { ...firstRow(rig), sourceIdentityHash: 'another-database' });
      const refused = await rig.download(record.id);
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject(refusedBody);
      expect(await rig.files.list()).toEqual([]);
      await rig.stop();
    });

    it('gives the same refusal to an export whose source changed and whose access changed too, the source first', async () => {
      let denied = false;
      const rig = await startExportRig({ deny: () => denied });
      const { record } = await ready(rig);
      denied = true;
      rig.store.exports.rows.splice(0, 1, { ...firstRow(rig), sourceIdentityHash: 'another-database' });
      expect((await rig.download(record.id)).json()).toMatchObject(refusedBody);
      await rig.stop();
    });
  });

  it('still refuses for changed access when the audit sink is down', async () => {
    let denied = false;
    const rig = await startExportRig({ directAudit: true, deny: () => denied, failAudit: (action) => action === 'export.download' });
    const { record } = await ready(rig);
    denied = true;
    const refused = await rig.download(record.id);
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('audits a refusal for changed access as denied, with the format and the reason only', async () => {
    let denied = false;
    const rig = await startExportRig({ deny: () => denied });
    const { record } = await ready(rig);
    denied = true;
    await rig.download(record.id);
    expect(rig.events.filter((event) => event.action === 'export.download')).toEqual([expect.objectContaining({ result: 'denied', detail: { export: { format: 'json', refusal: 'access-changed' } } })]);
    await rig.stop();
  });

  it('answers a policy that cannot answer for the source as a fault, keeps the file, and sends it once the policy answers', async () => {
    let down = false;
    const rig = await startExportRig({ policy: { ...communitySeams().policy, authorizeSource: () => Promise.resolve(down ? { allowed: false as const, reason: 'policy-unavailable' as const } : { allowed: true as const }) } });
    const { record } = await ready(rig);
    down = true;
    const faulted = await rig.download(record.id);
    expect([faulted.statusCode, faulted.json()]).toMatchObject([500, { error: { code: 'INTERNAL_ERROR' } }]);
    expect(await rig.files.list()).toEqual([expect.any(String)]);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'ready' });
    // the attempt is on record as one that could not be checked, never as a denial
    expect(rig.events.filter((event) => event.action === 'export.download')).toEqual([expect.objectContaining({ result: 'refused', detail: { export: { format: 'json' } } })]);
    down = false;
    expect((await rig.download(record.id)).statusCode).toBe(200);
    await rig.stop();
  });

  type Grants = NonNullable<Principal['grants']>;
  const granted = (viewSensitive: boolean): Grants => [{ sourceId: 'demo', viewSensitive }];
  const signedIn = (over: Partial<Principal> = {}): Principal => ({ ...LOCAL_PRINCIPAL, id: LOCAL_IDENTITY.principal.id, role: 'investigator', grantsVersion: 1, grants: granted(false), ...over });

  async function madeBy(person: Principal) {
    const who = { person };
    const rig = await startExportRig({ policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(who.person) } });
    const { record } = await ready(rig);
    const download = () => rig.download(record.id);
    expect((await download()).statusCode).toBe(200);
    const refusedAndGone = async () => {
      expect((await rig.download(record.id)).json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
      expect(await rig.files.list()).toEqual([]);
      expect(rig.store.exports.rows[0]).toMatchObject({ status: 'expired' });
    };
    return { rig, who, record, download, refusedAndGone };
  }

  it('refuses with ACCESS_DENIED when what the source allows changed since the file was made', async () => {
    const { rig, who, refusedAndGone } = await madeBy(signedIn());
    who.person = signedIn({ role: 'administrator' });
    await refusedAndGone();
    await rig.stop();
  });

  it('hands a file out after a grant on another source, which leaves what its own source allows as it was', async () => {
    const { rig, who, record, download } = await madeBy(signedIn());
    who.person = signedIn({ grantsVersion: 2, grants: [...granted(false), { sourceId: 'other', viewSensitive: true }] });
    expect((await rig.app.inject({ url: `/v1/exports/${record.id}` })).statusCode).toBe(200);
    expect((await download()).statusCode).toBe(200);
    expect(firstRow(rig)).toMatchObject({ status: 'ready' });
    await rig.stop();
  });

  it.each([
    ['made with the sensitive-properties grant and asked for without it', signedIn({ grants: granted(true) }), signedIn()],
    ['made without the sensitive-properties grant and asked for with it', signedIn(), signedIn({ grants: granted(true) })],
  ])('refuses a file %s, and deletes it', async (_name, made, asked) => {
    const { rig, who, refusedAndGone } = await madeBy(made);
    who.person = asked;
    await refusedAndGone();
    await rig.stop();
  });

  it('refuses a file to a person who lost the grant and is a Viewer now as access changed, and deletes it', async () => {
    const { rig, who, refusedAndGone } = await madeBy(signedIn());
    who.person = signedIn({ role: 'viewer', grants: [] });
    await refusedAndGone();
    await rig.stop();
  });

  it('refuses a new export to a person with no grant on the source, with no row and no file', async () => {
    const who = { person: signedIn() };
    const rig = await startExportRig({ policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(who.person) } });
    const { id } = await rig.open();
    who.person = signedIn({ grants: [] });
    const response = await rig.create(id, { kind: 'view', format: 'json', entities: [], edges: [], aggregates: [], derived: [] });
    expect(response.statusCode).toBe(404);
    expect(rig.store.exports.rows).toEqual([]);
    await rig.stop();
  });

  it('refuses at the gate an export for a person it will not read for, whatever the check in front allows', async () => {
    let denied = false;
    const rig = await startExportRig({ gatePolicy: { ...communitySeams().policy, authorizeSource: () => Promise.resolve(denied ? { allowed: false, reason: 'no' } : { allowed: true }) } });
    const { id } = await rig.open();
    denied = true;
    const response = await rig.create(id, { kind: 'view', format: 'json', entities: [el('widget', 'W-1')], edges: [], aggregates: [], derived: [] });
    expect(response.statusCode).toBe(404);
    expect(rig.store.exports.rows).toEqual([]);
    await rig.stop();
  });

  it('refuses a Viewer a new export under the role policy, with no row and no file', async () => {
    const who = { person: signedIn({ role: 'viewer' }) };
    const rig = await startExportRig({ policy: createRolePolicy(), principals: { resolve: () => Promise.resolve(who.person) } });
    who.person = signedIn();
    const { id } = await rig.open();
    who.person = signedIn({ role: 'viewer' });
    const response = await rig.create(id, { kind: 'view', format: 'json', entities: [], edges: [], aggregates: [], derived: [] });
    expect(response.statusCode).toBe(403);
    expect(rig.store.exports.rows).toEqual([]);
    await rig.stop();
  });

  it.each([
    ['a rule that was added', undefined, { entityTypes: ['gadget'], relationshipTypes: [] }],
    ['a rule that hides something else', { entityTypes: ['gadget'], relationshipTypes: [] }, { entityTypes: [], relationshipTypes: ['MADE_FROM'] }],
    ['a rule that was taken back', { entityTypes: ['gadget'], relationshipTypes: [] }, undefined],
  ])('refuses a file made before %s, and deletes it', async (_name, made, asked) => {
    const rule = changingRule(exportMapping(), made);
    const rig = await startExportRig({ policy: rule.policy, declaredTypesOf: rule.declaredTypesOf, principals: { resolve: () => Promise.resolve(signedIn()) } });
    const { record } = await ready(rig);
    expect(firstRow(rig).policyVersion).toMatch(made === undefined ? /\.m1\.p[0-9a-f]{16}$/ : /\.r[0-9a-f]{16}\.p[0-9a-f]{16}$/);
    expect((await rig.download(record.id)).statusCode).toBe(200);
    rule.change(asked);
    expect((await rig.download(record.id)).json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  const ownerName = { property: 'ownerName', class: 'name' };

  it.each([
    ['a property was newly marked', [], [ownerName]],
    ['a mark was taken off', [ownerName], []],
    ["a mark's class changed", [ownerName], [{ property: 'ownerName', class: 'text' }]],
  ])('refuses a file made before %s, its repeated request too, and no value of it is in an answer, a log line or an event', async (_name, made, asked) => {
    const rule = changingRule(exportMapping({ widgetMapping: { pii: made } }));
    const logLines: string[] = [];
    const rig = await startExportRig({ widgetMapping: { pii: made }, policy: rule.policy, declaredTypesOf: rule.declaredTypesOf, principals: { resolve: () => Promise.resolve(signedIn()) }, logLines });
    const investigation = await rig.open();
    const key = rig.newKey();
    const { id } = exportSchema.parse((await rig.create(investigation.id, body(), key)).json());
    expect(firstRow(rig).policyVersion).toMatch(made.length === 0 ? /\.m1$/ : /\.m1\.p[0-9a-f]{16}$/);
    const before = await rig.download(id);
    expect(before.statusCode).toBe(200);
    // the older copy holds the value only where it was made before the mark
    expect(before.body.includes('Ana Silva')).toBe(made.length === 0);
    const [lines, events] = [logLines.length, rig.events.length];
    rule.remark(exportMapping({ widgetMapping: { pii: asked } }));
    const replayed = await rig.create(investigation.id, body(), key);
    expect([replayed.statusCode, replayed.json()]).toMatchObject([409, { error: { code: 'CONFLICT' } }]);
    const refused = await rig.download(id);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(await rig.files.list()).toEqual([]);
    expect(logLines.length).toBeGreaterThan(lines);
    expect([replayed.body, refused.body, logLines.join(''), JSON.stringify(rig.events.slice(events))].join('\n')).not.toContain('Ana');
    await rig.stop();
  });

  it('refuses to a signed-in person a file whose row holds `none`, as one stored before the version was kept', async () => {
    const { rig, refusedAndGone } = await madeBy(signedIn());
    const [row] = rig.store.exports.rows;
    if (row === undefined) throw new Error('no export was stored');
    expect(row.policyVersion).toBe('investigator.g1.s0.m1');
    rig.store.exports.rows[0] = { ...row, policyVersion: 'none' };
    await refusedAndGone();
    await rig.stop();
  });

  it('answers NOT_FOUND at or after the expiry even when the task has not run, and deletes the file', async () => {
    const rig = await startExportRig({ retention: { exports_days: 2 } });
    const { record } = await ready(rig);
    rig.store.exports.clock.now += 2 * DAY;
    expect((await rig.download(record.id)).statusCode).toBe(404);
    expect(await rig.files.list()).toEqual([]);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'expired' });
    await rig.stop();
  });

  it('changes nothing for a download under a session cookie with no proof, and then does with it', async () => {
    let denied = false;
    const rig = await startExportRig({ deny: () => denied, signIn: sessionGuard() });
    const { record } = await ready(rig);
    denied = true;
    const before = JSON.stringify(rig.store.exports.rows);
    expect((await rig.app.inject({ url: `/v1/exports/${record.id}/download`, headers: UNPROVED })).statusCode).toBe(403);
    // the route registers no HEAD
    expect((await rig.app.inject({ method: 'HEAD', url: `/v1/exports/${record.id}/download`, headers: UNPROVED })).statusCode).toBe(404);
    expect([JSON.stringify(rig.store.exports.rows), await rig.files.list()]).toEqual([before, [expect.any(String)]]);
    expect((await rig.app.inject({ url: `/v1/exports/${record.id}/download`, headers: PROVED })).json()).toMatchObject({ error: { details: { reason: 'access-changed' } } });
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('answers NOT_FOUND and expires the row when the file is gone', async () => {
    const rig = await startExportRig();
    const { record } = await ready(rig);
    await rig.files.remove(String(rig.store.exports.rows[0]?.storageKey));
    expect((await rig.download(record.id)).statusCode).toBe(404);
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'expired' });
    await rig.stop();
  });

  it('answers INTERNAL_ERROR, deletes the file and fails the row when the file no longer matches its hash', async () => {
    const rig = await startExportRig();
    const { record } = await ready(rig);
    const [row] = rig.store.exports.rows;
    rig.store.exports.rows[0] = { ...(row ?? firstRow(rig)), sha256: 'f'.repeat(64) };
    const response = await rig.download(record.id);
    expect(response.statusCode).toBe(500);
    expect(response.json()).toMatchObject({ error: { code: 'INTERNAL_ERROR' } });
    expect(rig.store.exports.rows[0]).toMatchObject({ status: 'failed' });
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('sends no bytes when the audit sink rejects', async () => {
    const rig = await startExportRig({ failAudit: (action) => action === 'export.download' });
    const { record } = await ready(rig);
    const response = await rig.download(record.id);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    await rig.stop();
  });

  it('does not let an identifier choose a file', async () => {
    const rig = await startExportRig();
    await ready(rig);
    for (const id of ['..%2F..%2Fetc%2Fpasswd', '%2Fetc%2Fpasswd', 'a'.repeat(300)]) expect([404, 400]).toContain((await rig.download(id)).statusCode);
    await rig.stop();
  });
});

describe.each([
  ['a masked file', undefined],
  ['a file made with values', false],
] as const)('a download of %s by a person whose access changes while it is answered', (_name, mask) => {
  const started: Principal = { ...LOCAL_PRINCIPAL, role: 'investigator', grantsVersion: 1, grants: [{ sourceId: 'demo', viewSensitive: true }] };
  const elsewhere: Principal = { ...started, grantsVersion: 2, grants: [...(started.grants ?? []), { sourceId: 'other', viewSensitive: false }] };
  const lost: Principal = { ...started, grantsVersion: 2, grants: [] };

  /** A ready file, and a change of the person armed for one moment of its next download. */
  async function changing(moment: 'read' | 'event', next: Principal) {
    const person = { now: started, armed: false };
    const change = (): void => {
      if (!person.armed) return;
      person.armed = false;
      person.now = next;
    };
    const current = () => Promise.resolve(person.now);
    const rig = await startExportRig({
      policy: createRolePolicy({ reveal: true }),
      principals: { resolve: current, current, again: current },
      failAudit: (action) => {
        if (moment === 'event' && action === 'export.download') change();
        return false;
      },
    });
    const investigation = await rig.open();
    const made = await rig.create(investigation.id, { ...body('json'), ...(mask === undefined ? {} : { mask }) });
    expect(made.statusCode, made.body).toBe(201);
    const record = exportSchema.parse(made.json());
    expect(firstRow(rig).masked).toBe(mask === undefined);
    if (moment === 'read') {
      const read = rig.files.read.bind(rig.files);
      rig.files.read = (key) => {
        change();
        return read(key);
      };
    }
    person.armed = true;
    const download = () => rig.download(record.id, mask);
    return { rig, person, download };
  }
  const downloads = (rig: ExportRig) => rig.events.filter((event) => event.action === 'export.download').map((event) => event.result);
  const refusedAsChanged = [403, { error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } }];

  describe.each([
    ['the file is read', 'read', ['denied']],
    ['its event is stored', 'event', ['success', 'denied']],
  ] as const)('as %s', (_moment, moment, events) => {
    it('refuses and keeps the file for a grant on another source, and the next download serves it', async () => {
      const held = await changing(moment, elsewhere);
      const refused = await held.download();
      expect([refused.statusCode, refused.json()], refused.body).toMatchObject(refusedAsChanged);
      expect(refused.headers['content-disposition']).toBeUndefined();
      expect(downloads(held.rig)).toEqual(events);
      expect(firstRow(held.rig)).toMatchObject({ status: 'ready' });
      expect(await held.rig.files.list()).toHaveLength(1);
      const next = await held.download();
      expect(next.statusCode, next.body).toBe(200);
      await held.rig.stop();
    });

    it('refuses and keeps the file for access to this source lost, and the next download deletes it', async () => {
      const held = await changing(moment, lost);
      const refused = await held.download();
      expect([refused.statusCode, refused.json()], refused.body).toMatchObject(refusedAsChanged);
      expect(downloads(held.rig)).toEqual(events);
      expect(firstRow(held.rig)).toMatchObject({ status: 'ready' });
      const next = await held.download();
      expect([next.statusCode, next.json()], next.body).toMatchObject(refusedAsChanged);
      expect(firstRow(held.rig)).toMatchObject({ status: 'expired' });
      expect(await held.rig.files.list()).toEqual([]);
      await held.rig.stop();
    });
  });
});

describe('the same key', () => {
  it('returns the first answer again with Idempotent-Replay and builds one export', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const key = rig.newKey();
    const first = await rig.create(investigation.id, body(), key);
    const second = await rig.create(investigation.id, body(), key);
    expect(second.statusCode).toBe(201);
    expect(second.json()).toEqual(first.json());
    expect(second.headers['idempotent-replay']).toBe('true');
    expect(first.headers['idempotent-replay']).toBeUndefined();
    expect(rig.store.exports.rows).toHaveLength(1);
    await rig.stop();
  });

  it('refuses a key kept by the version before until the key expires, and runs a new key at once', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const key = rig.newKey();
    expect((await rig.create(investigation.id, body(), key)).statusCode).toBe(201);
    const [kept] = rig.store.exports.keys;
    if (kept === undefined) throw new Error('the call kept its key');
    // as the version before stored it: the same request, with no source in its fingerprint
    Object.assign(kept, { fingerprint: createHash('sha256').update(`POST\n/v1/investigations/${investigation.id}/exports\n\n${canonicalJson(body())}`).digest('hex') });
    const answered = async (under: string) => {
      const response = await rig.create(investigation.id, body(), under);
      return { status: response.statusCode, code: response.json<{ error?: { code: string } }>().error?.code, replayed: response.headers['idempotent-replay'] };
    };
    const refused = { status: 409, code: 'CONFLICT', replayed: undefined };
    const run = { status: 201, code: undefined, replayed: undefined };
    expect(await answered(key)).toEqual(refused);
    expect(await answered(rig.newKey())).toEqual(run);
    rig.store.exports.clock.now += DAY - 60_000;
    expect(await answered(key)).toEqual(refused);
    rig.store.exports.clock.now += 60_000;
    expect(await answered(key)).toEqual(run);
    expect(rig.store.exports.rows).toHaveLength(3);
    await rig.stop();
  });

  it('is CONFLICT for another request with the key, including another investigation\'s path', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const other = await rig.open();
    const key = rig.newKey();
    await rig.create(investigation.id, body(), key);
    expect((await rig.create(investigation.id, body('csv'), key)).json()).toMatchObject({ error: { code: 'CONFLICT' } });
    expect((await rig.create(other.id, body(), key)).json()).toMatchObject({ error: { code: 'CONFLICT' } });
    await rig.stop();
  });

  it('is CONFLICT while the first call is still running', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const key = rig.newKey();
    await rig.store.startIdempotent({ userId: String(rig.store.exports.keys[0]?.userId ?? (await rig.store.localPrincipal()).id), key, fingerprint: 'x', policyVersion: 'none' });
    expect((await rig.create(investigation.id, body(), key)).json()).toMatchObject({ error: { code: 'CONFLICT' } });
    await rig.stop();
  });

  it('treats the key of another person as another key', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const key = rig.newKey();
    await rig.create(investigation.id, body(), key);
    const [held] = rig.store.exports.keys;
    rig.store.exports.keys[0] = { ...(held ?? firstKey(rig)), userId: '00000000-0000-4000-8000-0000000000aa' };
    const mine = await rig.create(investigation.id, body(), key);
    expect(mine.headers['idempotent-replay']).toBeUndefined();
    expect(rig.store.exports.rows).toHaveLength(2);
    await rig.stop();
  });

  it('runs again after 24 hours', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const key = rig.newKey();
    await rig.create(investigation.id, body(), key);
    rig.store.exports.clock.now += DAY + 1000;
    const again = await rig.create(investigation.id, body(), key);
    expect(again.headers['idempotent-replay']).toBeUndefined();
    expect(rig.store.exports.rows).toHaveLength(2);
    await rig.stop();
  });

  it('answers NOT_FOUND to a replay once the source is no longer readable, and returns nothing stored', async () => {
    let denied = false;
    const rig = await startExportRig({ deny: () => denied });
    const investigation = await rig.open();
    const key = rig.newKey();
    await rig.create(investigation.id, body(), key);
    denied = true;
    const replay = await rig.create(investigation.id, body(), key);
    expect(replay.statusCode).toBe(404);
    expect(replay.json()).toMatchObject({ error: { code: 'NOT_FOUND' } });
    expect(replay.json()).not.toHaveProperty('id');
    await rig.stop();
  });

  it('answers CONFLICT to a replay under another policy version and does not run again', async () => {
    let version = 1;
    const rig = await startExportRig({ grantsVersion: () => version });
    const investigation = await rig.open();
    const key = rig.newKey();
    await rig.create(investigation.id, body(), key);
    version = 2;
    const replay = await rig.create(investigation.id, body(), key);
    expect(replay.json()).toMatchObject({ error: { code: 'CONFLICT' } });
    expect(rig.store.exports.rows).toHaveLength(1);
    await rig.stop();
  });

  it('runs again after a first call that ended in a server error, and replays a client error', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const failing = { ...rig.files, write: () => Promise.reject(new Error('disk full')) };
    const real = rig.files.write;
    Object.assign(rig.files, failing);
    const key = rig.newKey();
    expect((await rig.create(investigation.id, body(), key)).statusCode).toBe(500);
    Object.assign(rig.files, { write: real });
    expect((await rig.create(investigation.id, body(), key)).statusCode).toBe(201);
    const tooLarge = { ...body(), entities: Array.from({ length: 301 }, (_unused, index) => el('widget', `W-${index}`)) };
    const bad = rig.newKey();
    const first = await rig.create(investigation.id, tooLarge, bad);
    const replay = await rig.create(investigation.id, tooLarge, bad);
    expect(first.statusCode).toBe(400);
    expect(replay.statusCode).toBe(400);
    expect(replay.headers['idempotent-replay']).toBe('true');
    await rig.stop();
  });
});

describe('the expiry task', () => {
  it('deletes the file and expires each export past its expiry and leaves the others', async () => {
    const rig = await startExportRig({ retention: { exports_days: 2 } });
    const { record } = await ready(rig);
    await ready(rig);
    rig.store.exports.clock.now += 3 * DAY;
    const ran = await expireExports(maintenance(rig));
    expect(ran.expired).toBe(2);
    expect(rig.store.exports.rows.map((row) => row.status)).toEqual(['expired', 'expired']);
    expect(await rig.files.list()).toEqual([]);
    expect(record.id).toBeDefined();
    const again = await expireExports(maintenance(rig));
    expect(again.expired).toBe(0);
    await rig.stop();
  });

  it('leaves an export that is not yet past its expiry alone', async () => {
    const rig = await startExportRig({ retention: { exports_days: 2 } });
    await ready(rig);
    rig.store.exports.clock.now += 2 * DAY - 1000;
    expect((await expireExports(maintenance(rig))).expired).toBe(0);
    expect(await rig.files.list()).toHaveLength(1);
    await rig.stop();
  });

  it('fails a pending row older than fifteen minutes, removes old temporary files and idempotency keys, and leaves a young file no row names', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    await rig.store.insertExport({ id: '11111111-1111-4111-8111-111111111111', investigationId: investigation.id, requestedBy: (await rig.store.localPrincipal()).id, policyVersion: 'none', sourceIdentityHash: 'x', kind: 'view', format: 'json', retentionDays: 7 });
    await rig.create(investigation.id, body());
    const unnamed = await rig.files.write('22222222-2222-4222-8222-222222222222', Buffer.from('x'));
    rig.store.exports.clock.now += 16 * 60_000;
    const first = await expireExports(maintenance(rig));
    expect(first).toMatchObject({ failed: 1, orphanedFiles: 0 });
    expect(rig.store.exports.rows.find((row) => row.id === '11111111-1111-4111-8111-111111111111')).toMatchObject({ status: 'failed', errorCode: 'EXPORT_FAILED' });
    expect(await rig.files.read(unnamed.storageKey)).toBeDefined();
    rig.store.exports.clock.now += DAY;
    expect((await expireExports(maintenance(rig))).idempotencyKeys).toBe(1);
    await rig.stop();
  });
});

const purgeOf = (rig: ExportRig, investigationId: string, audit?: MaintenanceDeps['audit']): MaintenanceDeps => ({
  ...maintenance(rig),
  ...(audit === undefined ? {} : { audit }),
  store: { ensureAuditPartition: () => Promise.resolve(), purgeExpiredPatterns: () => Promise.resolve(0), purgeExpiredInvestigations: async (beforeDelete) => (await beforeDelete({ id: investigationId, sourceId: 'demo' }, MEMORY_TRANSACTION), 1) },
});

describe('the purge of an investigation', () => {
  it('records the keys of its export files in the purge and leaves the files until the cleanup task removes them, and a file already gone is not an error', async () => {
    const rig = await startExportRig();
    const { investigation } = await ready(rig);
    await ready(rig);
    const gone = String(rig.store.exports.rows[0]?.storageKey);
    await rig.files.remove(gone);
    expect(await purgeDeletedInvestigations(purgeOf(rig, investigation.id))).toBe(1);
    expect(rig.store.exports.cleanup).toEqual([gone]);
    expect(await rig.files.list()).toHaveLength(1);
    expect(await removePurgedFiles(maintenance(rig))).toBe(1);
    expect(rig.store.exports.cleanup).toEqual([]);
    expect(await rig.files.list()).toHaveLength(1);
    await rig.stop();
  });

  it('removes nothing and records no key when the audit event cannot be written', async () => {
    const rig = await startExportRig();
    const { investigation } = await ready(rig);
    await expect(purgeDeletedInvestigations(purgeOf(rig, investigation.id, { record: () => Promise.reject(new Error('the sink is down')) }))).rejects.toThrow('the sink is down');
    expect(rig.store.exports.cleanup).toEqual([]);
    expect(await rig.files.list()).toHaveLength(1);
    await removePurgedFiles(maintenance(rig));
    expect(await rig.files.list()).toHaveLength(1);
    await rig.stop();
  });

  it('leaves the keys after a crash between the purge and the removal, and the next run finishes them', async () => {
    const rig = await startExportRig();
    const { investigation } = await ready(rig);
    await purgeDeletedInvestigations(purgeOf(rig, investigation.id));
    expect(rig.store.exports.cleanup).toHaveLength(1);
    expect(await rig.files.list()).toHaveLength(1);
    expect(await removePurgedFiles(maintenance(rig))).toBe(1);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('changes nothing when the cleanup task runs again', async () => {
    const rig = await startExportRig();
    const { investigation } = await ready(rig);
    await purgeDeletedInvestigations(purgeOf(rig, investigation.id));
    await removePurgedFiles(maintenance(rig));
    expect(await removePurgedFiles(maintenance(rig))).toBe(0);
    expect(rig.store.exports.cleanup).toEqual([]);
    await rig.stop();
  });

  it('keeps the key of a file that cannot be removed, removes the others, and raises so the runner tries again', async () => {
    const rig = await startExportRig();
    const { investigation } = await ready(rig);
    await ready(rig);
    await purgeDeletedInvestigations(purgeOf(rig, investigation.id));
    const [stuck] = rig.store.exports.cleanup;
    const failing = { ...rig.files, remove: (key: string) => (key === stuck ? Promise.reject(new Error('locked')) : rig.files.remove(key)) };
    await expect(removePurgedFiles({ ...maintenance(rig), files: failing })).rejects.toThrow('locked');
    expect(rig.store.exports.cleanup).toEqual([stuck]);
    expect(await removePurgedFiles(maintenance(rig))).toBe(1);
    expect(rig.store.exports.cleanup).toEqual([]);
    await rig.stop();
  });

  it('does not remove a file that waits for its cleanup as a file no export keeps, so the expiry job and the cleanup task never act on one file', async () => {
    const rig = await startExportRig();
    const { investigation } = await ready(rig);
    await purgeDeletedInvestigations(purgeOf(rig, investigation.id));
    rig.store.exports.rows.splice(0, rig.store.exports.rows.length);
    expect((await expireExports(maintenance(rig))).orphanedFiles).toBe(0);
    expect(await rig.files.list()).toHaveLength(1);
    await removePurgedFiles(maintenance(rig));
    expect((await expireExports(maintenance(rig))).orphanedFiles).toBe(0);
    await rig.stop();
  });
});

describe('the expiry job and the purge of the same export, in memory', () => {
  it('records the key of an export that is expired or failed too, so a file whose removal failed and was passed over is still removed after the purge', async () => {
    const rig = await startExportRig();
    const { investigation } = await ready(rig);
    const [row] = rig.store.exports.rows;
    expect(await rig.files.list()).toHaveLength(1);
    // expired with its file still there, as after a removal that failed
    await rig.store.exports.expireExport(String(row?.id));
    expect(rig.store.exports.rows[0]?.status).toBe('expired');
    await purgeDeletedInvestigations(purgeOf(rig, investigation.id));
    expect(rig.store.exports.cleanup).toEqual([String(row?.id)]);
    expect(await removePurgedFiles(maintenance(rig))).toBe(1);
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('works a backlog of cleanup keys in batches, passes the key that cannot be removed, and removes the rest', async () => {
    const rig = await startExportRig();
    const keys = Array.from({ length: 250 }, (_unused, index) => `0192f000-0000-7000-8000-${String(index).padStart(12, '0')}`);
    rig.store.exports.cleanup.push(...keys);
    const first = keys[3] ?? '';
    const calls: string[] = [];
    const files = { ...rig.files, remove: (name: string) => (calls.push(name), name === first ? Promise.reject(new Error('locked')) : rig.files.remove(name)) };
    await expect(removePurgedFiles({ ...maintenance(rig), files })).rejects.toThrow('locked');
    expect(calls).toHaveLength(250);
    expect(rig.store.exports.cleanup).toEqual([first]);
    await rig.stop();
  });
});

describe('calls that were killed, and the codes a retry meets', () => {
  it('frees the key of a call that never answered, so the retry with the same key runs', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const key = rig.newKey();
    await rig.store.startIdempotent({ userId: (await rig.store.localPrincipal()).id, key, fingerprint: 'other', policyVersion: 'none' });
    expect((await rig.create(investigation.id, body(), key)).json()).toMatchObject({ error: { code: 'CONFLICT' } });
    rig.store.exports.clock.now += 16 * 60_000;
    const retry = await rig.create(investigation.id, body(), key);
    expect(retry.statusCode).toBe(201);
    expect(rig.store.exports.rows).toHaveLength(1);
    await rig.stop();
  });

  it.each([
    ['SOURCE_UNAVAILABLE', 503, { status: 'unavailable', reason: 'unreachable' } as const],
    ['QUERY_TIMEOUT', 504, { status: 'timeout' } as const],
  ])('runs the same key again after %s (%i) and builds the export', async (_code, statusCode, outcome) => {
    let broken = true;
    const rig = await startExportRig({ answer: (call) => (broken && call.templateId === 'entity-load-many' && idsOf(call).some((id) => id !== 'W-1') ? outcome : undefined) });
    const investigation = await rig.open();
    const key = rig.newKey();
    const first = await rig.create(investigation.id, body(), key);
    expect(first.statusCode).toBe(statusCode);
    broken = false;
    const retry = await rig.create(investigation.id, body(), key);
    expect(retry.statusCode).toBe(201);
    expect(retry.headers['idempotent-replay']).toBeUndefined();
    await rig.stop();
  });

  it('refuses the download with ACCESS_DENIED when the investigation is no longer the requester\'s', async () => {
    const rig = await startExportRig();
    const { record } = await ready(rig);
    const [held] = rig.store.investigations;
    if (held === undefined) throw new Error('the rig holds an investigation');
    rig.store.investigations[0] = { ...held, ownerId: '00000000-0000-4000-8000-0000000000bb' };
    const refused = await rig.download(record.id);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });

  it('does not write the audit event of an export that could not be completed', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const real = rig.store.completeExport;
    Object.assign(rig.store, { completeExport: () => Promise.reject(new Error('the row could not be updated')) });
    const response = await rig.create(investigation.id, body());
    expect(response.json()).toMatchObject({ error: { code: 'EXPORT_FAILED' } });
    expect(rig.events.filter((event) => event.action === 'export.create')).toEqual([]);
    expect(await rig.files.list()).toEqual([]);
    Object.assign(rig.store, { completeExport: real });
    await rig.stop();
  });

  it('removes a finished file whose row never got its key: the stale pending row is failed and the file goes, and the purge removes it too', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const principal = (await rig.store.localPrincipal()).id;
    const id = '33333333-3333-4333-8333-333333333333';
    await rig.store.insertExport({ id, investigationId: investigation.id, requestedBy: principal, policyVersion: 'none', sourceIdentityHash: 'x', kind: 'view', format: 'json', retentionDays: 7 });
    await rig.files.write(id, Buffer.from('x'));
    rig.store.exports.clock.now += 16 * 60_000;
    expect((await expireExports(maintenance(rig))).failed).toBe(1);
    expect(await rig.files.list()).toEqual([]);
    const second = '44444444-4444-4444-8444-444444444444';
    await rig.store.insertExport({ id: second, investigationId: investigation.id, requestedBy: principal, policyVersion: 'none', sourceIdentityHash: 'x', kind: 'view', format: 'json', retentionDays: 7 });
    await rig.files.write(second, Buffer.from('x'));
    await purgeDeletedInvestigations(purgeOf(rig, investigation.id));
    await removePurgedFiles(maintenance(rig));
    expect(await rig.files.list()).toEqual([]);
    await rig.stop();
  });
});

describe('the download of a file for a person a type is hidden from', () => {
  const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']) });

  /** A file made, and what the source and the audit do from then on. */
  async function restricted() {
    const after: { gone: Set<string>; fails: ExecuteOutcome | undefined; unrecorded: string } = { gone: new Set(), fails: undefined, unrecorded: '' };
    const rig = await startExportRig({
      policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }),
      declaredTypesOf,
      widgets: (id) => !after.gone.has(id),
      answer: (call) => (call.templateId === 'entity-load-many' ? after.fails : undefined),
      failAudit: (action) => action === after.unrecorded,
    });
    const { record } = await ready(rig);
    return { rig, after, record };
  }

  const reads = (rig: ExportRig): number => rig.executor.calls.filter((call) => call.templateId === 'entity-load-many').length;
  const denied = (rig: ExportRig) => rig.events.filter((event) => event.action === 'export.download' && event.result === 'denied');

  async function refusedAndDeleted(rig: ExportRig, id: string) {
    const response = await rig.download(id);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(response.body).not.toContain('Ana Silva');
    expect(firstRow(rig)).toMatchObject({ status: 'expired', storageKey: null });
    expect(await rig.files.list()).toEqual([]);
    expect(denied(rig)).toEqual([expect.objectContaining({ detail: { export: { format: 'json', refusal: 'access-changed' } } })]);
  }

  it('reads everything the file names again and serves it while all of it comes back', async () => {
    const { rig, record } = await restricted();
    const before = reads(rig);
    expect((await rig.download(record.id)).statusCode).toBe(200);
    expect(reads(rig)).toBeGreaterThan(before);
    await rig.stop();
  });

  it('refuses and deletes a file that names an element the source no longer answers', async () => {
    const { rig, after, record } = await restricted();
    after.gone.add('W-2');
    await refusedAndDeleted(rig, record.id);
    await rig.stop();
  });

  const answered = (rig: ExportRig, result: string) => rig.events.filter((event) => event.action === 'export.download' && event.result === result);

  it.each([
    ['says nothing of what it holds', null],
    ['holds references that are not of their shape', { entities: 'W-1' }],
    ['names something of another source', { entities: [{ ...el('widget', 'W-1'), sourceId: 'elsewhere' }], relationships: [] }],
    ['names more than a check reads', { entities: Array.from({ length: 301 }, (_unused, index) => el('widget', `W-${index}`)), relationships: [] }],
  ])('withholds and keeps a file whose row %s, with no read, the same on each try', async (_name, held) => {
    const { rig, record } = await restricted();
    rig.store.exports.rows[0] = { ...firstRow(rig), heldReferences: held as never };
    const before = reads(rig);
    for (const attempt of [1, 2]) {
      const response = await rig.download(record.id);
      expect(response.statusCode, response.body).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', retryable: false, details: { reason: 'access-changed' } } });
      expect(response.body).not.toContain('Ana Silva');
      expect(firstRow(rig)).toMatchObject({ status: 'ready' });
      expect(await rig.files.list()).toHaveLength(1);
      expect(answered(rig, 'refused')).toHaveLength(attempt);
    }
    expect(answered(rig, 'refused')[0]).toMatchObject({ detail: { export: { format: 'json', refusal: 'access-changed' } } });
    expect(answered(rig, 'denied')).toEqual([]);
    expect(reads(rig)).toBe(before);
    await rig.stop();
  });

  it('serves a file whose row records that it holds nothing, with no read', async () => {
    const { rig, record } = await restricted();
    rig.store.exports.rows[0] = { ...firstRow(rig), heldReferences: { entities: [], relationships: [] } };
    const before = reads(rig);
    expect((await rig.download(record.id)).statusCode).toBe(200);
    expect(reads(rig)).toBe(before);
    await rig.stop();
  });

  it.each([
    ['is unavailable', { status: 'unavailable', reason: 'database' }, 503, 'SOURCE_UNAVAILABLE'],
    ['does not answer in time', { status: 'timeout' }, 504, 'QUERY_TIMEOUT'],
  ] as const)('refuses for now and keeps the file when the source %s', async (_name, outcome, status, code) => {
    const { rig, after, record } = await restricted();
    after.fails = outcome;
    const response = await rig.download(record.id);
    expect(response.statusCode).toBe(status);
    expect(response.json()).toMatchObject({ error: { code, retryable: true } });
    expect(firstRow(rig)).toMatchObject({ status: 'ready' });
    expect(await rig.files.list()).toHaveLength(1);
    expect(denied(rig)).toEqual([]);
    expect(rig.events.filter((event) => event.action === 'export.download' && event.result === 'refused')).toEqual([expect.objectContaining({ detail: { export: { format: 'json' } } })]);
    after.fails = undefined;
    expect((await rig.download(record.id)).statusCode).toBe(200);
    await rig.stop();
  });

  it.each(['graph.read_refs', 'export.download'])('hands nothing out and keeps the file when the %s event cannot be stored', async (action) => {
    const { rig, after, record } = await restricted();
    after.unrecorded = action;
    const response = await rig.download(record.id);
    expect(response.statusCode).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    expect(response.body).not.toContain('Ana Silva');
    expect(firstRow(rig)).toMatchObject({ status: 'ready' });
    await rig.stop();
  });

  async function refusedStatus(rig: ExportRig, id: string, result: 'denied' | 'refused') {
    const response = await rig.get(id);
    expect(response.statusCode, response.body).toBe(403);
    expect(response.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
    expect(response.body).not.toMatch(/filename|sizeBytes|\.json/);
    expect(firstRow(rig)).toMatchObject({ status: 'ready' });
    expect(await rig.files.list()).toHaveLength(1);
    expect(answered(rig, result)).toHaveLength(1);
  }

  it('tells nothing of a file that names something no longer answered, and deletes nothing', async () => {
    const { rig, after, record } = await restricted();
    after.gone.add('W-2');
    await refusedStatus(rig, record.id, 'denied');
    await rig.stop();
  });

  it('tells nothing of a file whose contents cannot be checked', async () => {
    const { rig, record } = await restricted();
    rig.store.exports.rows[0] = { ...firstRow(rig), heldReferences: null };
    await refusedStatus(rig, record.id, 'refused');
    await rig.stop();
  });

  it('tells nothing for now while the source gives no answer, and the details once it does', async () => {
    const { rig, after, record } = await restricted();
    after.fails = { status: 'unavailable', reason: 'database' };
    const response = await rig.get(record.id);
    expect(response.statusCode).toBe(503);
    expect(response.body).not.toMatch(/filename|sizeBytes/);
    expect(firstRow(rig)).toMatchObject({ status: 'ready' });
    after.fails = undefined;
    expect((await rig.get(record.id)).json()).toEqual(record);
    await rig.stop();
  });

  it('tells nothing when the read of what a file holds cannot be recorded', async () => {
    const { rig, after, record } = await restricted();
    after.unrecorded = 'graph.read_refs';
    const response = await rig.get(record.id);
    expect(response.statusCode, response.body).toBe(503);
    expect(response.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    await rig.stop();
  });

  it.each(['neighbors', 'lastObserved'])('refuses a table of entities once a relationship its %s column was taken from is gone', async (column) => {
    const after = { gone: false };
    const rig = await startExportRig({
      policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }),
      declaredTypesOf,
      links: ['L-1'],
      answer: (call) => (after.gone && call.templateId === 'edge-load-many' ? { status: 'rows', rows: [] } : undefined),
    });
    const investigation = await rig.open();
    const made = await rig.create(investigation.id, { kind: 'table-csv', format: 'csv', tab: 'entities', columns: ['entity', column], rows: [el('widget', 'W-1')], supporting: { edges: [linkRef('L-1')], aggregates: [], loaded: [] } });
    expect(made.statusCode, made.body).toBe(201);
    const { id } = exportSchema.parse(made.json());
    expect((await rig.download(id)).statusCode).toBe(200);
    after.gone = true;
    expect((await rig.download(id)).statusCode).toBe(403);
    await rig.stop();
  });

  it.each(['details', 'repeat'] as const)('stops the read when the client goes while the %s of a file is being answered', async (asked) => {
    let hanging = false;
    let read: AbortSignal | undefined;
    const rig = await startExportRig({
      policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }),
      declaredTypesOf,
      answer: (call) => {
        if (!hanging || call.templateId !== 'entity-load-many') return undefined;
        read = call.signal;
        return new Promise((resolve) => call.signal?.addEventListener('abort', () => resolve({ status: 'cancelled' })));
      },
    });
    const investigation = await rig.open();
    const key = rig.newKey();
    const made = exportSchema.parse((await rig.create(investigation.id, body(), key)).json());
    hanging = true;
    await rig.app.listen({ port: 0, host: '127.0.0.1' });
    const address = rig.app.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const request =
      asked === 'details'
        ? http.get({ host: '127.0.0.1', port, path: `/v1/exports/${made.id}` })
        : http.request({ host: '127.0.0.1', port, method: 'POST', path: `/v1/investigations/${investigation.id}/exports`, headers: { 'content-type': 'application/json', 'idempotency-key': key } });
    request.on('error', () => undefined);
    if (asked === 'repeat') request.end(JSON.stringify(body()));
    await vi.waitFor(() => expect(read).toBeDefined());
    request.destroy();
    await vi.waitFor(() => expect(read?.aborted).toBe(true));
    expect(firstRow(rig)).toMatchObject({ status: 'ready' });
    await rig.stop();
  });

  it.each(['download', 'details'] as const)('answers the %s with the source\'s error when the refusal cannot be queued', async (asked) => {
    const after = { down: false };
    const rig = await startExportRig({
      policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }),
      declaredTypesOf,
      answer: (call) => (after.down && call.templateId === 'entity-load-many' ? { status: 'unavailable', reason: 'database' } : undefined),
      failAudit: (action) => after.down && action === 'export.download',
      directAudit: true,
    });
    const { record } = await ready(rig);
    after.down = true;
    const response = asked === 'download' ? await rig.download(record.id) : await rig.get(record.id);
    expect({ status: response.statusCode, body: response.json() }).toMatchObject({ status: 503, body: { error: { code: 'SOURCE_UNAVAILABLE', retryable: true } } });
    expect(firstRow(rig)).toMatchObject({ status: 'ready' });
    await rig.stop();
  });

  describe('the repeat of the request that made the file', () => {
    async function repeated() {
      const made = await restricted();
      const investigation = made.rig.store.investigations[0];
      if (investigation === undefined) throw new Error('the rig holds an investigation');
      const key = made.rig.newKey();
      expect((await made.rig.create(investigation.id, body(), key)).statusCode).toBe(201);
      return { ...made, repeat: () => made.rig.create(investigation.id, body(), key) };
    }

    it('is given the file again while everything it names comes back', async () => {
      const { rig, repeat } = await repeated();
      const response = await repeat();
      expect(response.statusCode, response.body).toBe(201);
      expect(response.headers['idempotent-replay']).toBe('true');
      await rig.stop();
    });

    it('is CONFLICT with no name and no size once something the file names is gone, and deletes nothing', async () => {
      const { rig, after, repeat } = await repeated();
      after.gone.add('W-2');
      const response = await repeat();
      expect({ status: response.statusCode, body: response.json() }).toMatchObject({ status: 409, body: { error: { code: 'CONFLICT' } } });
      expect(response.body).not.toMatch(/filename|sizeBytes/);
      expect(rig.store.exports.rows.map((row) => row.status)).toEqual(['ready', 'ready']);
      expect(await rig.files.list()).toHaveLength(2);
      expect(rig.events.filter((event) => event.result === 'denied')).toEqual([expect.objectContaining({ resourceType: 'export.create', sourceId: 'demo' })]);
      await rig.stop();
    });

    it('is refused for now while the source gives no answer, and answered once it does', async () => {
      const { rig, after, repeat } = await repeated();
      after.fails = { status: 'unavailable', reason: 'database' };
      const response = await repeat();
      expect({ status: response.statusCode, body: response.json() }).toMatchObject({ status: 503, body: { error: { code: 'SOURCE_UNAVAILABLE' } } });
      after.fails = undefined;
      expect((await repeat()).headers['idempotent-replay']).toBe('true');
      await rig.stop();
    });
  });

  const elsewhere = { ...el('gadget', 'GT-1'), sourceId: 'elsewhere' };
  const long = 'W'.repeat(100_001);
  const aggregateOf = (from: ElementRef, to: ElementRef) => ({ entities: [], relationships: [{ sourceId: 'demo', aggregate: { type: 'MADE_FROM', from, to } }] });

  it.each([
    ['an aggregate with an end of another source', aggregateOf(el('widget', 'W-1'), elsewhere)],
    ['an aggregate with an end of another source beside the same element of this one', { ...aggregateOf(el('widget', 'W-1'), elsewhere), entities: [el('gadget', 'GT-1')] }],
    ['a derived relationship with an end of another source', { entities: [], relationships: [{ sourceId: 'demo', derived: { ruleId: 'same-gadget', from: el('widget', 'W-1'), to: elsewhere } }] }],
    ['an ID longer than a read takes', { entities: [el('widget', long)], relationships: [] }],
    ['an end ID longer than a read takes', aggregateOf(el('widget', long), el('gadget', 'GT-1'))],
    ['a relationship ID longer than a read takes', { entities: [], relationships: [{ ...linkRef('L-1'), stableId: long }] }],
    ['an ID of a keyed type that is too long', { entities: [el('gadget', long)], relationships: [] }],
    ['a token of a keyed type that cannot be read', { entities: [el('gadget', 'p1.AAAAAAAAAAAAAAAAAAAAAAAAAAAA')], relationships: [] }],
    ['a token of a keyed type with a damaged prefix', { entities: [el('gadget', `q1.${makeToken(TEST_REFERENCE_KEYS, { sourceId: 'demo', entityType: 'gadget' }, 'GT-1').slice(3)}`)], relationships: [] }],
  ])('refuses the download, the details and the repeat of a file whose row names %s, with no read, and keeps it', async (_name, held) => {
    const rig = await startExportRig({ policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }), declaredTypesOf, gadgetMapping: { pii: [{ property: 'gadgetId', class: 'text' }] } });
    const investigation = await rig.open();
    const key = rig.newKey();
    const made = await rig.create(investigation.id, body(), key);
    expect(made.statusCode, made.body).toBe(201);
    const record = exportSchema.parse(made.json());
    rig.store.exports.rows[0] = { ...firstRow(rig), heldReferences: held as never };
    const before = rig.executor.calls.length;
    const asked = [await rig.download(record.id), await rig.get(record.id)];
    for (const response of asked) {
      expect(response.statusCode, response.body).toBe(403);
      expect(response.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'access-changed' } } });
      expect(response.body).not.toContain(record.filename);
    }
    expect(rig.events.filter((event) => event.action === 'export.download').map((event) => event.result)).toEqual(['refused', 'refused']);
    const repeat = await rig.create(investigation.id, body(), key);
    expect({ status: repeat.statusCode, body: repeat.json() }).toMatchObject({ status: 409, body: { error: { code: 'CONFLICT' } } });
    expect(repeat.body).not.toContain(record.filename);
    expect(rig.executor.calls.length).toBe(before);
    expect(firstRow(rig)).toMatchObject({ status: 'ready' });
    expect(await rig.files.list()).toHaveLength(1);
    await rig.stop();
  });

  it('checks a token of a keyed type whose value itself starts as a token does, and serves, describes and repeats the file', async () => {
    const value = 'p1.looks-like-a-token';
    const rig = await startExportRig({
      policy: restrictingPolicy({ [LOCAL_IDENTITY.principal.id]: { entityTypes: ['secret'] } }),
      declaredTypesOf,
      gadgetMapping: { pii: [{ property: 'gadgetId', class: 'text' }] },
      answer: (call) => (call.templateId === 'entity-load-many' && idsOf(call).includes(value) ? { status: 'rows', rows: [{ i: 0, dup: false, n: gadget(value) }] } : undefined),
    });
    const investigation = await rig.open();
    const request = { kind: 'view', format: 'json', entities: [el('gadget', makeToken(TEST_REFERENCE_KEYS, { sourceId: 'demo', entityType: 'gadget' }, value))] };
    const key = rig.newKey();
    const made = await rig.create(investigation.id, request, key);
    expect(made.statusCode, made.body).toBe(201);
    const record = exportSchema.parse(made.json());
    const download = await rig.download(record.id);
    expect(download.statusCode, download.body).toBe(200);
    const status = await rig.get(record.id);
    expect(status.statusCode, status.body).toBe(200);
    const repeat = await rig.create(investigation.id, request, key);
    expect(exportSchema.parse(repeat.json()).id).toBe(record.id);
    expect(firstRow(rig)).toMatchObject({ status: 'ready' });
    await rig.stop();
  });

  it('reads no source for a person nothing is hidden from, and serves a file whose row says nothing of what it holds', async () => {
    const rig = await startExportRig();
    const { record } = await ready(rig);
    rig.store.exports.rows[0] = { ...firstRow(rig), heldReferences: null };
    const before = rig.executor.calls.length;
    expect((await rig.download(record.id)).statusCode).toBe(200);
    expect(rig.executor.calls.length).toBe(before);
  });
});

describe('a download while the record holds other type rules for the source', () => {
  it.each([
    ['other rules are recorded', 'differ', 503, 'SOURCE_UNAVAILABLE'],
    ['the record cannot be read', 'fail', 500, 'INTERNAL_ERROR'],
  ] as const)('expires nothing where %s, not even an export past its time, and does so once the record is put back', async (_name, change, status, code) => {
    const record = changingRecord();
    const rig = await startExportRig({ declaredTypesOf: declaredTypesIn(exportMapping(), TEST_REFERENCE_KEYS.ruleVersion, record.read) });
    const { record: made } = await ready(rig);
    rig.store.exports.clock.now += 30 * DAY;
    record[change]();
    const refused = await rig.download(made.id);
    expect([refused.statusCode, refused.json().error.code]).toEqual([status, code]);
    expect(refused.headers['content-disposition']).toBeUndefined();
    expect(firstRow(rig)).toMatchObject({ status: 'ready', storageKey: expect.any(String) });
    expect(await rig.files.list()).toHaveLength(1);
    expect(rig.events.filter((event) => event.result === 'denied')).toEqual([]);

    record.restore();
    expect((await rig.download(made.id)).statusCode).toBe(404);
    expect(firstRow(rig)).toMatchObject({ status: 'expired' });
    await rig.stop();
  });
});
