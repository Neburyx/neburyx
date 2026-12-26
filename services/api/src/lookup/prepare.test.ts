import { rmSync } from 'node:fs';
import { lookupPrepareResponseSchema } from '@neburyx/contracts';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../app.js';
import type { InvestigationRow } from '../db/investigations-repository.js';
import { contentHashOf, initialDraftDocuments } from '../investigations/draft.js';
import { createLogger } from '../logger.js';
import { parseMapping } from '../mapping/load.js';
import type { DeclaredTypesOf } from '../identity/source-decision.js';
import { identityHashOf } from '../registry/identity-hash.js';
import type { AuditEvent, AuditSink, Seams } from '../seams/seams.js';
import { communitySeams } from '../seams/community-seams.js';
import { LOCAL_IDENTITY, memoryAppStore, type MemoryAppStore } from '../testing/app-store.js';
import { entityRows, plainNode } from '../testing/entity-fixtures.js';
import { restrictingPolicy } from '../testing/hidden-types-fixtures.js';
import { TestExecutor } from '../testing/gate.js';
import { LOOKUP_HOST, destinationOf, lookupFileText, makeLookupFile, removeLookupFolders } from '../testing/lookup.js';
import { baseSource, fileOf } from '../testing/mapping.js';
import { testSourceGate } from '../testing/source-gate.js';
import { withOnlineIndexes } from '../testing/search-fixtures.js';
import { makeWebRoot } from '../testing/web-root.js';
import { loadLookupConfig } from './load.js';
import { createLookupRunning } from './running.js';

const webRoot = makeWebRoot();
afterAll(() => {
  rmSync(webRoot, { recursive: true, force: true });
  removeLookupFolders();
});
afterEach(() => vi.restoreAllMocks());

const mapping = parseMapping(
  fileOf(
    baseSource({
      id: 'demo',
      entities: [
        { type: 'node_a', label: 'NodeA', stable_id: 'id', title: 'NodeA {id}', search: ['code'], filterable: ['status'], pii: [{ property: 'name', class: 'name' }] },
        { type: 'node_b', label: 'NodeB', stable_id: 'key' },
      ],
    }),
  ),
  'neburyx.yaml',
);
const [demo] = mapping.sources;
if (demo === undefined) throw new Error('the fixture has a source');

const ME = LOCAL_IDENTITY.principal.id;
const OTHER = '0192f000-0000-7000-8000-0000000000aa';
const ID = '0192f000-0000-7000-8000-0000000000c1';
const NAME = 'Ana Distinct Value';
const CODE = 'CODE-91357';
const SECRET_VALUES = [NAME, CODE];

const registry = (of: typeof mapping, ...destinations: Record<string, unknown>[]) => loadLookupConfig(makeLookupFile(lookupFileText(...destinations)), of);
const withThree = () => destinationOf({ fields: [
  { entityType: 'node_a', property: 'name', parameter: 'subject_name' },
  { entityType: 'node_a', property: 'code', parameter: 'subject_code' },
  { entityType: 'node_a', property: 'status', parameter: 'subject_status' },
] });

function row(over: Partial<InvestigationRow> = {}): InvestigationRow {
  return { id: ID, sourceId: 'demo', sourceIdentityHash: identityHashOf(demo as NonNullable<typeof demo>), ownerId: ME, title: 'NodeA A-1', caseRef: null, startingEntityType: 'node_a', startingStableId: 'A-1', status: 'open', createdAt: '2026-11-05T10:00:00.000Z', lastEditedAt: '2026-11-05T10:00:00.000Z', closedAt: null, archivedAt: null, version: 1, ...over };
}

function seeded(over: Partial<InvestigationRow> = {}): MemoryAppStore {
  const store = memoryAppStore();
  const documents = initialDraftDocuments({ entityType: 'node_a', stableId: 'A-1' });
  store.investigations.push(row(over));
  store.drafts.push({ id: '0192f000-0000-7000-8000-0000000000d1', version: 1, notes: null, basedOnViewId: null, layout: documents.layout, queryContext: documents.queryContext, mappingHash: 'm', investigationId: ID, contentHash: contentHashOf(documents) });
  return store;
}

const NODE = plainNode(['NodeA'], { id: 'A-1', name: NAME, code: CODE, status: 'open' });

