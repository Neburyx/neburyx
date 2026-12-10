import { ExtensionRefusal, type AuditEvent, type AuditSink, type EvidencePackStore, type ExtensionRequest } from '@neburyx/contracts';
import { describe, expect, it } from 'vitest';
import { createPackDownloadRoute, createPackReadRoute } from './pack-routes.js';
import { buildSigned, input, joinChunks, testSigner } from './testing/pack-fixtures.js';
import { createStubEvidencePackStore } from './testing/stub-store.js';

const IDENTITY = 'a'.repeat(64);

async function rig(options: { readonly hooks?: Partial<ExtensionRequest>; readonly writer?: AuditSink | undefined } = {}) {
  const built = await buildSigned(input());
  const store = createStubEvidencePackStore();
  await store.append({ packId: 'pack-1', investigationId: 'inv-1', sourceId: 'alpha', createdBy: 'person-1', createdAtUtc: '2026-12-09T10:00:00.000Z', sha256: built.sha256, sourceIdentityHash: IDENTITY, policyVersion: '7' }, built.chunks);
  const calls: string[] = [];
  const counting: EvidencePackStore = { ...store, readRecord: (id) => (calls.push('readRecord'), store.readRecord(id)), read: (id) => (calls.push('read'), store.read(id)) };
  const written: AuditEvent[] = [];
  const queued: AuditEvent[] = [];
  const writer: AuditSink = { record: async (event) => void written.push(event) };
  const deps = { current: () => ({ ready: true as const, store: counting, signer: testSigner }), durable: () => ('writer' in options ? options.writer : writer), logger: () => undefined };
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
      policyVersion: () => '7',
      ...options.hooks,
      ...overrides,
    }) as unknown as ExtensionRequest;
  return { read: createPackReadRoute(deps), download: createPackDownloadRoute(deps), request, calls, written, queued, bytes: joinChunks(built.chunks) };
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

describe.each(['investigationReadable', 'investigationIdentity', 'sourceReadable', 'policyVersion'] as const)('a host that cannot check %s', (missing) => {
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
      expect(r.queued[0]).toMatchObject({ result: 'refused', detail: { evidencePackAccess: { cause: 'access-unchecked' } } });
      expect(r.written).toEqual([]);
    }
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

describe('a store that is not ready', () => {
  it('answers EVIDENCE_UNAVAILABLE with the reason before any check of access', async () => {
    const r = await rig();
    const route = createPackReadRoute({ current: () => ({ ready: false, reason: 'key-not-configured' }), durable: () => undefined, logger: () => undefined });
    expect(await refusalOf(route.handler(r.request()))).toEqual({ code: 'EVIDENCE_UNAVAILABLE', reason: 'key-not-configured' });
    expect(r.queued).toEqual([]);
  });
});
