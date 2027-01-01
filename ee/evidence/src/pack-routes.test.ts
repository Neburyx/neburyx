import { EvidencePackError, ExtensionRefusal, type AuditEvent, type AuditSink, type EvidencePackRecord, type EvidencePackStore, type ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createPackDownloadRoute, createPackReadRoute } from './pack-routes.js';
import { checksumsText, sha256Hex } from './checksums.js';
import { buildSigned, edge, entriesOfBuilt, input, joinChunks, node, testSigner, withEntry, zipEntries } from './testing/pack-fixtures.js';
import type { PackInput } from './build-pack.js';
import { createStubEvidencePackStore } from './testing/stub-store.js';

const IDENTITY = 'a'.repeat(64);

async function rig(options: { readonly built?: Partial<PackInput>; readonly statedVersion?: string; readonly recordVersion?: string; readonly warned?: Record<string, unknown>[]; readonly hooks?: Partial<ExtensionRequest>; readonly writer?: AuditSink | undefined; readonly fileRecord?: Partial<EvidencePackRecord>; readonly damaged?: boolean; readonly findingFails?: boolean; readonly profile?: string; readonly laterLine?: boolean } = {}) {
  const plain = input(options.built);
  const made = await buildSigned({ ...plain, manifest: { ...plain.manifest, policy: { ...plain.manifest.policy, ...(options.profile === undefined ? {} : { redactionProfile: options.profile }), ...(options.statedVersion === undefined ? {} : { version: options.statedVersion }) } } });
  const built = options.laterLine === true ? await withLaterLine(made) : made;
  const store = createStubEvidencePackStore();
  await store.append({ packId: 'pack-1', investigationId: 'inv-1', sourceId: 'alpha', createdBy: 'person-1', createdAtUtc: '2026-12-09T10:00:00.000Z', sha256: built.sha256, sourceIdentityHash: IDENTITY, policyVersion: options.recordVersion ?? options.statedVersion ?? '7' }, built.chunks);
  const calls: string[] = [];
  const counting: EvidencePackStore = {
    ...store,
    readRecord: (id) => (calls.push('readRecord'), store.readRecord(id)),
    read: async (id) => {
      calls.push('read');
      if (options.damaged === true) throw new EvidencePackError('integrity');
      const found = await store.read(id);
      return found === undefined ? undefined : { ...found, record: { ...found.record, ...options.fileRecord } };
    },
    recordFinding: (id) => (options.findingFails === true ? Promise.reject(new Error('no grant')) : store.recordFinding(id)),
  };
  const written: AuditEvent[] = [];
  const queued: AuditEvent[] = [];
  const writer: AuditSink = { record: async (event) => void written.push(event) };
  const deps = { current: () => ({ ready: true as const, store: counting, signer: testSigner }), durable: () => ('writer' in options ? options.writer : writer), logger: () => ({ warn: (fields: Readonly<Record<string, unknown>>, message: string) => void options.warned?.push({ ...fields, message }) }) };
  const request = (overrides: Partial<ExtensionRequest> = {}, id = 'pack-1'): ExtensionRequest =>
    ({
      principalId: 'person-1',
      principalRole: 'investigator',
      previewOn: true,
      traceId: 't-1',
      audit: { record: async (event: AuditEvent) => void queued.push(event) },
      signal: new AbortController().signal,
      params: { id },
      investigationReadable: async () => undefined,
      investigationIdentity: async () => IDENTITY,
      sourceReadable: async () => true,
      policyVersion: () => Promise.resolve(options.recordVersion ?? options.statedVersion ?? '7'),
      policyMasks: async () => false,
      checkStored: async () => ({ restricted: false, sourceChanged: false, copies: ['checked'] }),
      ...options.hooks,
      ...overrides,
    }) as unknown as ExtensionRequest;
  return { store, read: createPackReadRoute(deps), download: createPackDownloadRoute(deps), request, calls, written, queued, bytes: joinChunks(built.chunks) };
}

/** The pack with one line that holds a key this reader does not know, hashed and signed again: whole, and not readable line by line. */
async function withLaterLine(made: Awaited<ReturnType<typeof buildSigned>>) {
  const entries = entriesOfBuilt(made).filter((entry) => entry.name !== 'SHA256SUMS' && entry.name !== 'SHA256SUMS.sig');
  const [first = '', ...rest] = Buffer.from(entries.find((entry) => entry.name === 'elements.jsonl')?.bytes ?? []).toString('utf8').split('\n');
  const files = withEntry(entries, 'elements.jsonl', [JSON.stringify({ ...(JSON.parse(first) as object), addedLater: true }), ...rest].join('\n'));
  const sums = Buffer.from(checksumsText(files), 'utf8');
  const chunks = [zipEntries([...files, { name: 'SHA256SUMS', bytes: sums }, { name: 'SHA256SUMS.sig', bytes: await testSigner.sign(sums) }])];
  return { ...made, chunks, sha256: sha256Hex(sums) };
}

