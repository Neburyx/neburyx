import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { communityDecision, evidencePackSummarySchema, EvidencePackError, type AuditEvent, type AuditSink, type AuditWriteOptions, type EvidencePackRecord, type EvidencePackStore, type PolicyProvider, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute, createPackDownloadRoute, createPackReadRoute, readPack, runVerifyPackCommand, verifyPack } from '@neburyx/ee-evidence';
import { buildSigned, createStubEvidencePackStore, packInput, packNode, testPublicKeyPem, testSigner } from '@neburyx/ee-evidence/testing';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { el, exportWebRoot, startExportRig, type ExportRigOptions } from '../testing/export-rig.js';
import { maskingPolicy } from '../testing/masking-policy.js';
import { PROVED, sessionGuard, UNPROVED } from '../testing/session-guard.js';
import type { ExecuteOutcome } from '../gate/executor.js';
import { ruleDigestForTest } from '../testing/hidden-types-fixtures.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

type Route = 'summary' | 'download';
/** The route the shared refusal cases below are run against; every other test reads the summary. */
let routeUnderTest: Route = 'summary';
beforeEach(() => {
  routeUnderTest = 'summary';
});

const json = { 'content-type': 'application/json' };
const view = { entities: [el('widget', 'W-1'), el('widget', 'W-2')] };

interface Setup {
  /** What the store hands back for the stored pack instead of what it holds. */
  readonly record?: Partial<{ [K in keyof EvidencePackRecord]: EvidencePackRecord[K] | null }>;
  readonly bytes?: (stored: Uint8Array) => Uint8Array;
  readonly readFails?: Error;
  /** The record is gone when the file is read: the store finds nothing for the id the second time. */
  readonly recordGone?: boolean;
  /** The read of the file waits here, and says when it has begun. */
  readonly holdRead?: { readonly begun: () => void; readonly wait: Promise<void> };
  readonly rig?: ExportRigOptions;
  readonly warned?: string[];
  /** A picture of the view, sent with the capture. */
  readonly viewImage?: string;
}

async function started(setup: Setup = {}) {
  const inner = createStubEvidencePackStore();
  let fileReads = 0;
  const store: EvidencePackStore = {
    ...inner,
    readRecord: async (id) => {
      const found = await inner.readRecord(id);
      return found === undefined ? undefined : ({ ...found, ...setup.record } as EvidencePackRecord);
    },
    read: async (id) => {
      fileReads += 1;
      if (setup.readFails !== undefined) throw setup.readFails;
      if (setup.recordGone === true) return undefined;
      if (setup.holdRead !== undefined) {
        setup.holdRead.begun();
        await setup.holdRead.wait;
      }
      const found = await inner.read(id);
      return found === undefined ? undefined : { record: { ...found.record, ...setup.record } as EvidencePackRecord, bytes: setup.bytes === undefined ? found.bytes : setup.bytes(found.bytes) };
    },
  };
  /** What the writer does from the call that follows the capture on. */
  const writer: { fails: boolean; absent: boolean; hold: Promise<void> | undefined; capturing: boolean; entered: () => void } = { fails: false, absent: false, hold: undefined, capturing: true, entered: () => undefined };
  const successes: { readonly event: AuditEvent; readonly options: AuditWriteOptions | undefined }[] = [];
  const durable: AuditSink = {
    record: async (event, options) => {
      if (!writer.capturing) writer.entered();
      if (!writer.capturing && writer.hold !== undefined) await Promise.race([writer.hold, new Promise<never>((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('the write was aborted'))))]);
      if (!writer.capturing && writer.fails) throw new Error('the writer is down');
      successes.push({ event, options });
    },
  };
  const deps = {
    current: () => ({ ready: true as const, store, signer: testSigner }),
    durable: () => (!writer.capturing && writer.absent ? undefined : durable),
    logger: () => ({ warn: (_fields: Readonly<Record<string, unknown>>, message: string) => void setup.warned?.push(message) }),
  };
  const extension: ProfileExtension = {
    name: 'evidence',
    routeGroups: [{ routes: [createCaptureRoute({ current: deps.current, audit: () => durable }), createPackReadRoute(deps), createPackDownloadRoute(deps)] }],
  };
  const rig = await startExportRig({ extension, ...setup.rig });
  const investigation = await rig.open();
  const captured = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { ...json, 'idempotency-key': 'capture-key-00000001-abc' }, payload: JSON.stringify({ ...view, ...(setup.viewImage === undefined ? {} : { viewImage: setup.viewImage }) }) });
  expect(captured.statusCode, captured.body).toBe(201);
  const packId = (captured.json() as { packId: string }).packId;
  writer.capturing = false;
  successes.length = 0;
  const reads = () => rig.executor.calls.length;
  const summary = (id = packId) => rig.app.inject({ url: `/v1/evidence-packs/${id}` });
  const download = (id = packId) => rig.app.inject({ url: `/v1/evidence-packs/${id}/download` });
  const read = routeUnderTest === 'download' ? download : summary;
  const refusals = async () => {
    // the event is queued before the answer is sent, so it is there once the answer is: the wait is for the queue to hand it to the sink
    await vi.waitFor(() => expect(rig.events.some((event) => event.result !== 'success' && (event.action === 'evidence.pack.read' || event.action === 'evidence.pack.download'))).toBe(true));
    return rig.events.filter((event) => event.result !== 'success' && (event.action === 'evidence.pack.read' || event.action === 'evidence.pack.download'));
  };
  return { rig, store, packId, investigation, writer, successes, read, summary, download, reads, refusals, fileReads: () => fileReads };
}

