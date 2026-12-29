import { rmSync } from 'node:fs';
import { crc32 } from 'node:zlib';
import { communityDecision, edgeRefSegmentOf, evidencePackCreatedSchema, EvidencePackError, type AuditEvent, type AuditSink, type AuditWriteOptions, type EvidencePackStore, type EvidenceUnavailableReason, type ExtensionRequest, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute, EVIDENCE_PACK_CAPTURE_BODY_LIMIT, readPack, verifyPack } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testPublicKeyPem, testSigner } from '@neburyx/ee-evidence/testing';
import { createRolePolicy } from '@neburyx/ee-policy';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { DERIVED_EDGE_SUPPORT_ID } from '../gate/templates/derived-edge-support.js';
import { communitySeams } from '../seams/community-seams.js';
import type { PolicyProvider } from '../seams/seams.js';
import { LOCAL_IDENTITY, memoryAppStore } from '../testing/app-store.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID } from '../gate/templates/aggregate-evidence.js';
import { aggregateRef, aggregateSampleRow, derivedRef, el, endIdsOf, exportWebRoot, linkRef, SAME_GADGET_RULE, sameGadgetChain, startExportRig, type ExportRigOptions } from '../testing/export-rig.js';
import { ruleDigestForTest } from '../testing/hidden-types-fixtures.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const json = { 'content-type': 'application/json' };
const view = { entities: [el('widget', 'W-1'), el('widget', 'W-2')] };

interface Setup {
  readonly unavailable?: Exclude<EvidenceUnavailableReason, 'not-in-this-edition'>;
  readonly store?: EvidencePackStore;
  readonly auditFails?: boolean;
  readonly noAudit?: boolean;
  readonly rig?: ExportRigOptions;
}

const refusingWhen = (denied: () => boolean): PolicyProvider => ({ ...communitySeams().policy, authorizeSource: () => Promise.resolve(denied() ? { allowed: false, reason: 'no' } : { allowed: true }) });

async function started(setup: Setup = {}) {
  const store = setup.store ?? createStubEvidencePackStore();
  const audits: { readonly event: AuditEvent; readonly options: AuditWriteOptions | undefined }[] = [];
  const audit: AuditSink = {
    record: (event, options) => {
      if (setup.auditFails === true) return Promise.reject(new Error('the writer is down'));
      audits.push({ event, options });
      return Promise.resolve();
    },
  };
  const extension: ProfileExtension = {
    name: 'evidence',
    routeGroups: [{ routes: [createCaptureRoute({ current: () => (setup.unavailable === undefined ? { ready: true, store, signer: testSigner } : { ready: false, reason: setup.unavailable }), audit: () => (setup.noAudit === true ? undefined : audit) })] }],
  };
  const rig = await startExportRig({ extension, ...setup.rig });
  let sequence = 0;
  const capture = (id: string, body: unknown = view, key: string | null = `capture-key-${String((sequence += 1)).padStart(8, '0')}-abc`) =>
    rig.app.inject({ method: 'POST', url: `/v1/investigations/${id}/evidence-packs`, headers: { ...json, ...(key === null ? {} : { 'idempotency-key': key }) }, payload: JSON.stringify(body) });
  return { rig, store, audits, capture };
}

const errorOf = (response: { json(): unknown }) => (response.json() as { error: { code: string; details?: { reason?: string } } }).error;