const refusalOf = async (promise: Promise<unknown>) => {
  try {
    await promise;
  } catch (error) {
    if (error instanceof ExtensionRefusal) return { code: error.code, reason: Reflect.get(error, 'reason') as unknown };
    throw error;
  }
  throw new Error('the call was not refused');
};

describe('a stored pack whose manifest states the version of a decision on the source', () => {
  it('is read as format 2, with no policy version in the summary', async () => {
    const held = await rig({ statedVersion: 'investigator.g4.s0.m0' });
    const summary = await held.read.handler(held.request());
    expect(summary).toMatchObject({ manifest: { formatVersion: 2 } });
    expect(JSON.stringify(summary)).not.toContain('investigator.g4');
  });

  it('is damaged when the record holds another version than the manifest states', async () => {
    const held = await rig({ statedVersion: 'investigator.g4.s0.m0', recordVersion: 'investigator.g5.s0.m0' });
    await expect(held.read.handler(held.request())).rejects.toMatchObject({ code: 'EVIDENCE_PACK_DAMAGED' });
  });
});

describe('a pack captured under a rule', () => {
  const made = 'investigator.g4.s0.m1.r0123456789abcdef';

  it.each(['investigator.g4.s0.m1.rfedcba9876543210', 'investigator.g4.s0.m1'])('is neither read nor downloaded once the version is %s', async (now) => {
    const held = await rig({ statedVersion: made });
    const under = { policyVersion: () => Promise.resolve(now) };
    for (const route of [held.read, held.download]) expect(await refusalOf(route.handler(held.request(under)))).toEqual({ code: 'ACCESS_DENIED', reason: 'pack-access-changed' });
    expect(held.calls).not.toContain('read');
  });
});

describe('a pack captured before the personal marks of its source changed', () => {
  it.each([
    ['a property was newly marked', 'investigator.g4.s0.m1', 'investigator.g4.s0.m1.p0123456789abcdef'],
    ['the marks changed', 'investigator.g4.s0.m1.p0123456789abcdef', 'investigator.g4.s0.m1.pfedcba9876543210'],
    ['every mark was removed', 'investigator.g4.s0.m1.p0123456789abcdef', 'investigator.g4.s0.m1'],
  ])('is neither read nor downloaded once %s, and no value of it is in the refusal, the events or the log', async (_name, made, now) => {
    const warned: Record<string, unknown>[] = [];
    const held = await rig({ statedVersion: made, warned });
    // the pack holds the title of its synthetic element, so the check below could fail
    expect(Buffer.from(held.bytes).toString('utf8')).toContain('Gadget ');
    const under = { policyVersion: () => Promise.resolve(now) };
    const refusals: unknown[] = [];
    for (const route of [held.read, held.download]) {
      const error = await route.handler(held.request(under)).then(() => undefined, (thrown: unknown) => thrown);
      expect(error).toMatchObject({ code: 'ACCESS_DENIED', reason: 'pack-access-changed' });
      refusals.push(error, String(error), Reflect.get(error as object, 'details'));
    }
    expect(held.calls).not.toContain('read');
    expect(JSON.stringify([refusals, held.written, held.queued, warned])).not.toContain('Gadget ');
  });
});

describe.each(['investigationReadable', 'investigationIdentity', 'sourceReadable', 'policyVersion', 'policyMasks', 'checkStored'] as const)('a host that cannot check %s', (missing) => {
  it('answers the same ACCESS_DENIED for a real id and an invented one, before any lookup, and queues one refusal', async () => {
    for (const route of ['read', 'download'] as const) {
      const r = await rig();
      const without = { [missing]: undefined };
      const real = await refusalOf(r[route].handler(r.request(without)));
      const invented = await refusalOf(r[route].handler(r.request(without, 'nothing-here')));
      expect(real).toEqual({ code: 'ACCESS_DENIED', reason: 'pack-access-changed' });
      expect(invented).toEqual(real);
      expect(r.calls).toEqual([]);
      expect(r.queued).toHaveLength(2);
      expect(r.queued[0]).toMatchObject({ result: 'denied', detail: { evidencePackAccess: { cause: 'access-unchecked' } } });
      expect(r.written).toEqual([]);
    }
  });
});

