import { rmSync } from 'node:fs';
import { evidencePackCreatedSchema, type AuditEvent, type AuditSink, type EvidencePackStore, type EvidenceUnavailableReason, type ProfileExtension } from '@neburyx/contracts';
import { createCaptureRoute, createListRoutes, createPackDownloadRoute, createPackReadRoute, type PackSigner } from '@neburyx/ee-evidence';
import { createStubEvidencePackStore, testPublicKeyPem, testSigner } from '@neburyx/ee-evidence/testing';
import { checkedAuditSink } from '@neburyx/contracts/testing';
import { exportWebRoot, startExportRig, type ExportRigOptions } from '../../../../services/api/src/testing/export-rig.js';

export { el, linkRef } from '../../../../services/api/src/testing/export-rig.js';

export const removeWebRoot = (): void => rmSync(exportWebRoot, { recursive: true, force: true });

const json = { 'content-type': 'application/json' };

export interface SuiteSetup {
  readonly unavailable?: Exclude<EvidenceUnavailableReason, 'not-in-this-edition'>;
  readonly store?: EvidencePackStore;
  readonly signer?: PackSigner;
  readonly publicKeyPem?: string;
  readonly auditFails?: boolean;
  /** Wraps the sink that receives the audit events, to time a write. */
  readonly wrapAudit?: (sink: AuditSink) => AuditSink;
  /** A build with no evidence code at all: no extension is mounted. */
  readonly noExtension?: boolean;
  readonly rig?: ExportRigOptions;
}

/** The real API with the capture route over a scripted source, a store behind the seam and the audit events it wrote. */
export async function startSuite(setup: SuiteSetup = {}) {
  const store = setup.store ?? createStubEvidencePackStore();
  const signer = setup.signer ?? testSigner;
  const audits: AuditEvent[] = [];
  const audit: AuditSink = checkedAuditSink<AuditSink>({
    record: (event) => {
      if (setup.auditFails === true) return Promise.reject(new Error('the writer is down'));
      audits.push(event);
      return Promise.resolve();
    },
  });
  const sink = setup.wrapAudit === undefined ? audit : setup.wrapAudit(audit);
  const current = () => (setup.unavailable === undefined ? ({ ready: true, store, signer } as const) : ({ ready: false, reason: setup.unavailable } as const));
  const readDeps = { current, durable: () => sink, logger: () => undefined };
  const extension: ProfileExtension = {
    name: 'evidence',
    routeGroups: [
      {
        routes: [
          createCaptureRoute({ current, audit: () => sink }),
          createPackReadRoute(readDeps),
          createPackDownloadRoute(readDeps),
          ...createListRoutes({ current: () => (setup.unavailable === undefined ? { ready: true, store } : { ready: false, reason: setup.unavailable }), retentionDays: () => undefined }),
        ],
      },
    ],
    evidencePacks: () => (setup.unavailable === undefined ? store : { ...store, availability: () => ({ available: false, reason: setup.unavailable as Exclude<EvidenceUnavailableReason, 'not-in-this-edition'> }) }),
  };
  const rig = await startExportRig({ ...(setup.noExtension === true ? {} : { extension }), ...setup.rig });
  let sequence = 0;
  const capture = (investigationId: string, body: unknown) =>
    rig.app.inject({ method: 'POST', url: `/v1/investigations/${investigationId}/evidence-packs`, headers: { ...json, 'idempotency-key': `suite-key-${String((sequence += 1)).padStart(8, '0')}-abc` }, payload: JSON.stringify(body) });
  /** Captures the view and returns the stored bytes with the answer. */
  const captured = async (body: unknown, existing?: { readonly id: string }) => {
    const investigation = existing ?? (await rig.open());
    const response = await capture(investigation.id, body);
    if (response.statusCode !== 201) throw new Error(`the capture answered ${String(response.statusCode)}: ${response.body}`);
    const created = evidencePackCreatedSchema.parse(response.json());
    const stored = await store.read(created.packId);
    if (stored === undefined) throw new Error('the pack is not stored');
    return { created, bytes: stored.bytes, investigation };
  };
  return { rig, store, audits, capture, captured, publicKeyPem: setup.publicKeyPem ?? testPublicKeyPem };
}

export { aggregateRef, aggregateSampleRow, derivedRef, endIdsOf, SAME_GADGET_RULE, sameGadgetChain } from '../../../../services/api/src/testing/export-rig.js';