describe('POST /v1/investigations/{id}/evidence-packs, the refusals', () => {
  it('answers EVIDENCE_UNAVAILABLE with the reason and reads nothing, for each reason a store is not ready', async () => {
    for (const reason of ['not-configured', 'key-not-configured', 'store-not-configured'] as const) {
      const { rig, capture } = await started({ unavailable: reason });
      const investigation = await rig.open();
      const before = rig.executor.calls.length;
      const response = await capture(investigation.id);
      expect(response.statusCode).toBe(503);
      expect(errorOf(response)).toMatchObject({ code: 'EVIDENCE_UNAVAILABLE', details: { reason } });
      expect(rig.executor.calls.length).toBe(before);
      await rig.stop();
    }
  });

  it('answers the one refusal of a build that has no evidence code, without reading, and registers the path once', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const response = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { ...json, 'idempotency-key': 'capture-key-00000001-abc' }, payload: JSON.stringify(view) });
    expect(response.statusCode).toBe(503);
    expect(errorOf(response)).toMatchObject({ code: 'EVIDENCE_UNAVAILABLE', details: { reason: 'not-in-this-edition' } });
    expect(rig.app.printRoutes({ commonPrefix: false })).toContain('evidence-packs');
    await rig.stop();
  });

  it('answers the one refusal of a build with no evidence code for both lists, after checking the query, reading nothing', async () => {
    const rig = await startExportRig();
    const investigation = await rig.open();
    const before = rig.executor.calls.length;
    for (const url of ['/v1/evidence-packs', `/v1/investigations/${investigation.id}/evidence-packs`]) {
      const refused = await rig.app.inject({ url });
      expect(refused.statusCode).toBe(503);
      expect(errorOf(refused)).toMatchObject({ code: 'EVIDENCE_UNAVAILABLE', details: { reason: 'not-in-this-edition' } });
      expect((await rig.app.inject({ url: `${url}?limit=0` })).statusCode).toBe(400);
      expect((await rig.app.inject({ url: `${url}?limit=101` })).statusCode).toBe(422);
      expect((await rig.app.inject({ url: `${url}?other=1` })).statusCode).toBe(400);
    }
    expect(rig.executor.calls.length).toBe(before);
    await rig.stop();
  });

  it('refuses a person who may not read the source any more, with no read and no pack stored', async () => {
    let denied = false;
    const { rig, store, capture } = await started({ rig: { policy: refusingWhen(() => denied), gatePolicy: refusingWhen(() => false) } });
    const investigation = await rig.open();
    denied = true;
    const before = rig.executor.calls.length;
    const response = await capture(investigation.id);
    expect(response.statusCode).toBe(404);
    expect(rig.executor.calls.length).toBe(before);
    expect((await store.list({ limit: 10 })).packs).toEqual([]);
    await rig.stop();
  });

  it('refuses at the gate a person it will not read for, whatever the check in front allows, with no pack stored', async () => {
    let denied = false;
    const { rig, store, capture } = await started({ rig: { gatePolicy: refusingWhen(() => denied) } });
    const investigation = await rig.open();
    denied = true;
    const before = rig.executor.calls.length;
    const response = await capture(investigation.id);
    expect(response.statusCode).toBe(404);
    expect(rig.executor.calls.length).toBe(before);
    expect((await store.list({ limit: 10 })).packs).toEqual([]);
    await rig.stop();
  });

  it('refuses a person with no grant on the source under the role policy, with no read and no pack stored', async () => {
    let grants = [{ sourceId: 'demo', viewSensitive: false }];
    const person = () => Promise.resolve({ ...LOCAL_IDENTITY.principal, role: 'investigator' as const, grantsVersion: 0, grants });
    const { rig, store, capture } = await started({ rig: { policy: createRolePolicy(), principals: { resolve: person } } });
    const investigation = await rig.open();
    grants = [];
    const before = rig.executor.calls.length;
    const response = await capture(investigation.id);
    expect(response.statusCode).toBe(404);
    expect(rig.executor.calls.length).toBe(before);
    expect((await store.list({ limit: 10 })).packs).toEqual([]);
    await rig.stop();
  });

  it('refuses a missing or malformed key, a body that is not valid and a viewer, and stores nothing', async () => {
    const { rig, store, capture } = await started();
    const investigation = await rig.open();
    expect((await capture(investigation.id, view, null)).statusCode).toBe(400);
    expect((await capture(investigation.id, view, 'short')).statusCode).toBe(400);
    expect((await capture(investigation.id, { entities: 'x' })).statusCode).toBe(400);
    expect((await capture(investigation.id, { ...view, extra: true })).statusCode).toBe(400);
    expect((await store.list({ limit: 10 })).packs).toEqual([]);
    await rig.stop();
    const viewer = await started({ rig: { principal: () => ({ role: 'viewer' }) } });
    const own = await viewer.rig.open();
    expect((await viewer.capture(own.id)).statusCode).toBe(403);
    await viewer.rig.stop();
  });

  it.each([[false], [true]])('answers a viewer as before and writes one denied event for each request, the same key included, also when that write fails (%s)', async (down) => {
    let role: 'investigator' | 'viewer' = 'viewer';
    const { rig, store, audits, capture } = await started({
      rig: {
        principal: () => ({ role }),
        failAudit: (action) => down && action === 'evidence.pack.create',
      },
    });
    role = 'investigator';
    const investigation = await rig.open();
    const captured = await capture(investigation.id, view, 'capture-key-demoted-0001-abc');
    expect(captured.statusCode).toBe(201);
    role = 'viewer';
    const answers = [
      await capture(investigation.id, view, 'capture-key-viewer-00001-abc'),
      await capture(investigation.id, view, 'capture-key-viewer-00001-abc'),
      await capture(investigation.id, view, 'capture-key-demoted-0001-abc'),
    ];
    for (const answer of answers) {
      expect(answer.statusCode).toBe(403);
      expect(errorOf(answer).code).toBe('ACCESS_DENIED');
    }
    expect((await store.list({ limit: 10 })).packs).toHaveLength(1);
    expect(audits.map(({ event }) => event.result)).toEqual(['success']);
    if (!down) {
      const denied = { action: 'evidence.pack.create', result: 'denied', sourceId: 'demo', resourceType: 'investigation', resourceRef: investigation.id, detail: { evidencePackAccess: { cause: 'role' } } };
      await vi.waitFor(() => expect(rig.events.filter((event) => event.action === 'evidence.pack.create')).toHaveLength(3));
      for (const event of rig.events.filter((entry) => entry.action === 'evidence.pack.create')) expect(event).toMatchObject(denied);
      // the check that records the role refusal of a repeat is its one writer
      expect(rig.events.filter((event) => event.action === 'request.replay')).toEqual([]);
      // the row of the refused call keeps what its event named: the application's own id of the investigation, the action and the cause, and nothing of the view that was sent
      const kept = rig.store.exports.keys.find((entry) => entry.key === 'capture-key-viewer-00001-abc');
      expect(kept?.denied).toEqual({ action: 'evidence.pack.create', resourceType: 'investigation', resourceRef: investigation.id, detail: { evidencePackAccess: { cause: 'role' } } });
      expect(JSON.stringify(kept?.denied)).not.toContain('W-1');
    }
    await rig.stop();
  });

  it('records nothing denied for a repeat refused because packs are switched off since, which is no matter of the person\'s access', async () => {
    let off = false;
    const { rig, capture } = await started({
      get unavailable() {
        return off ? ('not-configured' as const) : undefined;
      },
    });
    const investigation = await rig.open();
    expect((await capture(investigation.id, view, 'capture-key-switched-0001-abc')).statusCode).toBe(201);
    off = true;
    expect(errorOf(await capture(investigation.id, view, 'capture-key-switched-0001-abc')).code).toBe('ACCESS_DENIED');
    expect(rig.events.filter((event) => event.result === 'denied')).toEqual([]);
    await rig.stop();
  });

  it('answers NOT_FOUND for an investigation that is not the caller\'s, and reads nothing', async () => {
    const { rig, capture } = await started();
    const before = rig.executor.calls.length;
    const response = await capture('00000000-0000-4000-8000-000000000000');
    expect(response.statusCode).toBe(404);
    expect(rig.executor.calls.length).toBe(before);
    await rig.stop();
  });

  it('answers a deleted investigation as it answers an unknown one, and reads nothing', async () => {
    const { rig, capture } = await started();
    const investigation = await rig.open();
    const removed = await rig.app.inject({ method: 'DELETE', url: `/v1/investigations/${investigation.id}`, headers: { 'if-match': `"${investigation.version}"` } });
    expect(removed.statusCode).toBeLessThan(300);
    const before = rig.executor.calls.length;
    const unknown = await capture('00000000-0000-4000-8000-000000000000');
    const deleted = await capture(investigation.id);
    expect(deleted.statusCode).toBe(404);
    expect(errorOf(deleted).code).toBe(errorOf(unknown).code);
    expect(rig.executor.calls.length).toBe(before);
    await rig.stop();
  });

  it('refuses a view over a limit as pack-too-large with the limits and reads nothing', async () => {
    const { rig, store, capture } = await started();
    const investigation = await rig.open();
    const before = rig.executor.calls.length;
    const response = await capture(investigation.id, { entities: Array.from({ length: 301 }, (_unused, i) => el('widget', `W-${i}`)) });
    expect(response.statusCode).toBe(400);
    expect(errorOf(response)).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'pack-too-large', maxEntities: 300, maxRelationships: 300, maxAggregates: 100, exceeded: 'entities' } });
    expect(rig.executor.calls.length).toBe(before);
    expect((await store.list({ limit: 10 })).packs).toEqual([]);
    await rig.stop();
  });

  it('refuses a view whose item no longer resolves as export-view-changed, and stores nothing', async () => {
    const { rig, store, audits, capture } = await started();
    const investigation = await rig.open();
    const response = await capture(investigation.id, { entities: [el('widget', 'W-1'), el('widget', 'W-404')] });
    expect(response.statusCode).toBe(400);
    expect(errorOf(response)).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-view-changed' } });
    expect((await store.list({ limit: 10 })).packs).toEqual([]);
    expect(audits).toEqual([]);
    await rig.stop();
  });

  it('refuses a view with an item the person may not export as export-view-changed', async () => {
    const { rig, store, capture } = await started({ rig: { unexportableNode: 'W-2' } });
    const investigation = await rig.open();
    const response = await capture(investigation.id);
    expect(errorOf(response)).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'export-view-changed' } });
    expect((await store.list({ limit: 10 })).packs).toEqual([]);
    await rig.stop();
  });

  it('answers AUDIT_UNAVAILABLE and keeps no pack when the audit event cannot be written, or when there is no writer', async () => {
    for (const setup of [{ auditFails: true }, { noAudit: true }] as const) {
      const { rig, store, capture } = await started(setup);
      const investigation = await rig.open();
      const response = await capture(investigation.id);
      expect(response.statusCode).toBe(503);
      expect(errorOf(response).code).toBe('AUDIT_UNAVAILABLE');
      expect((await store.list({ limit: 10 })).packs).toEqual([]);
      await rig.stop();
    }
  });

  it('answers a duplicate id as CONFLICT, and an invalid record, an integrity failure and an I/O failure as INTERNAL_ERROR with no detail', async () => {
    const real = createStubEvidencePackStore();
    for (const [failure, status, code] of [[new EvidencePackError('duplicate'), 409, 'CONFLICT'], [new EvidencePackError('invalid-input'), 500, 'INTERNAL_ERROR'], [new EvidencePackError('integrity'), 500, 'INTERNAL_ERROR'], [Object.assign(new Error('EIO /secret/path/key.pem'), { code: 'EIO' }), 500, 'INTERNAL_ERROR']] as const) {
      const { rig, capture } = await started({ store: { ...real, append: () => Promise.reject(failure) } });
      const investigation = await rig.open();
      const response = await capture(investigation.id);
      expect(response.statusCode).toBe(status);
      expect(errorOf(response).code).toBe(code);
      expect(response.body).not.toContain('secret');
      expect(response.body).not.toContain('key.pem');
      await rig.stop();
    }
  });
});