interface Started {
  store?: MemoryAppStore;
  answer?: ReturnType<typeof entityRows>;
  destinations?: Record<string, unknown>[];
  running?: ReturnType<typeof createLookupRunning>;
  /** The entity types hidden from the person. */
  hidden?: readonly string[];
  /** Where the events of reads go, in place of the recording sink. */
  readAudit?: AuditSink;
  /** A mapping and the policy of the application and its gate, for a case about what a restricted person is sent. */
  restricted?: { readonly mapping: typeof mapping; readonly policy: Seams['policy']; readonly declaredTypesOf: DeclaredTypesOf };
  /** A policy for the checks in front of the gate alone. */
  inFront?: Seams['policy'];
}

async function started(options: Started = {}) {
  const used = options.restricted?.mapping ?? mapping;
  const hiding = options.hidden === undefined ? undefined : { policy: restrictingPolicy({ [ME]: { entityTypes: options.hidden } }), declaredTypesOf: () => ({ entityTypes: new Set(['node_a', 'node_b']), relationshipTypes: new Set<string>() }) };
  const restricted = options.restricted ?? hiding;
  const rules = restricted === undefined ? {} : { policy: restricted.policy };
  const declared = restricted === undefined ? {} : { declaredTypesOf: restricted.declaredTypesOf };
  const lines: string[] = [];
  const events: AuditEvent[] = [];
  const audit: AuditSink = { record: (event) => { events.push(event); return Promise.resolve(); } };
  const executor = new TestExecutor(withOnlineIndexes(demo as NonNullable<typeof demo>, () => Promise.resolve(options.answer ?? entityRows(NODE))));
  const gate = testSourceGate(used, { executor, seams: { ...communitySeams(), ...rules, audit, readAudit: options.readAudit ?? audit }, ...declared }).gate;
  const store = options.store ?? seeded();
  const app = await buildApp({ webRoot, logger: createLogger({ write: (line) => void lines.push(line) }), store, mapping: used, gate, seams: { ...communitySeams(), ...rules, audit, readAudit: options.readAudit ?? audit, ...(options.inFront === undefined ? {} : { policy: options.inFront }) }, ...declared, lookup: registry(used, ...(options.destinations ?? [withThree()])), ...(options.running === undefined ? {} : { lookupRunning: options.running }) });
  return { app, store, executor, events, lines };
}

type Rig = Awaited<ReturnType<typeof started>>;
const prepare = (rig: Rig, over: Record<string, unknown> = {}) =>
  rig.app.inject({ method: 'POST', url: '/v1/lookup/prepare', payload: { investigationId: ID, destinationId: 'outside-one', ref: { entityType: 'node_a', stableId: 'A-1' }, mask: false, ...over } });
const bodyOf = (response: { body: string }) => JSON.parse(response.body) as { error?: { code: string; message: string; details?: { reason?: string } } } & Record<string, unknown>;
const withoutTrace = (response: { body: string }) => JSON.stringify({ ...bodyOf(response), error: { ...(bodyOf(response).error ?? {}), traceId: '' } });