describe.each(['read', 'download'] as const)('the %s route when the policy version cannot be resolved', (route) => {
  it('answers ACCESS_DENIED, sends nothing and queues the refusal', async () => {
    const r = await rig();
    expect(await refusalOf(r[route].handler(r.request({ policyVersion: () => Promise.reject(new Error('no decision')) })))).toEqual({ code: 'ACCESS_DENIED', reason: 'pack-access-changed' });
    expect(r.calls).not.toContain('read');
    expect(r.queued[0]).toMatchObject({ result: 'denied', detail: { evidencePackAccess: { cause: 'access-unchecked' } } });
  });
});

describe.each(['read', 'download'] as const)('the %s route when the version cannot be had because the source is refused', (route) => {
  it('lets the refusal through, and records no denial', async () => {
    const r = await rig();
    const refusal = Object.assign(new Error('SOURCE_UNAVAILABLE'), { code: 'SOURCE_UNAVAILABLE', rulesFailure: 'unrecorded' });
    // the first check of the source passes, and the rules that refuse it are recorded before the version is asked for
    let asked = 0;
    const under: Partial<ExtensionRequest> = { sourceReadable: () => ((asked += 1) === 1 ? Promise.resolve(true) : Promise.reject(refusal)), policyVersion: () => Promise.reject(refusal) };
    await expect(r[route].handler(r.request(under))).rejects.toBe(refusal);
    expect(r.queued).toEqual([]);
    expect(r.written).toEqual([]);
    expect(r.calls).not.toContain('read');
  });
});

describe.each(['read', 'download'] as const)('the %s route between its own lookups', (route) => {
  it('refuses a record that is not the one that was authorized, and sends nothing', async () => {
    const r = await rig({ fileRecord: { sha256: 'f'.repeat(64) } });
    expect(await refusalOf(r[route].handler(r.request()))).toEqual({ code: 'EVIDENCE_PACK_DAMAGED', reason: undefined });
    expect(r.written).toEqual([]);
    expect(r.queued[0]).toMatchObject({ result: 'refused', detail: { evidencePackAccess: { cause: 'integrity' } } });
  });

  it('answers the same NOT_FOUND as an unknown id when the investigation is gone at the second check, and queues no identifier of the pack', async () => {
    const r = await rig({ hooks: { investigationIdentity: () => Promise.reject(Object.assign(new Error('gone'), { code: 'NOT_FOUND' })) } });
    const gone = await refusalOf(r[route].handler(r.request()));
    const unknown = await refusalOf(r[route].handler(r.request({}, 'nothing-here')));
    expect(gone).toEqual(unknown);
    expect(r.queued[0]).toMatchObject({ detail: { evidencePackAccess: { cause: 'not-found' } } });
    expect(r.queued[0]).not.toHaveProperty('sourceId');
    expect(r.queued[0]).not.toHaveProperty('resourceRef');
  });
});

describe.each(['read', 'download'] as const)('the %s route for a person the policy masks', (route) => {
  const masks = { policyMasks: async () => true };

  it('does not serve a pack that was not captured masked', async () => {
    const r = await rig({ hooks: masks });
    expect(await refusalOf(r[route].handler(r.request()))).toEqual({ code: 'ACCESS_DENIED', reason: 'pack-access-changed' });
    expect(r.written).toEqual([]);
    expect(r.queued[0]).toMatchObject({ result: 'denied', detail: { evidencePackAccess: { cause: 'unmasked-record' } } });
  });

  it('serves one that was captured masked', async () => {
    const r = await rig({ hooks: masks, profile: 'investigator-masked' });
    await expect(r[route].handler(r.request())).resolves.toBeDefined();
    expect(r.queued).toEqual([]);
  });
});

describe.each(['read', 'download'] as const)('the %s route when the refusal cannot be queued', (route) => {
  it('logs one warning that holds no value of the pack and leaves the refusal as it was', async () => {
    const warned: Record<string, unknown>[] = [];
    const r = await rig({ warned, hooks: { sourceReadable: async () => false, audit: { record: () => Promise.reject(new Error('the queue is down')) } } });
    expect(await refusalOf(r[route].handler(r.request()))).toEqual({ code: 'ACCESS_DENIED', reason: 'pack-access-changed' });
    expect(warned).toEqual([{ event: 'evidence.pack.refusal_not_queued', traceId: 't-1', message: expect.any(String) }]);
    expect(JSON.stringify(warned)).not.toMatch(/pack-1|inv-1|alpha|person-1/);
  });
});