describe('POST /v1/investigations/{id}/evidence-packs', () => {
  it('states the version of a signed-in person\'s decision on the source in the manifest of the pack it stores, which is served back', async () => {
    const { rig, store, capture } = await started({ rig: { grantsVersion: () => 4 } });
    const investigation = await rig.open();
    const created = evidencePackCreatedSchema.parse((await capture(investigation.id)).json());
    const bytes = (await store.read(created.packId))?.bytes ?? new Uint8Array();
    const manifest = JSON.parse(Buffer.from(readPack(bytes).files.find((file) => file.name === 'manifest.json')?.bytes ?? '').toString('utf8')) as unknown;
    expect(manifest).toMatchObject({ formatVersion: 2, policy: { version: 'investigator.g4.s0.m0' } });
    expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true });
    await rig.stop();
  });

  it('stores one signed pack, answers its id, hash, size and time, and writes one audit event of counts and hashes', async () => {
    const { rig, store, audits, capture } = await started();
    const investigation = await rig.open();
    const response = await capture(investigation.id);
    expect(response.statusCode).toBe(201);
    const created = evidencePackCreatedSchema.parse(response.json());
    const stored = await store.read(created.packId);
    expect(stored?.record).toMatchObject({ investigationId: investigation.id, sourceId: 'demo', sha256: created.sha256, sizeBytes: created.sizeBytes, createdAtUtc: created.createdAtUtc });
    const bytes = stored?.bytes ?? new Uint8Array();
    expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true });
    const manifest = JSON.parse(Buffer.from(readPack(bytes).files.find((file) => file.name === 'manifest.json')?.bytes ?? '').toString('utf8')) as { counts: { nodes: number; edges: number }; policy: { redactionProfile: string; principalRef: string }; sourceReadContext: { database: string }; investigationId: string };
    expect(manifest).toMatchObject({ investigationId: investigation.id, counts: { nodes: 2, edges: 0 }, policy: { redactionProfile: 'investigator' } });
    expect(manifest.policy.principalRef).toMatch(/^[0-9a-f]{64}$/);
    expect(manifest.sourceReadContext.database.length).toBeGreaterThan(0);
    expect(audits).toHaveLength(1);
    expect(audits[0]?.event).toMatchObject({ action: 'evidence.pack.create', result: 'success', sourceId: 'demo', resourceType: 'investigation', resourceRef: investigation.id, detail: { evidencePack: { packId: created.packId, sha256: created.sha256, nodes: 2, edges: 0, sizeBytes: created.sizeBytes } } });
    expect(JSON.stringify(audits[0]?.event)).not.toContain('Ana Silva');
    await rig.stop();
  });

  it('stores the evidence line of a stored edge with its two references in the mapping\'s order, and the manifest counts equal the lines of the files', async () => {
    const { rig, store, capture } = await started({ rig: { linkMapping: { evidence: ['firstRecord', 'secondRecord'] }, links: ['L-1'], linkProps: () => ({ firstRecord: 'rec-1', secondRecord: 'rec-2' }) } });
    const investigation = await rig.open();
    const response = await capture(investigation.id, { entities: [el('widget', 'W-1')], edges: [linkRef('L-1')] });
    expect(response.statusCode).toBe(201);
    const created = evidencePackCreatedSchema.parse(response.json());
    const bytes = (await store.read(created.packId))?.bytes ?? new Uint8Array();
    expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true });
    const files = new Map(readPack(bytes).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
    const lines = (files.get('evidence.jsonl') ?? '').trim().split('\n').map((line) => JSON.parse(line) as unknown);
    expect(lines).toEqual([{ edgeRef: linkRef('L-1'), evidenceRefs: ['rec-1', 'rec-2'] }]);
    const manifest = JSON.parse(files.get('manifest.json') ?? '{}') as { counts: { nodes: number; edges: number; evidenceRefs: number } };
    expect(manifest.counts).toEqual({ nodes: (files.get('elements.jsonl') ?? '').split('\n').filter((line) => line.includes('"kind":"node"')).length, edges: 1, evidenceRefs: 2 });
    await rig.stop();
  });

  it('writes the state the evidence read reports for each stored edge: no record is absent and listed, only unreadable values name their properties and are not listed', async () => {
    const props: Record<string, Record<string, unknown>> = { 'L-none': {}, 'L-two': { firstRecord: 'rec-1', secondRecord: 'rec-2' }, 'L-unreadable': { firstRecord: ['a'] }, 'L-mixed': { firstRecord: 'rec-1', secondRecord: ['a'] } };
    const { rig, store, capture } = await started({ rig: { linkMapping: { evidence: ['firstRecord', 'secondRecord'] }, links: Object.keys(props), linkProps: (id) => props[id] ?? {} } });
    const investigation = await rig.open();
    const response = await capture(investigation.id, { entities: [el('widget', 'W-1')], edges: Object.keys(props).map(linkRef) });
    expect(response.statusCode).toBe(201);
    const bytes = (await store.read(evidencePackCreatedSchema.parse(response.json()).packId))?.bytes ?? new Uint8Array();
    expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true });
    const files = new Map(readPack(bytes).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
    const lines = (files.get('evidence.jsonl') ?? '').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(lines).toEqual([
      { edgeRef: linkRef('L-none'), evidenceRefs: [], unavailable: { code: 'EVIDENCE_NOT_AVAILABLE' } },
      { edgeRef: linkRef('L-two'), evidenceRefs: ['rec-1', 'rec-2'] },
      { edgeRef: linkRef('L-unreadable'), evidenceRefs: [], unreadableProperties: ['firstRecord'] },
      { edgeRef: linkRef('L-mixed'), evidenceRefs: ['rec-1'], unreadableProperties: ['secondRecord'] },
    ]);
    const manifest = JSON.parse(files.get('manifest.json') ?? '{}') as { completeness: { unavailableEvidenceRefs: string[] }; counts: { evidenceRefs: number } };
    expect(manifest.completeness.unavailableEvidenceRefs).toEqual([edgeRefSegmentOf(linkRef('L-none'))]);
    expect(manifest.counts.evidenceRefs).toBe(3);
    await rig.stop();
  });

  describe('a capture cut short', () => {
    const chains = (call: { readonly rowLimit: number }, count: number) => ({ status: 'rows' as const, rows: Array.from({ length: Math.min(count, call.rowLimit) }, (_unused, index) => sameGadgetChain('W-1', 'W-2', `GT-${index}`)) });
    const capturedWith = async (supports: number) => {
      const { rig, store, capture } = await started({ rig: { derived: [SAME_GADGET_RULE], answer: (call) => (call.templateId === DERIVED_EDGE_SUPPORT_ID ? chains(call, supports) : undefined) } });
      const investigation = await rig.open();
      const response = await capture(investigation.id, { entities: [el('widget', 'W-1'), el('widget', 'W-2')], derived: [derivedRef('same-gadget', 'W-1', 'W-2')] });
      expect(response.statusCode).toBe(201);
      const bytes = (await store.read(evidencePackCreatedSchema.parse(response.json()).packId))?.bytes ?? new Uint8Array();
      expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true });
      const files = new Map(readPack(bytes).files.map((file) => [file.name, Buffer.from(file.bytes).toString('utf8')]));
      await rig.stop();
      return {
        manifest: JSON.parse(files.get('manifest.json') ?? '{}') as { completeness: { partial: boolean; partialQueryLines?: number[]; notRetrieved?: unknown } },
        queries: (files.get('queries.jsonl') ?? '').trim().split('\n').map((line) => JSON.parse(line) as { templateId: string; partial: boolean }),
      };
    };

    it('marks the capture partial and names the query lines when a read of the supports of a derived edge reaches its cap while the edge still resolves', async () => {
      const { manifest, queries } = await capturedWith(Number.MAX_SAFE_INTEGER);
      const cut = queries.flatMap((query, index) => (query.partial ? [index + 1] : []));
      expect(queries.filter((query) => query.partial).map((query) => query.templateId)).toEqual([DERIVED_EDGE_SUPPORT_ID]);
      expect(manifest.completeness.partial).toBe(true);
      expect(manifest.completeness.partialQueryLines).toEqual(cut);
      expect(manifest.completeness.notRetrieved).toBeDefined();
    });

    it('does not mark the capture partial when the same read fits its cap', async () => {
      const { manifest, queries } = await capturedWith(1);
      expect(queries.some((query) => query.partial)).toBe(false);
      expect(manifest.completeness.partial).toBe(false);
      expect(manifest.completeness).not.toHaveProperty('partialQueryLines');
      expect(manifest.completeness.notRetrieved).toBeDefined();
    });
  });

  describe('the picture of the view', () => {
    const chunk = (type: string, data: Uint8Array = new Uint8Array()): Uint8Array => {
      const out = new Uint8Array(12 + data.length);
      const view = new DataView(out.buffer);
      view.setUint32(0, data.length);
      out.set(new TextEncoder().encode(type), 4);
      out.set(data, 8);
      view.setUint32(8 + data.length, crc32(out.subarray(4, 8 + data.length)) >>> 0);
      return out;
    };
    const header = new Uint8Array(13);
    new DataView(header.buffer).setUint32(0, 4);
    new DataView(header.buffer).setUint32(4, 4);
    header.set([8, 6, 0, 0, 0], 8);
    const png = (...middle: Uint8Array[]): Uint8Array => Buffer.concat([Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a), chunk('IHDR', header), ...middle, chunk('IDAT', Uint8Array.of(1, 2, 3)), chunk('IEND')]);
    const base64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64');
    const packOf = async (store: EvidencePackStore, response: { json(): unknown }) => {
      const bytes = (await store.read(evidencePackCreatedSchema.parse(response.json()).packId))?.bytes ?? new Uint8Array();
      expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true });
      return { bytes, files: new Map(readPack(bytes).files.map((file) => [file.name, file.bytes])) };
    };

    it('stores the checked PNG as view.png, listed in the checksums and the objects, with no absence said', async () => {
      const { rig, store, capture } = await started();
      const investigation = await rig.open();
      const picture = png();
      const response = await capture(investigation.id, { ...view, viewImage: base64(picture) });
      expect(response.statusCode).toBe(201);
      const { bytes, files } = await packOf(store, response);
      expect(Buffer.from(files.get('view.png') ?? []).equals(Buffer.from(picture))).toBe(true);
      const manifest = JSON.parse(Buffer.from(files.get('manifest.json') ?? []).toString('utf8')) as { objects: { path: string }[]; absent?: unknown };
      expect(manifest.objects.map((object) => object.path)).toContain('view.png');
      expect(manifest.absent).toBeUndefined();
      expect(Buffer.from(files.get('SHA256SUMS') ?? []).toString('utf8')).toContain('  view.png');
      expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true, report: { imagePresent: true } });
      await rig.stop();
    });

    it.each([[{}], [{ mask: false }]])('leaves out the picture of a request (%j) that the policy masks and that did not ask for the mask, as it was drawn without it', async (asked) => {
      const { rig, store, capture } = await started({ rig: { policy: maskingPolicy() } });
      const investigation = await rig.open();
      const response = await capture(investigation.id, { ...view, ...asked, viewImage: base64(png()) });
      expect(response.statusCode, response.body).toBe(201);
      const { files } = await packOf(store, response);
      expect(files.has('view.png')).toBe(false);
      expect(JSON.parse(Buffer.from(files.get('manifest.json') ?? []).toString('utf8'))).toMatchObject({ absent: [{ path: 'view.png', reason: 'not-drawn' }] });
      await rig.stop();
    });

    it('still refuses a bad picture of a request the policy masks, whether or not it asked for the mask', async () => {
      const { rig, capture } = await started({ rig: { policy: maskingPolicy() } });
      const investigation = await rig.open();
      for (const asked of [{}, { mask: true }]) {
        const response = await capture(investigation.id, { ...view, ...asked, viewImage: base64(new TextEncoder().encode('GIF89a, not a picture')) });
        expect(errorOf(response)).toMatchObject({ code: 'INVALID_REQUEST', details: { reason: 'view-image-refused' } });
      }
      await rig.stop();
    });

    it.each([
      ['leaves out the picture of a view with an aggregate, whose count the canvas draws, for a person a type is hidden from', ['secret'], [aggregateRef('W-1')], false],
      ['leaves out the picture of any view for a person a type is hidden from, as the canvas draws counts beside entities too', ['secret'], [], false],
      ['keeps the picture of a view with an aggregate where nothing is hidden', [], [aggregateRef('W-1')], true],
    ])('%s', async (_name, hidden, aggregates, kept) => {
      const policy: PolicyProvider = {
        authorizeSource: () => Promise.resolve({ allowed: true }),
        decidePerson: () => Promise.resolve({ ...communityDecision(), policyVersion: 'investigator.g1' }),
        decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: hidden, sensitiveGrant: false, policyVersion: 'investigator.g1.s0.m0' }),
      };
      const answer: ExportRigOptions['answer'] = (call) => {
        const [from = '', to = ''] = endIdsOf(call);
        if (call.templateId === AGGREGATE_SAMPLE_ID) return { status: 'rows', rows: [aggregateSampleRow(from, to)] };
        const at = { $type: 'dateTime', value: '2026-10-03T12:00:00Z' };
        return call.templateId === AGGREGATE_SUMMARY_ID ? { status: 'rows', rows: [{ members: 4, first: at, last: at }] } : undefined;
      };
      const { rig, store, capture } = await started({ rig: { policy, answer, declaredTypesOf: () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']), ruleDigestOf: ruleDigestForTest }) } });
      const investigation = await rig.open();
      const response = await capture(investigation.id, { ...view, aggregates, viewImage: base64(png()) });
      expect(response.statusCode, response.body).toBe(201);
      const { bytes, files } = await packOf(store, response);
      expect(files.has('view.png')).toBe(kept);
      // a picture left out is stated by the manifest, so the offline check passes the pack and reports no damage
      expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true, report: { imagePresent: kept } });
      await rig.stop();
    });

    it('keeps the picture of a request the policy masks that asked for the mask', async () => {
      const { rig, store, capture } = await started({ rig: { policy: maskingPolicy() } });
      const investigation = await rig.open();
      const response = await capture(investigation.id, { ...view, mask: true, viewImage: base64(png()) });
      expect((await packOf(store, response)).files.has('view.png')).toBe(true);
      await rig.stop();
    });

    /** A person who may reveal, whose grants may move as soon as the next decision on the source has been answered. */
    const revealing = (personMasked: boolean) => {
      let version = 1;
      let moving = false;
      const person = () => ({ ...communityDecision(), maskSensitive: personMasked, policyVersion: `investigator.g${String(version)}` });
      const policy: PolicyProvider = {
        authorizeSource: () => Promise.resolve({ allowed: true }),
        decidePerson: () => Promise.resolve(person()),
        decideSource: () => {
          const answer = { ...person(), maskSensitive: true, sensitiveGrant: true, mayReveal: true, policyVersion: `investigator.g${String(version)}.s1.m1` };
          if (moving) {
            moving = false;
            version += 1;
          }
          return Promise.resolve(answer);
        },
      };
      return { policy, moveAfterTheNextDecision: () => void (moving = true) };
    };

    const manifestOf = (files: ReadonlyMap<string, Uint8Array>): unknown => JSON.parse(Buffer.from(files.get('manifest.json') ?? []).toString('utf8'));

    it('says masked and keeps no picture when the reveal stops holding before the capture is planned', async () => {
      const { policy, moveAfterTheNextDecision } = revealing(true);
      const { rig, store, capture } = await started({ rig: { policy, gatePolicy: policy } });
      const investigation = await rig.open();
      // the masking floor records the reveal under this version, and the capture is planned under the next
      moveAfterTheNextDecision();
      const response = await capture(investigation.id, { ...view, mask: false, viewImage: base64(png()) });
      expect(response.statusCode, response.body).toBe(201);
      const { files } = await packOf(store, response);
      expect(files.has('view.png')).toBe(false);
      expect(manifestOf(files)).toMatchObject({ policy: { redactionProfile: 'investigator-masked' }, absent: [{ path: 'view.png', reason: 'not-drawn' }] });
      await rig.stop();
    });

    it('says plain and keeps the picture while the reveal holds', async () => {
      const { policy } = revealing(true);
      const { rig, store, capture } = await started({ rig: { policy, gatePolicy: policy } });
      const investigation = await rig.open();
      const response = await capture(investigation.id, { ...view, mask: false, viewImage: base64(png()) });
      expect(response.statusCode, response.body).toBe(201);
      const { files } = await packOf(store, response);
      expect(files.has('view.png')).toBe(true);
      expect(manifestOf(files)).not.toMatchObject({ policy: { redactionProfile: 'investigator-masked' } });
      await rig.stop();
    });

    it.each([[{}], [{ mask: false }]])('says masked and keeps no picture of a request (%j) the source masks and the masking floor does not', async (asked) => {
      const masking = maskingPolicy();
      const policy: PolicyProvider = { ...masking, decidePerson: maskingPolicy(() => false).decidePerson };
      const { rig, store, capture } = await started({ rig: { policy, gatePolicy: policy } });
      const investigation = await rig.open();
      const response = await capture(investigation.id, { ...view, ...asked, viewImage: base64(png()) });
      expect(response.statusCode, response.body).toBe(201);
      const { files } = await packOf(store, response);
      expect(files.has('view.png')).toBe(false);
      expect(manifestOf(files)).toMatchObject({ policy: { redactionProfile: 'investigator-masked' } });
      await rig.stop();
    });

    it('stores a pack with no view.png and a manifest that says the picture is absent when the capture has none', async () => {
      const { rig, store, capture } = await started();
      const investigation = await rig.open();
      const response = await capture(investigation.id, view);
      expect(response.statusCode).toBe(201);
      const { bytes, files } = await packOf(store, response);
      expect(files.has('view.png')).toBe(false);
      expect(JSON.parse(Buffer.from(files.get('manifest.json') ?? []).toString('utf8'))).toMatchObject({ absent: [{ path: 'view.png', reason: 'not-drawn' }] });
      expect(verifyPack(bytes, testPublicKeyPem)).toMatchObject({ ok: true, report: { imagePresent: false } });
      await rig.stop();
    });

    it.each([
      ['text that is not canonical base64 (the padding is missing)', base64(png()).replace(/=+$/, '').slice(0, -1), 'view-image-refused'],
      ['base64 text of bytes that are not a PNG', base64(new TextEncoder().encode('GIF89a, not a picture')), 'view-image-refused'],
      ['a PNG that carries a text chunk', base64(png(chunk('tEXt', new TextEncoder().encode('note\0hidden')))), 'view-image-refused'],
      ['a PNG whose CRC is wrong', base64(Buffer.concat([png().subarray(0, 40), Uint8Array.of(0xff), png().subarray(41)])), 'view-image-refused'],
      ['a PNG one byte over the limit, whose base64 text still fits the longest text', base64(Buffer.concat([png().subarray(0, -12), chunk('IDAT', new Uint8Array(8_388_609 - png().length - 12 + 0)), chunk('IEND')]).subarray(0, 8_388_609 + 0)), 'view-image-refused'],
      ['an empty text', '', 'view-image-refused'],
      ['text with a line break', base64(png()).replace(/^(.{8})/, '$1\n'), 'view-image-refused'],
      ['text with a data prefix', `data:image/png;base64,${base64(png())}`, 'view-image-refused'],
      ['text with characters outside the alphabet', base64(png()).replace(/^(.{8})/, '$1-_'), 'view-image-refused'],
      ['a PNG with bytes after its end', base64(Buffer.concat([png(), Uint8Array.of(0)])), 'view-image-refused'],
    ])('refuses %s as INVALID_REQUEST, reads nothing, stores nothing and audits nothing', async (_name, viewImage, reason) => {
      const { rig, store, audits, capture } = await started();
      const investigation = await rig.open();
      const before = rig.executor.calls.length;
      const response = await capture(investigation.id, { ...view, viewImage });
      expect(response.statusCode).toBe(400);
      expect(errorOf(response)).toMatchObject({ code: 'INVALID_REQUEST', details: { reason } });
      if (viewImage !== '') expect(response.body).not.toContain(viewImage.slice(0, 40));
      expect(rig.executor.calls.length).toBe(before);
      expect((await store.list({ limit: 10 })).packs).toEqual([]);
      expect(audits).toEqual([]);
      await rig.stop();
    });

    it('keeps no file and no row when the audit writer fails after an accepted picture', async () => {
      const { rig, store, capture } = await started({ auditFails: true });
      const investigation = await rig.open();
      const response = await capture(investigation.id, { ...view, viewImage: base64(png()) });
      expect(errorOf(response)).toMatchObject({ code: 'AUDIT_UNAVAILABLE' });
      expect((await store.list({ limit: 10 })).packs).toEqual([]);
      await rig.stop();
    });

    it('keeps nothing of the picture when a refusal after its check stops the capture', async () => {
      const { rig, store, audits, capture } = await started();
      const investigation = await rig.open();
      const response = await capture(investigation.id, { entities: [el('widget', 'W-1'), el('widget', 'W-404')], viewImage: base64(png()) });
      expect(errorOf(response)).toMatchObject({ details: { reason: 'export-view-changed' } });
      expect((await store.list({ limit: 10 })).packs).toEqual([]);
      expect(audits).toEqual([]);
      await rig.stop();
    });

    it('takes the largest picture the limit allows through the route\'s own body limit, and refuses a body over it', async () => {
      const { rig, capture } = await started();
      const investigation = await rig.open();
      const largest = Buffer.concat([png().subarray(0, -12), chunk('IDAT', new Uint8Array(8_388_608 - png().length - 12)), chunk('IEND')]);
      expect(largest.length).toBeLessThanOrEqual(8_388_608);
      expect((await capture(investigation.id, { ...view, viewImage: base64(largest) })).statusCode).toBe(201);
      expect((await capture(investigation.id, { ...view, viewImage: 'A'.repeat(EVIDENCE_PACK_CAPTURE_BODY_LIMIT) })).statusCode).toBe(400);
      await rig.stop();
    });
  });

  it('records a masked capture, and the pack holds no unmasked name', async () => {
    const { rig, store, capture } = await started();
    const investigation = await rig.open();
    const created = evidencePackCreatedSchema.parse((await capture(investigation.id, { ...view, mask: true })).json());
    const bytes = (await store.read(created.packId))?.bytes ?? new Uint8Array();
    const files = readPack(bytes).files;
    expect(JSON.parse(Buffer.from(files.find((file) => file.name === 'manifest.json')?.bytes ?? '').toString('utf8'))).toMatchObject({ policy: { redactionProfile: 'investigator-masked' } });
    expect(Buffer.from(files.find((file) => file.name === 'elements.jsonl')?.bytes ?? '').toString('utf8')).not.toContain('Ana Silva');
    await rig.stop();
  });

  it.each([
    ['CONFLICT once the version changed', 409, 'CONFLICT'],
    ['ACCESS_DENIED once the person is a Viewer', 403, 'ACCESS_DENIED'],
  ])('answers %s to a replay of a capture, with no stored answer and no second pack', async (_name, status, code) => {
    const access: { version: number; role: 'investigator' | 'viewer' } = { version: 1, role: 'investigator' };
    const { rig, store, capture } = await started({ rig: { grantsVersion: () => access.version, principal: () => ({ role: access.role }) } });
    const investigation = await rig.open();
    expect((await capture(investigation.id, view, 'capture-key-change-0001')).statusCode).toBe(201);
    if (status === 409) access.version = 2;
    else access.role = 'viewer';
    const again = await capture(investigation.id, view, 'capture-key-change-0001');
    expect(again.statusCode).toBe(status);
    expect(errorOf(again).code).toBe(code);
    expect(again.headers['idempotent-replay']).toBeUndefined();
    expect((await store.list({ limit: 10 })).packs).toHaveLength(1);
    await rig.stop();
  });

  it('replays the first answer for the same key and body with one pack kept, and refuses the key with another body', async () => {
    const { rig, store, audits, capture } = await started();
    const investigation = await rig.open();
    const first = await capture(investigation.id, view, 'capture-key-replay-0001');
    const again = await capture(investigation.id, view, 'capture-key-replay-0001');
    expect(again.statusCode).toBe(201);
    expect(again.headers['idempotent-replay']).toBe('true');
    expect(again.json()).toEqual(first.json());
    expect((await store.list({ limit: 10 })).packs).toHaveLength(1);
    expect(audits).toHaveLength(1);
    const other = await capture(investigation.id, { entities: [el('widget', 'W-1')] }, 'capture-key-replay-0001');
    expect(other.statusCode).toBe(409);
    await rig.stop();
  });
});

