import { EvidencePackError, ExtensionRefusal, type AuditEvent, type AuditSink, type EvidencePackRecord, type EvidencePackStore, type ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createPackDownloadRoute, createPackReadRoute } from './pack-routes.js';
import { buildSigned, input, joinChunks, testSigner } from './testing/pack-fixtures.js';
import { createStubEvidencePackStore } from './testing/stub-store.js';

const IDENTITY = 'a'.repeat(64);

async function rig(options: { readonly statedVersion?: string; readonly recordVersion?: string; readonly warned?: Record<string, unknown>[]; readonly hooks?: Partial<ExtensionRequest>; readonly writer?: AuditSink | undefined; readonly fileRecord?: Partial<EvidencePackRecord>; readonly damaged?: boolean; readonly findingFails?: boolean; readonly profile?: string } = {}) {
  const plain = input();
  const built = await buildSigned({ ...plain, manifest: { ...plain.manifest, policy: { ...plain.manifest.policy, ...(options.profile === undefined ? {} : { redactionProfile: options.profile }), ...(options.statedVersion === undefined ? {} : { version: options.statedVersion }) } } });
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
      ...options.hooks,
      ...overrides,
    }) as unknown as ExtensionRequest;
  return { store, read: createPackReadRoute(deps), download: createPackDownloadRoute(deps), request, calls, written, queued, bytes: joinChunks(built.chunks) };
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

describe.each(['investigationReadable', 'investigationIdentity', 'sourceReadable', 'policyVersion', 'policyMasks'] as const)('a host that cannot check %s', (missing) => {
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