const errorOf = (response: { json(): unknown }) => (response.json() as { error: { code: string; message: string; details?: { reason?: string } } }).error;

describe.each(['summary', 'download'] as const)('the %s route under the masking policy', (route) => {
  beforeEach(() => {
    routeUnderTest = route;
  });

  it('serves a pack captured under it, which is the masked one, and records that', async () => {
    const { rig, read } = await started({ rig: { policy: maskingPolicy() } });
    const response = await read();
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain('Ana Silva');
    if (route === 'summary') expect(response.body).toContain('"redactionProfile":"investigator-masked"');
    await rig.stop();
  });

  it('does not serve a pack captured without it', async () => {
    const floor = { on: false };
    const { rig, read, refusals } = await started({ rig: { policy: maskingPolicy(() => floor.on) } });
    floor.on = true;
    const response = await read();
    expect(response.statusCode).toBe(403);
    expect(errorOf(response).details).toMatchObject({ reason: 'pack-access-changed' });
    expect((await refusals())[0]).toMatchObject({ result: 'denied', detail: { evidencePackAccess: { cause: 'unmasked-record' } } });
    await rig.stop();
  });
});

describe.each(['summary', 'download'] as const)('the refusals of the %s route, with no source read', (route) => {
  beforeEach(() => {
    routeUnderTest = route;
  });

  it('answers the same NOT_FOUND for an unknown id, and queues one refusal with no pack in it', async () => {
    const { rig, read, refusals, fileReads, successes } = await started();
    const response = await read('does-not-exist');
    expect(response.statusCode).toBe(404);
    expect(errorOf(response).code).toBe('NOT_FOUND');
    expect(fileReads()).toBe(0);
    expect(successes).toEqual([]);
    const [event, ...rest] = await refusals();
    expect(rest).toEqual([]);
    expect(event).toMatchObject({ action: route === 'summary' ? 'evidence.pack.read' : 'evidence.pack.download', result: 'refused', detail: { evidencePackAccess: { cause: 'not-found' } } });
    expect(event).not.toHaveProperty('sourceId');
    expect(JSON.stringify(event)).not.toContain('does-not-exist');
    await rig.stop();
  });

  it('answers a pack of a deleted investigation as an unknown one, for each role', async () => {
    for (const role of ['investigator', 'administrator', 'viewer'] as const) {
      let current: 'investigator' | 'administrator' | 'viewer' = 'investigator';
      const { rig, investigation, packId, read, fileReads } = await started({ rig: { principal: () => ({ role: current }) } });
      current = role;
      const removed = await rig.app.inject({ method: 'DELETE', url: `/v1/investigations/${investigation.id}`, headers: { 'if-match': `"${investigation.version}"` } });
      expect(removed.statusCode).toBeLessThan(300);
      const unknown = await read('does-not-exist');
      const deleted = await read(packId);
      expect(deleted.statusCode).toBe(404);
      expect(errorOf(deleted)).toEqual({ ...errorOf(unknown), traceId: expect.any(String) });
      expect(fileReads()).toBe(0);
      await rig.stop();
    }
  });

  it('answers ACCESS_DENIED pack-access-changed for a lost grant, with the normalized body and the cause in the event only', async () => {
    let denied = false;
    const { rig, read, refusals, fileReads, successes, reads } = await started({ rig: { deny: () => denied } });
    expect((await read()).statusCode).toBe(200);
    denied = true;
    const sourceReads = reads();
    const response = await read();
    expect(reads()).toBe(sourceReads);
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: { code: 'ACCESS_DENIED', message: 'Your access changed since this pack was made, so it cannot be downloaded. Ask the person who runs this installation for access.', retryable: false, traceId: expect.any(String), details: { reason: 'pack-access-changed' } } });
    expect(response.body).not.toContain('grant');
    expect(fileReads()).toBe(1);
    expect(successes).toHaveLength(1);
    const events = await refusals();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ result: 'denied', sourceId: 'demo', detail: { evidencePackAccess: { cause: 'grant' } } });
    await rig.stop();
  });

  it('answers ACCESS_DENIED for a viewer, before any byte is read', async () => {
    let role: 'investigator' | 'viewer' = 'investigator';
    const { rig, read, refusals, fileReads } = await started({ rig: { principal: () => ({ role }) } });
    role = 'viewer';
    const response = await read();
    expect(response.statusCode).toBe(403);
    expect(errorOf(response).details).toEqual({ reason: 'pack-access-changed' });
    expect(fileReads()).toBe(0);
    expect((await refusals())[0]).toMatchObject({ result: 'denied', detail: { evidencePackAccess: { cause: 'role' } } });
    await rig.stop();
  });

  it('answers the same NOT_FOUND as an unknown id for another owner of the investigation, and reads no file and no source', async () => {
    let person = 'local';
    const { rig, read, refusals, fileReads, reads, packId } = await started({ rig: { principal: () => ({ id: person }) } });
    const before = reads();
    person = 'someone-else';
    const unknown = await read('does-not-exist');
    const response = await read();
    expect(response.statusCode).toBe(404);
    expect(errorOf(response)).toEqual({ ...errorOf(unknown), traceId: expect.any(String) });
    expect(fileReads()).toBe(0);
    expect(reads()).toBe(before);
    expect((await refusals())[0]).toMatchObject({ result: 'refused', detail: { evidencePackAccess: { cause: 'not-found' } } });
    expect(JSON.stringify(await refusals())).not.toContain(packId);
    await rig.stop();
  });

  it('refuses a record that names another source than its investigation, with no file read and no source read', async () => {
    const { rig, read, refusals, fileReads, reads } = await started({ record: { sourceId: 'another' } });
    const before = reads();
    const response = await read();
    expect(response.statusCode).toBe(404);
    expect(errorOf(response)).toEqual({ ...errorOf(await read('does-not-exist')), traceId: expect.any(String) });
    expect(fileReads()).toBe(0);
    expect(reads()).toBe(before);
    const [event] = await refusals();
    expect(event).toMatchObject({ result: 'refused', detail: { evidencePackAccess: { cause: 'not-found' } } });
    expect(event).not.toHaveProperty('sourceId');
    expect(event).not.toHaveProperty('resourceRef');
    await rig.stop();
  });

  it('answers the same NOT_FOUND when the record is gone between the lookup of the record and the read of the file, and sends nothing', async () => {
    const { rig, read, refusals, successes } = await started({ recordGone: true });
    const response = await read();
    expect(response.statusCode).toBe(404);
    expect(successes).toEqual([]);
    expect((await refusals())[0]).toMatchObject({ result: 'refused', detail: { evidencePackAccess: { cause: 'not-found' } } });
    await rig.stop();
  });

  it('answers ACCESS_DENIED when the policy version is not the one the pack was captured under', async () => {
    let version = 7;
    const { rig, read, refusals, fileReads } = await started({ rig: { grantsVersion: () => version } });
    expect((await read()).statusCode).toBe(200);
    version = 8;
    const response = await read();
    expect(response.statusCode).toBe(403);
    expect(errorOf(response).details).toEqual({ reason: 'pack-access-changed' });
    expect(fileReads()).toBe(1);
    expect((await refusals())[0]).toMatchObject({ result: 'denied', detail: { evidencePackAccess: { cause: 'policy-version' } } });
    await rig.stop();
  });

  it.each([
    ['a null identity', { sourceIdentityHash: null }],
    ['another identity', { sourceIdentityHash: 'e'.repeat(64) }],
  ])('answers ACCESS_DENIED pack-source-changed for %s, before any byte is read', async (_name, record) => {
    const { rig, read, refusals, fileReads } = await started({ record });
    const response = await read();
    expect(response.statusCode).toBe(403);
    expect(response.json()).toEqual({ error: { code: 'ACCESS_DENIED', message: 'The source of this pack has changed since it was made, so it cannot be downloaded. Make a new pack from the investigation.', retryable: false, traceId: expect.any(String), details: { reason: 'pack-source-changed' } } });
    expect(fileReads()).toBe(0);
    expect((await refusals())[0]).toMatchObject({ result: 'denied', detail: { evidencePackAccess: { cause: 'source-changed' } } });
    await rig.stop();
  });

  it.each([
    ['a null policy version', { policyVersion: null }, 'policy-version'],
    ['a null whole-file hash', { zipSha256: null }, 'legacy-record'],
  ])('answers ACCESS_DENIED pack-access-changed for a row with %s', async (_name, record, cause) => {
    const { rig, read, refusals, fileReads } = await started({ record });
    const response = await read();
    expect(response.statusCode).toBe(403);
    expect(errorOf(response).details).toEqual({ reason: 'pack-access-changed' });
    expect(fileReads()).toBe(0);
    expect((await refusals())[0]).toMatchObject({ result: 'denied', detail: { evidencePackAccess: { cause } } });
    await rig.stop();
  });

  it('answers EVIDENCE_PACK_DAMAGED with no details for a stored file that does not match, and queues an integrity refusal', async () => {
    const { rig, read, refusals, successes } = await started({ readFails: new EvidencePackError('integrity') });
    const response = await read();
    expect(response.statusCode).toBe(500);
    expect(response.json()).toEqual({ error: { code: 'EVIDENCE_PACK_DAMAGED', message: 'This evidence pack no longer matches what was stored, so it was not returned.', retryable: false, traceId: expect.any(String) } });
    expect(successes).toEqual([]);
    expect((await refusals())[0]).toMatchObject({ result: 'refused', detail: { evidencePackAccess: { cause: 'integrity' } } });
    await rig.stop();
  });

  it('answers EVIDENCE_PACK_DAMAGED for a changed zip the store did not catch, and sends no summary', async () => {
    const { rig, read, download } = await started({ bytes: (stored) => Buffer.concat([stored.slice(0, 200), Buffer.from([stored[200] === 1 ? 2 : 1]), stored.slice(201)]) });
    for (const response of [await read(), await download()]) {
      expect(response.statusCode).toBe(500);
      expect(errorOf(response).code).toBe('EVIDENCE_PACK_DAMAGED');
      expect(response.headers['content-disposition']).toBeUndefined();
    }
    await rig.stop();
  });

  it('answers AUDIT_UNAVAILABLE and sends no summary when the event cannot be stored, or there is no writer', async () => {
    for (const change of [{ fails: true }, { absent: true }] as const) {
      const { rig, read, download, writer } = await started();
      Object.assign(writer, change);
      for (const response of [await read(), await download()]) {
        expect(response.statusCode).toBe(503);
        expect(errorOf(response).code).toBe('AUDIT_UNAVAILABLE');
        expect(response.body).not.toContain('manifest');
        expect(response.headers['content-disposition']).toBeUndefined();
      }
      await rig.stop();
    }
  });

  it('answers an id that is reserved or unsafe, and a query, as INVALID_REQUEST', async () => {
    const { rig, packId } = await started();
    for (const url of ['/v1/evidence-packs/status/download', `/v1/evidence-packs/${packId}?x=1`, `/v1/evidence-packs/${packId}/download?x=1`, '/v1/evidence-packs/-x', '/v1/evidence-packs/a%20b']) {
      const response = await rig.app.inject({ url });
      expect(response.statusCode, url).toBe(400);
      expect(errorOf(response).code).toBe('INVALID_REQUEST');
    }
    await rig.stop();
  });
});