describe('a capture of a source found no longer readable once the pack is built', () => {
  it.each([[false], [true]])('keeps no pack, answers ACCESS_DENIED and writes one denied event, also when that write fails (%s)', async (down) => {
    let denied = false;
    const store = createStubEvidencePackStore();
    const append = store.append.bind(store);
    store.append = (...call) => {
      denied = true;
      return append(...call);
    };
    const { rig, capture } = await started({ store, rig: { policy: refusingWhen(() => denied), gatePolicy: refusingWhen(() => false), failAudit: (action) => down && action === 'evidence.pack.create' } });
    const investigation = await rig.open();

    const response = await capture(investigation.id);

    expect(response.statusCode).toBe(403);
    expect(errorOf(response).code).toBe('ACCESS_DENIED');
    expect((await store.list({ limit: 10 })).packs).toEqual([]);
    if (!down) {
      await vi.waitFor(() => expect(rig.events.filter((event) => event.action === 'evidence.pack.create')).toHaveLength(1));
      expect(rig.events.find((event) => event.action === 'evidence.pack.create')).toMatchObject({ result: 'denied', sourceId: 'demo', resourceType: 'investigation', resourceRef: investigation.id, detail: { evidencePackAccess: { cause: 'grant' } } });
    }
    await rig.stop();
  });
});