describe('a stored pack read after what it was captured under has changed', () => {
  const refusedFor = async (route: 'read' | 'download', hooks: Partial<ExtensionRequest>) => {
    const r = await rig({ hooks });
    const answered = await r[route].handler(r.request()).then(() => 'answered', (error: unknown) => (error as { readonly code?: string }).code);
    expect(answered).toBe('ACCESS_DENIED');
    expect(r.calls).not.toContain('read');
    expect(r.written).toEqual([]);
  };

  it.each(['read', 'download'] as const)('refuses the %s to a person who may not read the source any more, whatever version they are under', async (route) => {
    await refusedFor(route, { sourceReadable: async () => false });
  });

  it.each(['read', 'download'] as const)('refuses the %s under another version of the policy than the pack was captured under', async (route) => {
    await refusedFor(route, { policyVersion: () => Promise.resolve('8') });
  });

  it.each(['read', 'download'] as const)('refuses the %s once the source of the investigation is another than the pack was captured from', async (route) => {
    await refusedFor(route, { investigationIdentity: async () => 'b'.repeat(64) });
  });
});

describe('a client that gives up', () => {
  it('causes no write and no answer when it has gone before the write is attempted', async () => {
    const r = await rig();
    const controller = new AbortController();
    controller.abort();
    await expect(r.read.handler(r.request({ signal: controller.signal }))).rejects.not.toBeInstanceOf(ExtensionRefusal);
    expect(r.written).toEqual([]);
  });

  it.each([['during', 'read'], ['during', 'download'], ['after', 'read'], ['after', 'download']] as const)('gets nothing when it goes %s the write, on the %s route, and the event stands', async (goesAt, route) => {
    const controller = new AbortController();
    const written: AuditEvent[] = [];
    const writer: AuditSink = {
      record: async (event) => {
        if (goesAt === 'during') controller.abort();
        written.push(event);
        if (goesAt === 'after') controller.abort();
      },
    };
    const r = await rig({ writer });
    await expect(r[route].handler(r.request({ signal: controller.signal }))).rejects.not.toBeInstanceOf(ExtensionRefusal);
    expect(written).toHaveLength(1);
  });
});

describe.each(['read', 'download'] as const)('the %s route for anyone but the maker of the pack', (route) => {
  it('answers as for an unknown id, though they may read the investigation', async () => {
    const r = await rig();
    expect(await refusalOf(r[route].handler(r.request({ principalId: 'person-2' })))).toEqual({ code: 'NOT_FOUND', reason: undefined });
    expect([r.calls, r.written]).toEqual([['readRecord'], []]);
    expect(r.queued).toEqual([expect.objectContaining({ result: 'refused', detail: { evidencePackAccess: { cause: 'not-found' } } })]);
    expect(r.queued[0]).not.toHaveProperty('resourceRef');
  });
});

describe.each(['read', 'download'] as const)('the %s route when the durable write rejects', (route) => {
  it('answers AUDIT_UNAVAILABLE for a client that is still there, and is a cancel for a client that went during the write', async () => {
    const rejecting: AuditSink = { record: () => Promise.reject(new Error('the writer is down')) };
    const there = await rig({ writer: rejecting });
    expect(await refusalOf(there[route].handler(there.request()))).toEqual({ code: 'AUDIT_UNAVAILABLE', reason: undefined });
    const controller = new AbortController();
    const aborting: AuditSink = { record: (_event, options) => new Promise<void>((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('aborted')))).then(() => undefined) };
    const gone = await rig({ writer: aborting });
    const pending = gone[route].handler(gone.request({ signal: controller.signal }));
    controller.abort();
    await expect(pending).rejects.not.toBeInstanceOf(ExtensionRefusal);
  });
});

describe('a store that is not ready', () => {
  it('answers EVIDENCE_UNAVAILABLE with the reason before any check of access', async () => {
    const r = await rig();
    const route = createPackReadRoute({ current: () => ({ ready: false, reason: 'key-not-configured' }), durable: () => undefined, logger: () => undefined });
    expect(await refusalOf(route.handler(r.request()))).toEqual({ code: 'EVIDENCE_UNAVAILABLE', reason: 'key-not-configured' });
    expect(r.queued).toEqual([]);
  });
});