describe('a read of a pack that is served', () => {
  it.each(['summary', 'download'] as const)('answers the %s of a pack to a Viewer with a refusal, before any byte is read', async (route) => {
    routeUnderTest = route;
    let role: 'investigator' | 'viewer' = 'investigator';
    const { rig, read, fileReads } = await started({ rig: { principal: () => ({ role }) } });
    role = 'viewer';
    const response = await read();
    expect(response.statusCode).toBe(403);
    expect(errorOf(response).details).toEqual({ reason: 'pack-access-changed' });
    expect(fileReads()).toBe(0);
    await rig.stop();
  });

  it.each(['summary', 'download'] as const)('refuses the %s of a pack captured unmasked to a person the policy masks now', async (route) => {
    routeUnderTest = route;
    const floor = { on: false };
    const { rig, read } = await started({ rig: { policy: maskingPolicy(() => floor.on) } });
    floor.on = true;
    const response = await read();
    expect(response.statusCode).toBe(403);
    expect(errorOf(response).details).toMatchObject({ reason: 'pack-access-changed' });
    await rig.stop();
  });

  it('answers the summary with exactly its members, the private headers and the event stored before it', async () => {
    const { rig, packId, investigation, read, successes, reads, store } = await started();
    const before = reads();
    const response = await read();
    expect(response.statusCode).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    const body = evidencePackSummarySchema.parse(response.json());
    expect(body).toMatchObject({ status: 'stored', packId, investigationId: investigation.id, sourceId: 'demo', manifest: { counts: { nodes: 2, edges: 0, evidenceRefs: 0 }, completeness: { partial: false } } });
    const text = response.body;
    for (const forbidden of ['createdBy', 'principalRef', 'bookmarks', 'sourceReadContext', 'objects', '"version"']) expect(text).not.toContain(forbidden);
    expect(successes).toHaveLength(1);
    expect(successes[0]?.event).toMatchObject({ action: 'evidence.pack.read', result: 'success', sourceId: 'demo', detail: { evidencePackAccess: { packId, sha256: body.sha256, sizeBytes: body.sizeBytes } } });
    expect(reads()).toBe(before);
    const stored = await store.read(packId);
    expect(stored?.bytes.byteLength).toBe(body.sizeBytes);
    await rig.stop();
  });

  it('hands out the zip untouched, with the attachment headers, and it passes verify-pack', async () => {
    const { rig, packId, download, successes, store } = await started();
    const response = await download();
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('application/zip');
    expect(response.headers['content-disposition']).toBe(`attachment; filename="evidence-pack-${packId}.zip"`);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    const stored = await store.read(packId);
    expect(Buffer.from(response.rawPayload).equals(Buffer.from(stored?.bytes ?? []))).toBe(true);
    expect(verifyPack(response.rawPayload, testPublicKeyPem)).toMatchObject({ ok: true });
    expect(successes[0]?.event).toMatchObject({ action: 'evidence.pack.download', result: 'success', detail: { evidencePackAccess: { packId } } });
    await rig.stop();
  });

  it('holds the answer until the event is stored', async () => {
    let release: () => void = () => undefined;
    const hold = new Promise<void>((resolve) => (release = resolve));
    const { rig, download, writer } = await started();
    writer.hold = hold;
    const entered = new Promise<void>((resolve) => (writer.entered = resolve));
    let answered = false;
    const pending = download().then((response) => ((answered = true), response));
    await entered;
    expect(answered).toBe(false);
    release();
    expect((await pending).statusCode).toBe(200);
    await rig.stop();
  });

  it('answers the same URL after access is lost with a refusal, and the stored pack is unchanged', async () => {
    let denied = false;
    const { rig, packId, read, store } = await started({ rig: { deny: () => denied } });
    const first = await store.read(packId);
    expect((await read()).statusCode).toBe(200);
    denied = true;
    expect((await read()).statusCode).toBe(403);
    const after = await store.read(packId);
    expect(after?.record).toEqual(first?.record);
    expect(Buffer.from(after?.bytes ?? []).equals(Buffer.from(first?.bytes ?? []))).toBe(true);
    await rig.stop();
  });
});

