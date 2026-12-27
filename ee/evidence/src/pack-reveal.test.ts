import { rmSync } from 'node:fs';
import { evidencePackCreatedSchema, evidencePackSummarySchema, type AuditEvent, type AuditSink, type ProfileExtension } from '@neburyx/contracts';
import { afterAll, describe, expect, it } from 'vitest';
import { el, exportWebRoot, startExportRig } from '../../../services/api/src/testing/export-rig.js';
import { LOCAL_PRINCIPAL } from '../../../services/api/src/testing/gate.js';
import { revealingPolicy } from '../../../services/api/src/testing/masking-policy.js';
import { createCaptureRoute } from './capture-route.js';
import { createPackDownloadRoute, createPackReadRoute } from './pack-routes.js';
import { testPublicKeyPem, testSigner } from './testing/pack-fixtures.js';
import { createStubEvidencePackStore } from './testing/stub-store.js';
import { verifyPack } from './verify-pack.js';
import { readZip } from './zip.js';

afterAll(() => rmSync(exportWebRoot, { recursive: true, force: true }));

const VALUE = 'Ana Silva';
const IMAGE = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC';

/** The real application with the capture, read and download routes, one person with the grants the test gives, over a pack store in memory. */
async function started() {
  const person = { grants: [{ sourceId: 'demo', viewSensitive: true }], version: 1, failing: false, withdrawAtServe: false };
  const packs = createStubEvidencePackStore();
  const events: AuditEvent[] = [];
  const sink: AuditSink = {
    record: (event) => {
      events.push(event);
      if (person.withdrawAtServe && event.detail !== undefined && 'evidencePackAccess' in event.detail) Object.assign(person, { grants: [{ sourceId: 'demo', viewSensitive: false }], version: person.version + 1 });
      return Promise.resolve();
    },
  };
  const now = () => ({ ...LOCAL_PRINCIPAL, role: 'investigator' as const, grantsVersion: person.version, grants: person.grants });
  const current = () => ({ ready: true as const, store: packs, signer: testSigner });
  const deps = { current, durable: () => sink, logger: () => ({ warn: () => undefined }) };
  const extension: ProfileExtension = { name: 'evidence', routeGroups: [{ routes: [createCaptureRoute({ current, audit: () => sink }), createPackReadRoute(deps), createPackDownloadRoute(deps)] }] };
  const rig = await startExportRig({
    extension,
    previewOn: true,
    secondSource: true,
    policy: revealingPolicy(),
    // signed in, so the person can be read again while a request runs
    principals: { resolve: () => Promise.resolve(now()), current: () => Promise.resolve(now()), again: () => Promise.resolve(now()) },
    name: (id) => `${VALUE} ${id}`,
    widgetMapping: { display: { key_properties: ['widgetId', 'ownerName'] } },
    failAudit: (action) => person.failing && action === 'sensitive.access',
  });
  const investigation = await rig.open();
  let sequence = 0;
  const capture = (extra: object, investigationId = investigation.id, entities: readonly object[] = [el('widget', 'W-1'), el('widget', 'W-2')]) =>
    rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigationId}/evidence-packs`, headers: { 'content-type': 'application/json', 'idempotency-key': `pack-key-${String((sequence += 1)).padStart(12, '0')}` }, payload: { entities, edges: [], aggregates: [], derived: [], viewImage: IMAGE, ...extra } });
  const get = (packId: string, query = '', suffix = '') => rig.app.inject({ url: `/v1/evidence-packs/${packId}${suffix}${query}` });
  const reveals = () => [...rig.events, ...events].filter((event) => event.action === 'sensitive.access' && event.result === 'success').length;
  const stored = async () => (await packs.list({ limit: 10 })).packs;
  return { rig, person, capture, get, reveals, stored, events };
}

const packOf = async (rig: Awaited<ReturnType<typeof started>>, packId: string, query: string) => {
  const downloaded = await rig.get(packId, query, '/download');
  expect(downloaded.statusCode).toBe(200);
  const bytes = downloaded.rawPayload;
  const entries = new Map(readZip(bytes).map((entry) => [entry.name, Buffer.from(entry.bytes).toString('utf8')]));
  return { bytes, names: [...entries.keys()], text: [...entries.values()].join('\n'), manifest: JSON.parse(entries.get('manifest.json') ?? '{}') as { readonly policy: { readonly redactionProfile: string } } };
};

const captured = async (held: Awaited<ReturnType<typeof started>>, extra: object): Promise<string> => {
  const response = await held.capture(extra);
  expect(response.statusCode, response.body).toBe(201);
  return evidencePackCreatedSchema.parse(response.json()).packId;
};

describe('an evidence pack captured with values', () => {
  it('holds them and the picture, is made after an event of the reveal, and verifies', async () => {
    const held = await started();
    const packId = await captured(held, { mask: false });
    expect(held.reveals()).toBe(1);
    const pack = await packOf(held, packId, '?mask=false');
    expect(pack.text).toContain(VALUE);
    expect(pack.manifest.policy.redactionProfile).toBe('investigator');
    expect(pack.names.some((name) => name.endsWith('.png'))).toBe(true);
    expect((await verifyPack(pack.bytes, testPublicKeyPem)).ok).toBe(true);
    await held.rig.stop();
  });

  it.each(['', '/download'])('is served only to mask=false, each time with its own event, and is kept otherwise (%s)', async (suffix) => {
    const held = await started();
    const packId = await captured(held, { mask: false });
    for (const query of ['', '?mask=true']) {
      const refused = await held.get(packId, query, suffix);
      expect(refused.statusCode).toBe(403);
      expect(refused.json()).toMatchObject({ error: { details: { reason: 'pack-access-changed' } } });
      expect(refused.body).not.toContain(VALUE);
    }
    for (const expected of [2, 3]) {
      const served = await held.get(packId, '?mask=false', suffix);
      expect(served.statusCode).toBe(200);
      // the read answers what the pack is, never a value of it
      if (suffix === '') expect(evidencePackSummarySchema.parse(served.json()).manifest.policy.redactionProfile).toBe('investigator');
      expect(held.reveals()).toBe(expected);
    }
    expect(await held.stored()).toHaveLength(1);
    await held.rig.stop();
  });

  it.each(['', '/download'])('is not served when the event cannot be stored, or to a person whose grant is on another source (%s)', async (suffix) => {
    const held = await started();
    const packId = await captured(held, { mask: false });
    held.person.failing = true;
    const unrecorded = await held.get(packId, '?mask=false', suffix);
    expect(unrecorded.statusCode).toBe(503);
    expect(unrecorded.body).not.toContain(VALUE);
    held.person.failing = false;
    held.person.grants = [{ sourceId: 'demo', viewSensitive: false }, { sourceId: 'second', viewSensitive: true }];
    const refused = await held.get(packId, '?mask=false', suffix);
    expect(refused.statusCode).toBe(403);
    expect(refused.body).not.toContain(VALUE);
    expect(await held.stored()).toHaveLength(1);
    await held.rig.stop();
  });

  it.each(['', '/download'])('is not sent when the grant was withdrawn while the event of serving it was stored, and is kept (%s)', async (suffix) => {
    const held = await started();
    const packId = await captured(held, { mask: false });
    held.person.withdrawAtServe = true;
    const answer = await held.get(packId, '?mask=false', suffix);
    expect(held.person.version, 'the event of serving was stored').toBe(2);
    expect(answer.statusCode, answer.body).toBe(403);
    expect(answer.json()).toMatchObject({ error: { details: { reason: 'pack-access-changed' } } });
    expect(answer.body).not.toContain(VALUE);
    expect(answer.headers['content-type']).toContain('application/json');
    expect([...held.rig.events, ...held.events].filter((event) => event.action === 'request.withheld')).toEqual([expect.objectContaining({ result: 'denied', sourceId: 'demo' })]);
    expect(await held.stored()).toHaveLength(1);
    await held.rig.stop();
  });

  it('is not made when the event cannot be stored', async () => {
    const held = await started();
    held.person.failing = true;
    expect((await held.capture({ mask: false })).statusCode).toBe(503);
    expect(await held.stored()).toEqual([]);
    await held.rig.stop();
  });
});

describe('two sources of one running application, to a person whose grant is on the first', () => {
  it('puts the values in the pack of that source only', async () => {
    const held = await started();
    held.person.grants = [{ sourceId: 'demo', viewSensitive: true }, { sourceId: 'second', viewSensitive: false }];
    const other = await held.rig.open('second');
    const granted = await captured(held, { mask: false });
    const response = await held.capture({ mask: false }, other.id, ['W-1', 'W-2'].map((stableId) => ({ sourceId: 'second', entityType: 'widget', stableId })));
    expect(response.statusCode, response.body).toBe(201);
    const masked = evidencePackCreatedSchema.parse(response.json()).packId;
    expect((await packOf(held, granted, '?mask=false')).text).toContain(VALUE);
    expect((await packOf(held, masked, '?mask=false')).text).not.toContain(VALUE);
    await held.rig.stop();
  });
});

describe.each([
  ['a person who may reveal and asks for nothing', true, {}],
  ['a person without the grant who asks for the values', false, { mask: false }],
])('an evidence pack captured by %s', (_name, viewSensitive, asked) => {
  it('is masked, holds no picture, is served as before and verifies', async () => {
    const held = await started();
    held.person.grants = [{ sourceId: 'demo', viewSensitive }];
    const packId = await captured(held, asked);
    const pack = await packOf(held, packId, '');
    expect(pack.text).not.toContain(VALUE);
    expect(pack.manifest.policy.redactionProfile).toBe('investigator-masked');
    expect(pack.names.some((name) => name.endsWith('.png'))).toBe(false);
    expect((await verifyPack(pack.bytes, testPublicKeyPem)).ok).toBe(true);
    expect(held.reveals()).toBe(0);
    await held.rig.stop();
  });
});