describe('a pack whose stored copy was found changed', () => {
  it.each(['read', 'download'] as const)('is recorded once on a refused %s, however many times it is refused, and the answer is the same', async (route) => {
    const r = await rig({ damaged: true });
    expect(await refusalOf(r[route].handler(r.request()))).toEqual({ code: 'EVIDENCE_PACK_DAMAGED', reason: undefined });
    expect(await refusalOf(r[route].handler(r.request()))).toEqual({ code: 'EVIDENCE_PACK_DAMAGED', reason: undefined });
    expect([...(await r.store.findings(['pack-1']))]).toEqual(['pack-1']);
  });

  it('answers the same when the finding cannot be recorded, and logs without a value', async () => {
    const r = await rig({ damaged: true, findingFails: true });
    expect(await refusalOf(r.read.handler(r.request()))).toEqual({ code: 'EVIDENCE_PACK_DAMAGED', reason: undefined });
    expect(r.queued[0]).toMatchObject({ result: 'refused', detail: { evidencePackAccess: { cause: 'integrity' } } });
    expect([...(await r.store.findings(['pack-1']))]).toEqual([]);
  });

  it('is not recorded for a refusal of another cause', async () => {
    const r = await rig({ damaged: true, hooks: { sourceReadable: async () => false } });
    await refusalOf(r.read.handler(r.request()));
    expect([...(await r.store.findings(['pack-1']))]).toEqual([]);
  });
});