describe.each(['summary', 'download'] as const)('the %s of a damaged pack under a session cookie', (route) => {
  it('reads and records nothing with no proof, and finds the damage with it', async () => {
    const { rig, packId, fileReads } = await started({ rig: { signIn: sessionGuard() }, bytes: () => Buffer.from('not the stored pack') });
    const url = route === 'summary' ? `/v1/evidence-packs/${packId}` : `/v1/evidence-packs/${packId}/download`;
    const before = rig.events.length;

    expect((await rig.app.inject({ url, headers: UNPROVED })).statusCode).toBe(403);
    // the route registers no HEAD
    expect((await rig.app.inject({ method: 'HEAD', url, headers: UNPROVED })).statusCode).toBe(404);
    expect(fileReads()).toBe(0);
    expect(rig.events.slice(before).map((event) => event.action).filter((action) => action.startsWith('evidence.'))).toEqual([]);
    expect(errorOf(await rig.app.inject({ url, headers: PROVED })).code).toBe('EVIDENCE_PACK_DAMAGED');
    expect(fileReads()).toBe(1);
    await rig.stop();
  });
});

describe('a refusal that cannot be queued', () => {
  it('leaves the answer as it was', async () => {
    const { rig, read } = await started({ record: { policyVersion: 'zzz' }, rig: { failAudit: (action) => action === 'evidence.pack.read' } });
    const response = await read();
    expect(response.statusCode).toBe(403);
    expect(errorOf(response).details).toEqual({ reason: 'pack-access-changed' });
    await rig.stop();
  });
});

