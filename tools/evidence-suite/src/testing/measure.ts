import { cpus, arch, platform, release } from 'node:os';
import { performance } from 'node:perf_hooks';
import { createStubEvidencePackStore, testSigner } from '@neburyx/ee-evidence/testing';
import type { ExecuteCall, ExecuteOutcome } from '../../../../services/api/src/gate/executor.js';
import { AGGREGATE_SAMPLE_ID, AGGREGATE_SUMMARY_ID } from '../../../../services/api/src/gate/templates/aggregate-evidence.js';
import { DERIVED_EDGE_SUPPORT_ID } from '../../../../services/api/src/gate/templates/derived-edge-support.js';
import { MAX_EXPORT_AGGREGATES, MAX_EXPORT_ENTITIES, MAX_EXPORT_RELATIONSHIPS } from '../../../../services/api/src/exports/limits.js';
import { filesOf, runVerifier, textOf } from './pack-tools.js';
import { aggregateRef, aggregateSampleRow, derivedRef, el, endIdsOf, linkRef, SAME_GADGET_RULE, sameGadgetChain, startSuite } from './rig.js';

const DERIVED_SHARE = 40;
const widgetId = (index: number): string => `W-${String(index)}`;

const answer = (call: ExecuteCall): ExecuteOutcome | undefined => {
  const [from = '', to = ''] = endIdsOf(call);
  if (call.templateId === AGGREGATE_SAMPLE_ID) return { status: 'rows', rows: [aggregateSampleRow(from, to)] };
  if (call.templateId === AGGREGATE_SUMMARY_ID) return { status: 'rows', rows: [{ members: 4, first: null, last: null }] };
  if (call.templateId === DERIVED_EDGE_SUPPORT_ID) return { status: 'rows', rows: [sameGadgetChain(from, to)] };
  return undefined;
};

/** A view of exactly the three limits: 300 entities, 300 stored relationships, and 100 aggregates and derived relationships together. */
export function viewAtTheLimits(): { readonly entities: unknown[]; readonly edges: unknown[]; readonly aggregates: unknown[]; readonly derived: unknown[] } {
  const entities = Array.from({ length: MAX_EXPORT_ENTITIES }, (_unused, index) => el('widget', widgetId(index + 1)));
  const edges = Array.from({ length: MAX_EXPORT_RELATIONSHIPS }, (_unused, index) => linkRef(`L-${String(index + 1)}`));
  const aggregates = Array.from({ length: MAX_EXPORT_AGGREGATES - DERIVED_SHARE }, (_unused, index) => aggregateRef(widgetId(index + 1)));
  const derived = Array.from({ length: DERIVED_SHARE }, (_unused, index) => derivedRef('same-gadget', widgetId(index + 1), widgetId(index + 101)));
  return { entities, edges, aggregates, derived };
}

export interface Measurement {
  readonly requestMs: number;
  readonly signatureMs: number;
  readonly storeMs: number;
  readonly auditMs: number;
  readonly verifyMs: number;
  readonly sourceReads: number;
  readonly status: number;
  readonly verifyExit: number;
  readonly zipBytes: number;
  readonly fileBytes: Readonly<Record<string, number>>;
  readonly counts: unknown;
  readonly machine: string;
}

/** One capture of a view at the limits through the route, over a scripted source and the stub store, with the stages that can be told apart timed from outside. */
export async function measureCapture(): Promise<Measurement> {
  const timed = { signature: 0, store: 0, audit: 0 };
  const store = createStubEvidencePackStore();
  const timedStore = {
    ...store,
    append: async (...args: Parameters<typeof store.append>) => {
      const start = performance.now();
      try {
        return await store.append(...args);
      } finally {
        timed.store += performance.now() - start;
      }
    },
  };
  const signer = {
    keyId: testSigner.keyId,
    publicKeyPem: testSigner.publicKeyPem,
    sign: async (bytes: Uint8Array) => {
      const start = performance.now();
      try {
        return await testSigner.sign(bytes);
      } finally {
        timed.signature += performance.now() - start;
      }
    },
  };
  const wrapAudit = (sink: Parameters<NonNullable<Parameters<typeof startSuite>[0]>['wrapAudit'] & object>[0]) => ({
    record: async (...args: Parameters<typeof sink.record>) => {
      const start = performance.now();
      try {
        await sink.record(...args);
      } finally {
        timed.audit += performance.now() - start;
      }
    },
  });
  const suite = await startSuite({
    store: timedStore,
    signer,
    wrapAudit,
    rig: {
      widgets: (id) => /^W-\d+$/.test(id),
      links: Array.from({ length: MAX_EXPORT_RELATIONSHIPS }, (_unused, index) => `L-${String(index + 1)}`),
      linkFrom: (id) => widgetId(Number(id.slice(2))),
      derived: [SAME_GADGET_RULE],
      answer,
    },
  });
  const investigation = await suite.rig.open();
  const before = suite.rig.executor.calls.length;
  const start = performance.now();
  const response = await suite.capture(investigation.id, viewAtTheLimits());
  const requestMs = performance.now() - start;
  const sourceReads = suite.rig.executor.calls.length - before;
  const created = response.statusCode === 201 ? ((response.json() as { packId: string }).packId) : undefined;
  const stored = created === undefined ? undefined : await store.read(created);
  const bytes = stored?.bytes ?? new Uint8Array();
  const verifyStart = performance.now();
  const verdict = await runVerifier(bytes, suite.publicKeyPem);
  const verifyMs = performance.now() - verifyStart;
  await suite.rig.stop();
  return {
    requestMs,
    signatureMs: timed.signature,
    storeMs: timed.store,
    auditMs: timed.audit,
    verifyMs,
    sourceReads,
    status: response.statusCode,
    verifyExit: verdict.exit,
    zipBytes: bytes.byteLength,
    fileBytes: Object.fromEntries(filesOf(bytes).map((file) => [file.name, file.bytes.byteLength])),
    counts: bytes.byteLength === 0 ? undefined : (JSON.parse(textOf(bytes, 'manifest.json')) as { counts: unknown }).counts,
    machine: `${platform()} ${release()} ${arch()}, ${cpus()[0]?.model ?? 'unknown CPU'} x ${String(cpus().length)}, Node ${process.version}`,
  };
}