describe.each(['read', 'download'] as const)('the %s route for a person a type is hidden from', (route) => {
  type Asked = Parameters<NonNullable<ExtensionRequest['checkStored']>>;
  const answering = (result: 'checked' | 'unchecked', asked: Asked[] = []): Partial<ExtensionRequest> => ({
    checkStored: async (scope, copies) => (asked.push([scope, copies]), { restricted: true, sourceChanged: false, copies: [result] }),
  });
  const served = async (r: Awaited<ReturnType<typeof rig>>) => r[route].handler(r.request());

  it('asks about everything the pack names, the supports of a derived relationship among them, under the version it was captured under', async () => {
    const asked: Asked[] = [];
    const support = { sourceId: 'alpha', type: 'MADE_BY', from: 'gadget', to: 'gadget', stableId: 'r-support' };
    const derivedRef = { sourceId: 'alpha', derived: { ruleId: 'same', from: { sourceId: 'alpha', entityType: 'gadget', stableId: 'a' }, to: { sourceId: 'alpha', entityType: 'gadget', stableId: 'b' } } };
    const derivation = { ruleId: 'same', ruleVersion: 1, supportingEdgeRefs: [support] };
    const r = await rig({ hooks: answering('checked', asked), built: { elements: [{ kind: 'node', element: node('g-1') }, { kind: 'edge', element: { ...edge, ref: derivedRef, semantics: 'derived', evidenceRefs: [], derivation } }], evidence: [{ edgeRef: derivedRef, evidenceRefs: [], derivation }] } });
    await served(r);
    // the first asks only whether anything is hidden
    expect(asked.map(([, sets]) => sets.length)).toEqual([1, 1]);
    expect(asked[0]?.[1]).toEqual([{ entities: [], relationships: [] }]);
    const [scope, copies] = asked[1] ?? [];
    expect(scope).toEqual({ investigationId: 'inv-1', sourceId: 'alpha', madeUnder: '7', rejectUnfinished: true });
    expect(copies?.[0]?.entities.map((ref) => ref.stableId)).toEqual(['g-1', 'a', 'b']);
    expect(copies?.[0]?.relationships).toEqual(expect.arrayContaining([derivedRef, support]));
    expect(r.written).toHaveLength(1);
  });

  it('serves a pack that names no element, which the check could read nothing of', async () => {
    const r = await rig({ built: { elements: [], evidence: [] }, hooks: answering('unchecked') });
    await served(r);
    expect(r.written).toHaveLength(1);
    expect(r.queued).toEqual([]);
  });

  it('refuses a pack that names something no longer seen, sends nothing, records the cause and keeps the pack', async () => {
    const r = await rig({ hooks: answering('unchecked') });
    expect(await refusalOf(served(r))).toEqual({ code: 'ACCESS_DENIED', reason: 'pack-access-changed' });
    expect(r.queued).toEqual([expect.objectContaining({ result: 'denied', detail: { evidencePackAccess: { cause: 'held-elements' } } })]);
    expect(r.written).toEqual([]);
    expect(await r.store.readRecord('pack-1')).toBeDefined();
  });

  const count = { value: 3, quality: 'exact' as const, scope: 'coverage' };
  const aggregate = { sourceId: 'alpha', aggregate: { type: 'MADE_BY', from: edge.from, to: edge.to } };
  const stated: readonly (readonly [string, Partial<PackInput>])[] = [
    ['a number not yet retrieved', { manifest: { ...input().manifest, completeness: { partial: false, unavailableEvidenceRefs: [], notRetrieved: count } } }],
    ['the members of an aggregate', { elements: [{ kind: 'edge', element: { ...edge, ref: aggregate, semantics: 'stored', evidenceRefs: [], memberCount: count } }], evidence: [{ edgeRef: aggregate, evidenceRefs: [] }] }],
  ];
  it.each(stated)('refuses a pack that states %s, though everything it lists is still seen', async (_name, built) => {
    const r = await rig({ built, hooks: answering('checked') });
    expect(await refusalOf(served(r))).toEqual({ code: 'ACCESS_DENIED', reason: 'pack-access-changed' });
    expect(r.written).toEqual([]);
  });

  it('refuses a pack with a picture in the words of any lost access, changes nothing stored, and serves it where nothing is hidden', async () => {
    const r = await rig({ built: { viewImage: Buffer.from('a picture') } });
    const before = await r.store.readRecord('pack-1');
    expect(await refusalOf(r[route].handler(r.request(answering('checked'))))).toEqual({ code: 'ACCESS_DENIED', reason: 'pack-access-changed' });
    expect(await r.store.readRecord('pack-1')).toEqual(before);
    await r[route].handler(r.request());
    expect(r.written).toHaveLength(1);
  });

  it.each([...stated, ['a picture', { viewImage: Buffer.from('a picture') }] as const, ['a line this reader does not know', undefined] as const])('asks of no element of a pack that states %s, so that no source is read before it is refused', async (_name, built) => {
    const asked: Asked[] = [];
    const r = await rig({ ...(built === undefined ? { laterLine: true } : { built }), hooks: answering('checked', asked) });
    await refusalOf(served(r));
    expect(asked.map(([, copies]) => copies)).toEqual([[{ entities: [], relationships: [] }]]);
  });

  it('serves a pack whose count of what was not retrieved is unknown', async () => {
    const r = await rig({ hooks: answering('checked'), built: { manifest: { ...input().manifest, completeness: { partial: false, unavailableEvidenceRefs: [], notRetrieved: { quality: 'unknown', scope: 'coverage' } } } } });
    await served(r);
    expect(r.written).toHaveLength(1);
  });

  it.each([
    ['the source gives no answer', Object.assign(new Error('the source is unavailable'), { code: 'SOURCE_UNAVAILABLE' })],
    ['the read cannot be recorded', Object.assign(new Error('the sink is down'), { code: 'AUDIT_UNAVAILABLE' })],
  ])('sends nothing and passes the error on when %s', async (_name, failure) => {
    const r = await rig({ hooks: { checkStored: () => Promise.reject(failure) } });
    await expect(served(r)).rejects.toBe(failure);
    expect(r.written).toEqual([]);
    expect(r.queued).toEqual([]);
  });

  it('refuses a pack with a line this reader does not know, since what it names cannot be read again', async () => {
    const r = await rig({ laterLine: true, hooks: answering('checked') });
    expect(await refusalOf(served(r))).toEqual({ code: 'ACCESS_DENIED', reason: 'pack-access-changed' });
    expect(r.written).toEqual([]);
  });

  it.runIf(route === 'download')('serves a whole pack with a line this reader does not know to a person nothing is hidden from, as its file is unchanged', async () => {
    const r = await rig({ laterLine: true });
    await served(r);
    expect(r.written).toHaveLength(1);
  });

  it('reads nothing differently for a person nothing is hidden from, whatever the pack states', async () => {
    const r = await rig({ built: { manifest: { ...input().manifest, completeness: { partial: false, unavailableEvidenceRefs: [], notRetrieved: count } } } });
    await served(r);
    expect(r.written).toHaveLength(1);
  });
});

describe.each(['read', 'download'] as const)('the %s route when the policy cannot answer for the version', (route) => {
  it('is a fault: nothing is sent and no refusal is recorded', async () => {
    const r = await rig();
    const fault = Object.assign(new Error('the policy could not answer'), { code: 'INTERNAL_ERROR' });
    await expect(r[route].handler(r.request({ policyVersion: () => Promise.reject(fault) }))).rejects.toBe(fault);
    expect([r.calls.filter((call) => call === 'read'), r.queued, r.written]).toEqual([[], [], []]);
  });
});