describe('a mounted extension whose store is not ready', () => {
  it('validates the id and the query before it answers EVIDENCE_UNAVAILABLE, and reads nothing', async () => {
    const deps = { current: () => ({ ready: false as const, reason: 'key-not-configured' as const }), durable: () => undefined, logger: () => undefined };
    const extension: ProfileExtension = { name: 'evidence', routeGroups: [{ routes: [createPackReadRoute(deps), createPackDownloadRoute(deps)] }] };
    const rig = await startExportRig({ extension });
    for (const url of ['/v1/evidence-packs/status/download', '/v1/evidence-packs/pack-1?x=1', '/v1/evidence-packs/pack-1/download?x=1', '/v1/evidence-packs/-x', '/v1/evidence-packs/a%20b']) {
      const response = await rig.app.inject({ url });
      expect(response.statusCode, url).toBe(400);
      expect(errorOf(response).code).toBe('INVALID_REQUEST');
    }
    for (const url of ['/v1/evidence-packs/pack-1', '/v1/evidence-packs/pack-1/download']) {
      const response = await rig.app.inject({ url });
      expect(response.statusCode, url).toBe(503);
      expect(errorOf(response)).toMatchObject({ code: 'EVIDENCE_UNAVAILABLE', details: { reason: 'key-not-configured' } });
    }
    expect(rig.events).toEqual([]);
    expect(rig.executor.calls).toEqual([]);
    await rig.stop();
  });
});