describe('a capture replayed once the masking policy holds for the person', () => {
  it('never hands back the answer stored without it, and makes no second pack', async () => {
    const floor = { on: false };
    const { rig, store, capture } = await started({ rig: { policy: maskingPolicy(() => floor.on) } });
    const investigation = await rig.open();
    const asked = { ...view, mask: true };
    expect((await capture(investigation.id, asked, 'capture-key-floor-00001')).statusCode).toBe(201);
    expect((await capture(investigation.id, asked, 'capture-key-floor-00001')).headers['idempotent-replay']).toBe('true');
    floor.on = true;
    const again = await capture(investigation.id, asked, 'capture-key-floor-00001');
    expect({ status: again.statusCode, code: errorOf(again).code, replayed: again.headers['idempotent-replay'] }).toEqual({ status: 409, code: 'CONFLICT', replayed: undefined });
    expect((await store.list({ limit: 10 })).packs).toHaveLength(1);
    await rig.stop();
  });
});

describe('the capture handler on a cancel', () => {
  it('keeps no pack when the request is cancelled before the record is committed', async () => {
    const store = createStubEvidencePackStore();
    const route = createCaptureRoute({ current: () => ({ ready: true, store, signer: testSigner }), audit: () => ({ record: () => Promise.resolve() }) });
    const controller = new AbortController();
    const node = {
      ref: { sourceId: 'demo', entityType: 'widget', stableId: 'W-1' },
      display: { title: 'W-1', type: 'Widget' },
      properties: [],
      qualityFlags: [],
      provenanceRefs: [],
      authorization: { canInspect: true, canExport: true },
    };
    const request: ExtensionRequest = {
      principalId: 'p-1',
      principalRole: 'investigator',
      previewOn: true,
      traceId: 't-1',
      audit: { record: () => Promise.resolve() },
      body: { entities: [] },
      investigation: { id: 'inv-1', sourceId: 'demo' },
      signText: () => 'f'.repeat(64),
      signal: controller.signal,
      readCapture: () => {
        controller.abort();
        return Promise.resolve({ reading: { nodes: [node], edges: [], notRetrieved: { value: 0, quality: 'exact', scope: 'coverage' }, uncounted: 0 }, maskedFields: 0, masked: false, window: { from: '2026-12-10T10:00:00.000Z', to: '2026-12-10T10:00:01.000Z' }, database: 'db', serverVersion: 'unknown', bookmarks: [], reads: [] });
      },
    } as unknown as ExtensionRequest;
    await expect(route.handler(request)).rejects.toBeInstanceOf(Error);
    expect((await store.list({ limit: 10 })).packs).toEqual([]);
  });
});

describe('a repeated capture after its source was re-pointed', () => {
  it('is CONFLICT and gives nothing of the pack made from the other database', async () => {
    const store = memoryAppStore();
    const packs = createStubEvidencePackStore();
    const first = await started({ store: packs, rig: { store } });
    const investigation = await first.rig.open();
    const key = 'capture-key-before-the-re-point';
    expect((await first.capture(investigation.id, view, key)).statusCode).toBe(201);
    const second = await started({ store: packs, rig: { store, database: 'elsewhere' } });
    const repeat = await second.capture(investigation.id, view, key);
    expect([repeat.statusCode, errorOf(repeat).code], repeat.body).toEqual([409, 'CONFLICT']);
    expect(repeat.headers['idempotent-replay']).toBeUndefined();
    await first.rig.stop();
    await second.rig.stop();
  });
});