describe('POST /v1/lookup/prepare', () => {
  it('refuses at the gate a person it will not read for, whatever the check in front allows', async () => {
    const rig = await started({ restricted: { mapping, policy: { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'no' }) }, declaredTypesOf: () => ({ entityTypes: new Set(), relationshipTypes: new Set() }) }, inFront: communitySeams().policy });
    const response = await prepare(rig);
    expect(response.statusCode).toBe(404);
    expect(bodyOf(response)).not.toHaveProperty('approvalToken');
    expect(rig.executor.calls).toEqual([]);
    await rig.app.close();
  });

  it('offers nothing of a hidden record the source answers in place of the one asked for', async () => {
    const hidden = plainNode(['NodeA', 'NodeB'], { id: 'A-1', name: 'Zqxhidden Name', code: 'Zqxhidden-code', status: 'open' });
    const rig = await started({ hidden: ['node_b'], answer: entityRows(hidden) });
    const response = await prepare(rig);
    expect(rig.executor.calls).not.toEqual([]);
    expect(response.statusCode).toBe(500);
    expect(bodyOf(response)).not.toHaveProperty('approvalToken');
    expect(JSON.stringify([response.body, rig.lines, rig.events])).not.toContain('Zqxhidden');
    await rig.app.close();
  });

  it('refuses in front of the gate a person who may not read the source, whatever the gate would allow', async () => {
    const rig = await started({ inFront: { authorizeSource: () => Promise.resolve({ allowed: false, reason: 'no' }) } });
    const response = await prepare(rig);
    expect(response.statusCode).toBe(404);
    expect(rig.executor.calls).toEqual([]);
    await rig.app.close();
  });

  it('refuses with AUDIT_UNAVAILABLE, with no payload and no approval, when the event of the subject’s read cannot be stored', async () => {
    const rig = await started({ readAudit: { record: () => Promise.reject(new Error('the audit store is down')) } });
    const response = await prepare(rig);
    expect(response.statusCode).toBe(503);
    expect(bodyOf(response)).toEqual({ error: expect.objectContaining({ code: 'AUDIT_UNAVAILABLE' }) });
    for (const value of SECRET_VALUES) expect(response.body).not.toContain(value);
    await rig.app.close();
  });

  it('answers the exact payload, the destination, the unsent fields and an approval, makes no outbound call and sends no query text', async () => {
    const fetched = vi.spyOn(globalThis, 'fetch');
    const rig = await started();
    const response = await prepare(rig);
    expect(response.statusCode).toBe(200);
    const body = lookupPrepareResponseSchema.parse(bodyOf(response));
    expect(body.destination).toEqual({ id: 'outside-one', label: 'Outside one', host: LOOKUP_HOST });
    expect(body.subject.label.length).toBeGreaterThan(0);
    expect(body.payload).toEqual([{ parameter: 'subject_name', value: NAME }, { parameter: 'subject_code', value: CODE }, { parameter: 'subject_status', value: 'open' }]);
    expect(body.notSent).toEqual([]);
    expect(body.approvalMinutes).toBe(15);
    expect(body.approvalId).toMatch(/^[0-9a-f-]{36}$/);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(fetched).not.toHaveBeenCalled();
    expect(rig.executor.calls.filter((call) => call.templateId === 'entity-load')).toHaveLength(1);
    expect(rig.executor.calls.map((call) => call.templateId).filter((id) => id !== 'entity-load' && id !== 'schema-indexes')).toEqual([]);
  });

  it('lists a masked, a partly masked and an empty field as not sent with one identical reason, and sends the rest', async () => {
    const masked = await prepare(await started(), { mask: true });
    const maskedBody = lookupPrepareResponseSchema.parse(bodyOf(masked));
    expect(maskedBody.notSent).toEqual([{ parameter: 'subject_name', reason: 'not-available' }]);
    expect(maskedBody.payload.map((entry) => entry.parameter)).toEqual(['subject_code', 'subject_status']);
    const mixed = await started({ answer: entityRows(plainNode(['NodeA'], { id: 'A-1', name: NAME, code: '***1234', status: '' })) });
    const answer = lookupPrepareResponseSchema.parse(bodyOf(await prepare(mixed)));
    expect(answer.payload).toEqual([{ parameter: 'subject_name', value: NAME }]);
    expect(answer.notSent).toEqual([{ parameter: 'subject_code', reason: 'not-available' }, { parameter: 'subject_status', reason: 'not-available' }]);
  });

  it('refuses a payload with no sendable field, and one for an entity type the destination has no fields for', async () => {
    const none = await started({ answer: entityRows(plainNode(['NodeA'], { id: 'A-1', name: NAME, code: '', status: '***' })) });
    const refused = await prepare(none, { mask: true });
    expect(refused.statusCode).toBe(400);
    expect(bodyOf(refused).error?.details?.reason).toBe('lookup-nothing-to-send');
    const other = await prepare(await started(), { ref: { entityType: 'node_b', stableId: 'beta-1' } });
    expect(other.statusCode).toBe(400);
    expect(bodyOf(other).error?.details?.reason).toBe('lookup-entity-not-taken');
    expect(bodyOf(other).error?.message).toBe('This destination does not take this kind of entity.');
  });

  it('gives one answer for a subject that is missing, unreadable or outside, and plain reasons for the rest', async () => {
    const missing = await prepare(await started({ answer: { status: 'rows', rows: [] } }));
    const notMine = await prepare(await started({ store: seeded({ ownerId: OTHER }) }));
    const unknown = await prepare(await started(), { investigationId: '0192f000-0000-7000-8000-0000000000ff' });
    expect([missing.statusCode, notMine.statusCode, unknown.statusCode]).toEqual([404, 404, 404]);
    expect(withoutTrace(missing)).toBe(withoutTrace(notMine));
    expect(withoutTrace(notMine)).toBe(withoutTrace(unknown));
    for (const status of ['closed', 'archived'] as const) {
      const refused = await prepare(await started({ store: seeded({ status }) }));
      expect(refused.statusCode).toBe(409);
      expect(bodyOf(refused).error?.details?.reason).toBe('investigation-read-only');
    }
    const changed = await prepare(await started({ store: seeded({ sourceIdentityHash: 'another' }) }));
    expect(changed.statusCode).toBe(409);
    expect(bodyOf(changed).error?.details?.reason).toBe('source-changed');
    const nowhere = await prepare(await started(), { destinationId: 'not-configured' });
    expect(nowhere.statusCode).toBe(404);
    const none = await prepare(await started({ destinations: [] }));
    expect(none.statusCode).toBe(404);
  });

  it('refuses a relationship, a query string and an extra key as an invalid request, and builds nothing', async () => {
    const rig = await started();
    expect((await prepare(rig, { ref: { edgeRef: 'x' } })).statusCode).toBe(400);
    expect((await prepare(rig, { extra: 1 })).statusCode).toBe(400);
    expect((await rig.app.inject({ method: 'POST', url: '/v1/lookup/prepare?x=1', payload: { investigationId: ID, destinationId: 'outside-one', ref: { entityType: 'node_a', stableId: 'A-1' } } })).statusCode).toBe(400);
    expect(rig.executor.calls).toHaveLength(0);
  });

  it('holds no value in the approval, the logs, the audit events or an error', async () => {
    const rig = await started();
    const response = await prepare(rig);
    const body = lookupPrepareResponseSchema.parse(bodyOf(response));
    const payloadPart = body.approvalToken.split('.')[1] ?? '';
    const decoded = Buffer.from(payloadPart, 'base64url').toString('utf8');
    for (const value of SECRET_VALUES) {
      expect(decoded).not.toContain(value);
      expect(rig.lines.join('\n')).not.toContain(value);
      expect(JSON.stringify(rig.events)).not.toContain(value);
    }
    const errors = await Promise.all([prepare(rig, { investigationId: '0192f000-0000-7000-8000-0000000000ff' }), prepare(rig, { ref: { entityType: 'node_b', stableId: 'beta-1' } })]);
    for (const value of SECRET_VALUES) for (const error of errors) expect(error.body).not.toContain(value);
  });

  it('refuses with lookup-running while a lookup of the same person is in flight, builds nothing, and works again when it ends', async () => {
    const running = createLookupRunning();
    const rig = await started({ running });
    const end = running.begin(ME);
    expect(running.begin(ME)).toBeUndefined();
    const refused = await prepare(rig);
    expect(refused.statusCode).toBe(409);
    expect(bodyOf(refused).error?.details?.reason).toBe('lookup-running');
    expect(rig.executor.calls).toHaveLength(0);
    end?.();
    expect((await prepare(rig)).statusCode).toBe(200);
  });

  it('uses up the oldest approval when a sixth is made and queues one expiry event for it', async () => {
    const rig = await started();
    for (let index = 0; index < 5; index += 1) expect((await prepare(rig)).statusCode).toBe(200);
    expect(rig.events.filter((event) => event.action === 'lookup.approval')).toHaveLength(0);
    expect((await prepare(rig)).statusCode).toBe(200);
    const queued = rig.events.filter((event) => event.action === 'lookup.approval');
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ result: 'refused', resourceType: 'lookup-approval' });
    expect(queued[0]?.detail).toEqual({ lookup: { phase: 'approval', reason: 'used-up' } });
  });
});