describe.each(['summary', 'download'] as const)('a client that goes while the %s route works', (route) => {
  it.each(['before the write', 'during the write'] as const)('gets nothing, stores no event and leaves no failure line when it goes %s', async (moment) => {
    const logLines: string[] = [];
    let begun: () => void = () => undefined;
    const reached = new Promise<void>((resolve) => (begun = resolve));
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const { rig, writer, successes, packId } = await started({ rig: { logLines }, ...(moment === 'before the write' ? { holdRead: { begun, wait: gate } } : {}) });
    if (moment === 'during the write') {
      writer.hold = new Promise<void>(() => undefined);
      writer.entered = begun;
    }
    await rig.app.listen({ port: 0, host: '127.0.0.1' });
    const address = rig.app.server.address();
    const port = typeof address === 'object' && address !== null ? address.port : 0;
    const request = http.get({ host: '127.0.0.1', port, path: `/v1/evidence-packs/${packId}${route === 'download' ? '/download' : ''}` });
    request.on('error', () => undefined);
    let received = 0;
    request.on('response', (response) => response.on('data', (chunk: Buffer) => void (received += chunk.byteLength)));
    await reached;
    request.destroy();
    await vi.waitFor(() => expect(logLines.join('\n')).toContain('"aborted":true'));
    release();
    await rig.stop();
    const text = logLines.join('\n');
    expect(received).toBe(0);
    expect(successes).toEqual([]);
    for (const failure of ['extension.handler_failed', 'request.failed', 'AUDIT_UNAVAILABLE']) expect(text).not.toContain(failure);
  });
});

describe('a build with no evidence code', () => {
  it('answers the one refusal for both routes, after validating the path and the query, and registers each path once', async () => {
    const rig = await startExportRig();
    for (const url of ['/v1/evidence-packs/pack-1', '/v1/evidence-packs/pack-1/download']) {
      const response = await rig.app.inject({ url });
      expect(response.statusCode, url).toBe(503);
      expect(errorOf(response)).toMatchObject({ code: 'EVIDENCE_UNAVAILABLE', details: { reason: 'not-in-this-edition' } });
    }
    for (const url of ['/v1/evidence-packs/pack-1?x=1', '/v1/evidence-packs/status/download', '/v1/evidence-packs/-x/download']) {
      const response = await rig.app.inject({ url });
      expect(response.statusCode, url).toBe(400);
      expect(errorOf(response).code).toBe('INVALID_REQUEST');
    }
    expect((await rig.app.inject({ url: '/v1/evidence-packs/status' })).statusCode).toBe(200);
    expect(rig.events).toEqual([]);
    expect(rig.executor.calls).toEqual([]);
    await rig.stop();
  });
});