describe('POST /v1/lookup/prepare for a person with a hidden type', () => {
  const takingBoth = () => destinationOf({ fields: [{ entityType: 'node_a', property: 'name', parameter: 'subject_name' }, { entityType: 'node_b', property: 'key', parameter: 'subject_key' }] });
  const ask = (entityType: string) => ({ ref: { entityType, stableId: 'beta-1' } });

  it.each([
    ['no destination takes it', undefined],
    ['a destination takes it', takingBoth()],
  ])('answers a hidden type as one the source does not declare where %s, with one denied event, no read and no approval', async (_name, destination) => {
    const options = { hidden: ['node_b'], ...(destination === undefined ? {} : { destinations: [destination] }) };
    const [hidden, undeclared] = [await started(options), await started(options)];
    const approvals = [vi.spyOn(hidden.store, 'addLookupApproval'), vi.spyOn(undeclared.store, 'addLookupApproval')];
    const [asked, unknown] = [await prepare(hidden, ask('node_b')), await prepare(undeclared, ask('node_z'))];
    expect(asked.statusCode).toBe(404);
    expect(withoutTrace(asked)).toBe(withoutTrace(unknown));
    for (const rig of [hidden, undeclared]) {
      expect(rig.events.map((event) => [event.action, event.result])).toEqual([['lookup.prepare', 'denied']]);
      expect(rig.executor.calls).toEqual([]);
    }
    for (const made of approvals) expect(made).not.toHaveBeenCalled();
  });

  it('answers a hidden type, an undeclared one and a missing record alike when the event cannot be stored: the audit is unavailable', async () => {
    const down: AuditSink = { record: () => Promise.reject(new Error('the audit store is down')) };
    const twins = [
      await prepare(await started({ hidden: ['node_b'], readAudit: down }), ask('node_b')),
      await prepare(await started({ hidden: ['node_b'], readAudit: down }), ask('node_z')),
      await prepare(await started({ hidden: ['node_b'], readAudit: down, answer: entityRows() }), ask('node_a')),
    ];
    for (const response of twins) {
      expect(response.statusCode).toBe(503);
      expect(bodyOf(response).error?.code).toBe('AUDIT_UNAVAILABLE');
    }
    expect((await prepare(await started({ hidden: ['node_b'], answer: entityRows() }), ask('node_a'))).statusCode).toBe(404);
  });

  it('answers a visible type as for a person with nothing hidden', async () => {
    const [narrowed, whole] = [await prepare(await started({ hidden: ['node_b'] })), await prepare(await started())];
    expect(narrowed.statusCode).toBe(200);
    expect(lookupPrepareResponseSchema.parse(bodyOf(narrowed)).payload).toEqual(lookupPrepareResponseSchema.parse(bodyOf(whole)).payload);
  });
});