describe('a downloaded pack, checked offline', () => {
  const verify = async (file: string, key: string) => {
    const out: string[] = [];
    const err: string[] = [];
    const code = await runVerifyPackCommand([file, '--public-key', key], { stdout: { write: (text) => out.push(text) }, stderr: { write: (text) => err.push(text) } });
    return { code, out: out.join(''), err: err.join('') };
  };

  it('passes verify-pack as downloaded, and fails it with a finding once a payload byte is changed', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'nbx-pack-offline-'));
    try {
      const { rig, download, packId } = await started();
      const response = await download();
      expect(response.statusCode).toBe(200);
      const key = join(folder, 'key.pem');
      writeFileSync(key, testPublicKeyPem);
      const whole = join(folder, 'pack.zip');
      writeFileSync(whole, response.rawPayload);
      const passed = await verify(whole, key);
      expect(passed.code).toBe(0);
      expect(passed.err).toBe('');
      expect(passed.out).toMatch(/^PASS\n/);
      expect(passed.out).toContain(`pack id: ${JSON.stringify(packId)}`);
      const changed = Buffer.from(response.rawPayload);
      const at = changed.indexOf(Buffer.from('"kind"'));
      expect(at).toBeGreaterThan(0);
      changed[at + 2] = changed[at + 2] === 0x78 ? 0x79 : 0x78;
      const damaged = join(folder, 'damaged.zip');
      writeFileSync(damaged, changed);
      const failed = await verify(damaged, key);
      expect(failed.code).toBe(1);
      expect(failed.out).toMatch(/^FAIL\n./);
      expect(failed.err).toBe('');
      const unreadable = await verify(join(folder, 'missing.zip'), key);
      expect(unreadable.code).toBe(2);
      expect(unreadable.err).toContain('cannot be read');
      await rig.stop();
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  });
});