/** `owned` is a number the customer keeps of what a record links to, hidden items included, and the destination asks for it with the rest. */
const degreeMapping = parseMapping(
  fileOf(
    baseSource({
      id: 'demo',
      entities: [
        { type: 'node_a', label: 'NodeA', stable_id: 'id', filterable: ['status', 'owned'], degree: [{ type: 'LINKS', direction: 'out', property: 'owned' }] },
        { type: 'node_b', label: 'NodeB', stable_id: 'key' },
      ],
      relationships: [{ type: 'LINKS', from: 'node_a', to: 'node_b' }],
    }),
  ),
  'neburyx.yaml',
);

describe('a lookup payload of a person a type is hidden from', () => {
  const asked = () => destinationOf({ fields: [{ entityType: 'node_a', property: 'status', parameter: 'subject_status' }, { entityType: 'node_a', property: 'owned', parameter: 'subject_owned' }] });
  const prepared = async (hidden: readonly string[]) => {
    const [source] = degreeMapping.sources;
    if (source === undefined) throw new Error('the mapping has no source');
    const rig = await started({
      store: seeded({ sourceIdentityHash: identityHashOf(source) }),
      answer: entityRows(plainNode(['NodeA'], { id: 'A-1', status: 'open', owned: 4182 })),
      destinations: [asked()],
      restricted: { mapping: degreeMapping, policy: restrictingPolicy({ [ME]: { entityTypes: hidden } }), declaredTypesOf: () => ({ entityTypes: new Set(['node_a', 'node_b']), relationshipTypes: new Set(['LINKS']) }) },
    });
    const response = await prepare(rig);
    await rig.app.close();
    expect(response.statusCode, response.body).toBe(200);
    return lookupPrepareResponseSchema.parse(bodyOf(response));
  };

  it('holds no precomputed degree, which is listed as not sent, where a person nothing is hidden from is offered it', async () => {
    const restricted = await prepared(['node_b']);
    expect(restricted.payload).toEqual([{ parameter: 'subject_status', value: 'open' }]);
    expect(restricted.notSent).toEqual([{ parameter: 'subject_owned', reason: 'not-available' }]);
    expect((await prepared([])).payload).toContainEqual({ parameter: 'subject_owned', value: '4182' });
  });
});