describe('the pack of a person a type is hidden from, through the application', () => {
  const declaredTypesOf = () => ({ entityTypes: new Set(['widget', 'gadget', 'secret']), relationshipTypes: new Set(['MADE_FROM']), ruleDigestOf: ruleDigestForTest });

  /** A restriction comes only with a sign-in, whose decisions carry a version: with `none` nothing kept is judged again. */
  const signedIn: PolicyProvider = {
    authorizeSource: () => Promise.resolve({ allowed: true }),
    decidePerson: () => Promise.resolve({ ...communityDecision(), policyVersion: 'investigator.g1' }),
    decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: ['secret'], sensitiveGrant: false, policyVersion: 'investigator.g1.s0.m0' }),
  };

  async function restricted() {
    const after: { gone: Set<string>; fails: ExecuteOutcome | undefined; unrecorded: string } = { gone: new Set(), fails: undefined, unrecorded: '' };
    const held = await started({
      rig: {
        policy: signedIn,
        declaredTypesOf,
        widgets: (id) => !after.gone.has(id),
        answer: (call) => (call.templateId === 'entity-load-many' ? after.fails : undefined),
        failAudit: (action) => action === after.unrecorded,
      },
    });
    const loads = () => held.rig.executor.calls.filter((call) => call.templateId === 'entity-load-many').length;
    return { ...held, after, loads };
  }

  it('captures with what it does not list unknown, verifies, and is read again before it is answered or downloaded', async () => {
    const { rig, summary, download, loads } = await restricted();
    let before = loads();
    const read = await summary();
    expect(read.statusCode, read.body).toBe(200);
    expect(loads()).toBeGreaterThan(before);
    before = loads();
    const file = await download();
    expect(file.statusCode).toBe(200);
    expect(loads()).toBeGreaterThan(before);
    expect((await verifyPack(file.rawPayload, testPublicKeyPem)).ok).toBe(true);
    const manifest = readPack(file.rawPayload).files.find((entry) => entry.name === 'manifest.json')?.bytes ?? Buffer.from('{}');
    expect((JSON.parse(Buffer.from(manifest).toString('utf8')) as { completeness: { notRetrieved: unknown } }).completeness.notRetrieved).toEqual({ quality: 'unknown', scope: 'not yet retrieved' });
    await rig.stop();
  });

  it.each(['summary', 'download'] as const)('refuses the %s of a stored pack that names more than one check reads, asking no element, and serves it where nothing is hidden', async (route) => {
    const hidden = { on: false };
    const policy: PolicyProvider = { ...signedIn, decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: hidden.on ? ['secret'] : [], sensitiveGrant: false, policyVersion: 'investigator.g1.s0.m0' }) };
    const stored: { large?: Uint8Array } = {};
    const held = await started({ bytes: (captured) => stored.large ?? captured, rig: { policy, declaredTypesOf } });
    const record = await held.store.readRecord(held.packId);
    const version = record?.policyVersion;
    if (record === undefined || typeof version !== 'string') throw new Error('the capture stored a pack under a decision');
    const plain = packInput();
    const manifest = { ...plain.manifest, packId: record.packId, investigationId: record.investigationId, sourceId: record.sourceId, policy: { ...plain.manifest.policy, version } };
    const elements = Array.from({ length: 301 }, (_, index) => {
      const node = packNode(`g-${String(index)}`);
      return { kind: 'node' as const, element: { ...node, ref: { ...node.ref, sourceId: record.sourceId } } };
    });
    stored.large = Buffer.concat((await buildSigned({ ...plain, manifest, elements, evidence: [] })).chunks);
    hidden.on = true;
    const before = held.reads();
    const refused = await held[route]();
    expect(refused.statusCode, refused.body).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'pack-access-changed' } } });
    expect(held.reads()).toBe(before);
    hidden.on = false;
    const served = await held[route]();
    expect(served.statusCode, served.body).toBe(200);
    await held.rig.stop();
  });

  it.each(['summary', 'download'] as const)('refuses the %s of a pack that names an element the source no longer answers, and serves it once it does again', async (route) => {
    const held = await restricted();
    held.after.gone.add('W-2');
    const refused = await held[route]();
    expect(refused.statusCode).toBe(403);
    expect(refused.json()).toMatchObject({ error: { code: 'ACCESS_DENIED', details: { reason: 'pack-access-changed' } } });
    held.after.gone.delete('W-2');
    expect((await held[route]()).statusCode).toBe(200);
    await held.rig.stop();
  });

  it.each([
    ['cannot be reached', { status: 'unavailable', reason: 'database' }, 503, 'SOURCE_UNAVAILABLE'],
    ['does not answer in time', { status: 'timeout' }, 504, 'QUERY_TIMEOUT'],
  ] as const)('answers a retryable error and keeps the pack when the source %s', async (_name, outcome, status, code) => {
    const { rig, after, download } = await restricted();
    after.fails = outcome;
    const refused = await download();
    expect(refused.statusCode, refused.body).toBe(status);
    expect(refused.json()).toMatchObject({ error: { code, retryable: true } });
    after.fails = undefined;
    expect((await download()).statusCode).toBe(200);
    await rig.stop();
  });

  const PICTURE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

  describe.each(['summary', 'download'] as const)('the %s of a pack captured before anything was hidden', (route) => {
    it('is refused for its picture the same whether the source answers or not, with no read', async () => {
      const hidden = { on: false };
      const fails: { outcome: ExecuteOutcome | undefined } = { outcome: undefined };
      const policy: PolicyProvider = { ...signedIn, decideSource: () => Promise.resolve({ ...communityDecision(), restrictedEntityTypes: hidden.on ? ['secret'] : [], sensitiveGrant: false, policyVersion: 'investigator.g1.s0.m0' }) };
      const held = await started({ viewImage: PICTURE, rig: { policy, declaredTypesOf, answer: (call) => (call.templateId === 'entity-load-many' ? fails.outcome : undefined) } });
      hidden.on = true;
      const before = held.rig.executor.calls.length;
      const answers = [];
      for (const outcome of [undefined, { status: 'unavailable', reason: 'database' } as const]) {
        fails.outcome = outcome;
        const response = await held[route]();
        answers.push({ status: response.statusCode, code: errorOf(response).code, details: errorOf(response).details });
      }
      expect(answers).toEqual([0, 1].map(() => ({ status: 403, code: 'ACCESS_DENIED', details: expect.objectContaining({ reason: 'pack-access-changed' }) })));
      expect(held.rig.executor.calls.length).toBe(before);
      await held.rig.stop();
    });
  });

  it('gives a repeated capture the ID and facts of the pack it made, and captures nothing again', async () => {
    const { rig, investigation, packId, loads } = await restricted();
    const before = loads();
    const repeat = await rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigation.id}/evidence-packs`, headers: { ...json, 'idempotency-key': 'capture-key-00000001-abc' }, payload: JSON.stringify(view) });
    expect(repeat.statusCode, repeat.body).toBe(201);
    expect(repeat.headers['idempotent-replay']).toBe('true');
    expect(repeat.json()).toMatchObject({ packId });
    expect(loads()).toBe(before);
    await rig.stop();
  });

  it.each(['summary', 'download'] as const)('sends nothing on the %s route when the read by references cannot be recorded', async (route) => {
    const held = await restricted();
    const { rig, after } = held;
    after.unrecorded = 'graph.read_refs';
    const refused = await held[route]();
    expect(refused.statusCode).toBe(503);
    expect(refused.json()).toMatchObject({ error: { code: 'AUDIT_UNAVAILABLE' } });
    await rig.stop();
  });
});
