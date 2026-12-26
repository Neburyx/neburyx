import {
  EVIDENCE_PACK_DOWNLOAD_URL,
  EVIDENCE_PACK_READ_URL,
  EvidencePackError,
  EvidenceUnavailableError,
  ExtensionRefusal,
  evidencePackFileSchema,
  evidencePackFilename,
  evidencePackReadParamsSchema,
  evidencePackReadQuerySchema,
  evidencePackSummarySchema,
  summaryManifestOf,
  type AuditEvent,
  type AuditSink,
  type EvidencePackDetail,
  type EvidencePackRecord,
  type EvidencePackStore,
  type EvidencePackSummary,
  type EvidenceUnavailableReason,
  type ExtensionLogger,
  type ExtensionRequest,
  type ExtensionRoute,
  sourceVersionNow,
} from '@neburyx/contracts';
import { REDACTION_PROFILE } from './assemble-pack.js';
import { openStoredPack, type StoredPack } from './open-stored-pack.js';
import { packContentsOf, packDetailOf, packHeldOf } from './pack-detail.js';
import type { PackSigner } from './signer.js';

/** The actions the events of a read and of a download of a stored pack are written under. */
export const READ_AUDIT_ACTION = 'evidence.pack.read';
export const DOWNLOAD_AUDIT_ACTION = 'evidence.pack.download';

type Reason = Exclude<EvidenceUnavailableReason, 'not-in-this-edition'>;
type Action = typeof READ_AUDIT_ACTION | typeof DOWNLOAD_AUDIT_ACTION;
type Cause = 'not-found' | 'grant' | 'role' | 'policy-version' | 'source-changed' | 'access-unchecked' | 'integrity' | 'legacy-record' | 'unmasked-record' | 'held-elements';

/** What the routes need from the extension, read at each call because the stores are opened after the routes are made. */
export interface PackRoutesDeps {
  /** The store and the signer when packs are ready; otherwise the reason they are not. */
  readonly current: () => { readonly ready: true; readonly store: EvidencePackStore; readonly signer: PackSigner } | { readonly ready: false; readonly reason: Reason };
  /** The writer that stores an event before anything is sent. */
  readonly durable: () => AuditSink | undefined;
  /** Where the warning goes when the event of a refusal could not be queued. */
  readonly logger: () => ExtensionLogger | undefined;
}

/** The client gave up: nothing is written for it and nothing is sent. */
class PackReadCancelled extends Error {}

const hasCode = (error: unknown): error is { readonly code: string } => error instanceof Error && typeof Reflect.get(error, 'code') === 'string';

/** Everything a person is allowed to be told of a refusal of their own access: one reason for the person's own access, one for the source. */
const accessRefusal = (reason: 'pack-access-changed' | 'pack-source-changed'): ExtensionRefusal => new ExtensionRefusal({ code: 'ACCESS_DENIED', reason });
const causeRefusals: Readonly<Record<Cause, () => ExtensionRefusal>> = {
  'not-found': () => new ExtensionRefusal({ code: 'NOT_FOUND' }),
  grant: () => accessRefusal('pack-access-changed'),
  role: () => accessRefusal('pack-access-changed'),
  'policy-version': () => accessRefusal('pack-access-changed'),
  'access-unchecked': () => accessRefusal('pack-access-changed'),
  'legacy-record': () => accessRefusal('pack-access-changed'),
  'unmasked-record': () => accessRefusal('pack-access-changed'),
  'held-elements': () => accessRefusal('pack-access-changed'),
  'source-changed': () => accessRefusal('pack-source-changed'),
  integrity: () => new ExtensionRefusal({ code: 'EVIDENCE_PACK_DAMAGED' }),
};

const sameRecord = (first: EvidencePackRecord, second: EvidencePackRecord): boolean => {
  const keys = new Set([...Object.keys(first), ...Object.keys(second)]) as Set<keyof EvidencePackRecord>;
  return [...keys].every((key) => first[key] === second[key]);
};

/**
 * Checks the caller's access to a stored pack and opens it, in the order every answer keeps: the store is ready, the host can check access at all, the record exists, the investigation is the caller's and of the pack's source, the
 * caller still has the grant and a role that may read packs, the source is the one the pack was captured from and the policy version is the one it was captured under (all before any byte of the file is read), and then the whole
 * file is read once and checked. Every refusal is queued as an event with its cause, and its answer names the cause to no one. Rejects with `PackReadCancelled` when the client has gone.
 */
async function openFor(request: ExtensionRequest, deps: PackRoutesDeps, action: Action): Promise<StoredPack & { readonly detail?: EvidencePackDetail }> {
  const refusalAudit = request.audit;
  const refuse = async (cause: Cause, record?: EvidencePackRecord, recordsFinding = true): Promise<never> => {
    const event: AuditEvent = {
      actorId: request.principalId,
      actorRole: request.principalRole,
      action,
      // an unknown pack and a damaged one say nothing of the person's access
      result: cause === 'not-found' || cause === 'integrity' ? 'refused' : 'denied',
      traceId: request.traceId,
      // an unknown pack and one that is not the caller's leave the same event: the cause, and nothing of any pack
      ...(record === undefined || cause === 'not-found' ? {} : { sourceId: record.sourceId, resourceType: 'investigation', resourceRef: record.investigationId }),
      detail: { evidencePackAccess: { cause } },
    };
    try {
      await refusalAudit.record(event);
    } catch {
      deps.logger()?.warn({ event: 'evidence.pack.refusal_not_queued', traceId: request.traceId }, 'the event of a refused pack call could not be queued');
    }
    if (cause === 'integrity' && record !== undefined && recordsFinding) {
      // the list shows the pack as changed from now on; a failed write changes nothing of the answer
      try {
        const held = deps.current();
        if (held.ready) await held.store.recordFinding(record.packId);
      } catch {
        deps.logger()?.warn({ event: 'evidence.pack.finding_not_recorded', traceId: request.traceId }, 'the finding of a changed pack could not be recorded');
      }
    }
    throw causeRefusals[cause]();
  };

  const held = deps.current();
  if (!held.ready) throw new ExtensionRefusal({ code: 'EVIDENCE_UNAVAILABLE', reason: held.reason });
  const { investigationReadable, investigationIdentity, sourceReadable, policyVersion, policyMasks, checkStored } = request;
  const { id } = evidencePackReadParamsSchema.parse(request.params);
  // a host that cannot check access answers every id the same, before anything is looked up
  if (investigationReadable === undefined || investigationIdentity === undefined || sourceReadable === undefined || policyVersion === undefined || policyMasks === undefined || checkStored === undefined) return refuse('access-unchecked');

  let record: EvidencePackRecord | undefined;
  try {
    record = await held.store.readRecord(id);
  } catch (error) {
    if (error instanceof EvidenceUnavailableError) throw new ExtensionRefusal({ code: 'EVIDENCE_UNAVAILABLE', reason: error.reason === 'not-in-this-edition' ? 'not-configured' : error.reason });
    throw error;
  }
  if (record === undefined) return refuse('not-found');

  try {
    await investigationReadable(record.investigationId, record.sourceId);
  } catch (error) {
    if (hasCode(error) && error.code === 'NOT_FOUND') return refuse('not-found');
    if (hasCode(error) && error.code === 'CONFLICT') return refuse('source-changed', record);
    throw error;
  }
  if (!(await sourceReadable(record.sourceId))) return refuse('grant', record);
  if (request.principalRole !== 'administrator' && request.principalRole !== 'investigator') return refuse('role', record);

  let identity: string;
  try {
    identity = await investigationIdentity(record.investigationId, record.sourceId);
  } catch (error) {
    if (hasCode(error) && error.code === 'NOT_FOUND') return refuse('not-found');
    if (hasCode(error) && error.code === 'CONFLICT') return refuse('source-changed', record);
    throw error;
  }
  if (record.sourceIdentityHash === null || record.sourceIdentityHash !== identity) return refuse('source-changed', record);
  const livePolicy = await sourceVersionNow(request, record.sourceId);
  if (livePolicy === undefined) {
    // a version that cannot be had may be a refusal by the rules of the source, which is no decision about the person: asked again, it is let through and no denial is recorded
    await sourceReadable(record.sourceId);
    return refuse('access-unchecked', record);
  }
  if (record.policyVersion === null || record.policyVersion !== livePolicy) return refuse('policy-version', record);
  // a row from before the whole-file hash was kept cannot be proved whole, so it is not served
  if (record.zipSha256 === null) return refuse('legacy-record', record);

  let opened: StoredPack | undefined;
  try {
    opened = await openStoredPack(held.store, held.signer, id);
  } catch (error) {
    if (error instanceof EvidenceUnavailableError) throw new ExtensionRefusal({ code: 'EVIDENCE_UNAVAILABLE', reason: error.reason === 'not-in-this-edition' ? 'not-configured' : error.reason });
    if (error instanceof EvidencePackError && error.code === 'integrity') return refuse('integrity', record);
    throw error;
  }
  if (opened === undefined) return refuse('not-found');
  // what was authorized is what is served: a record that changed between the two reads is refused
  if (!sameRecord(record, opened.record)) return refuse('integrity', record);
  // a pack that was not captured masked is not handed to a person the policy masks, unless this call asked for its values and may have them
  if (opened.manifest.policy.redactionProfile !== REDACTION_PROFILE.masked && (await policyMasks()) && !((await request.revealValues?.(record.sourceId)) ?? false)) return refuse('unmasked-record', record, false);
  // for a person a type is hidden from, what the pack names is read again, after it is proved whole: a pack that names something no longer seen is kept and not served
  const scope = { investigationId: record.investigationId, sourceId: record.sourceId, madeUnder: record.policyVersion, rejectUnfinished: true };
  // a check that names no element reads nothing and says whether anything is hidden, so a pack that cannot be checked is refused the same whatever the source would answer
  const hidden = await checkStored(scope, [{ entities: [], relationships: [] }]);
  if (hidden.sourceChanged) return refuse('source-changed', record);
  // parsed once, and only where a check or the summary reads it
  let parsed: ReturnType<typeof packContentsOf> | undefined;
  const contents = (): ReturnType<typeof packContentsOf> => (parsed ??= packContentsOf(opened.bytes));
  if (hidden.restricted) {
    // a file with a line this reader does not know names nothing that can be checked
    let named: ReturnType<typeof packHeldOf> | undefined;
    try {
      named = packHeldOf(opened.bytes, opened.manifest, contents());
    } catch {
      named = undefined;
    }
    if (named === undefined || named.statesUnlistedCount) return refuse('held-elements', record);
    const answer = await checkStored(scope, [named.elements]);
    if (answer.sourceChanged) return refuse('source-changed', record);
    // a pack that names no element has nothing the check could read
    const { entities, relationships } = named.elements;
    if (answer.restricted && answer.copies[0] !== 'checked' && entities.length + relationships.length > 0) return refuse('held-elements', record);
  }
  if (action !== READ_AUDIT_ACTION) return opened;
  // a file that passed its hashes but holds a line this reader does not know is refused the same way, and is not recorded as a changed copy
  try {
    return { ...opened, detail: packDetailOf(opened.bytes, opened.manifest, contents()) };
  } catch {
    return refuse('integrity', record, false);
  }
}

/** Stores the event of a served pack on the durable writer and waits for it: with none, or when it cannot be stored, nothing is sent. A client that has gone before the write is attempted causes none; one that goes during it or after gets nothing. */
async function storeSuccess(request: ExtensionRequest, deps: PackRoutesDeps, action: Action, opened: StoredPack): Promise<void> {
  if (request.signal.aborted) throw new PackReadCancelled();
  const writer = deps.durable();
  if (writer === undefined) throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
  try {
    await writer.record(
      {
        actorId: request.principalId,
        actorRole: request.principalRole,
        action,
        result: 'success',
        sourceId: opened.record.sourceId,
        resourceType: 'investigation',
        resourceRef: opened.record.investigationId,
        traceId: request.traceId,
        detail: { evidencePackAccess: { packId: opened.record.packId, sha256: opened.record.sha256, sizeBytes: opened.record.sizeBytes } },
      },
      { signal: request.signal },
    );
  } catch {
    // a write that stopped because the client went is a cancel; a write that failed for a client that is still there is not
    if (request.signal.aborted) throw new PackReadCancelled();
    throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
  }
  if (request.signal.aborted) throw new PackReadCancelled();
}

/** Each call is checked again, so nothing of an answer may be cached. */
function markPrivate(request: ExtensionRequest): void {
  request.setResponseHeader?.('Cache-Control', 'no-store');
  request.setResponseHeader?.('X-Content-Type-Options', 'nosniff');
}

export function createPackReadRoute(deps: PackRoutesDeps): ExtensionRoute {
  return {
    method: 'GET',
    url: EVIDENCE_PACK_READ_URL,
    changesOnRead: true,
    permission: 'principal',
    params: evidencePackReadParamsSchema,
    query: evidencePackReadQuerySchema,
    responseSchema: evidencePackSummarySchema,
    answerTags: 'answer',
    lostAccessReason: 'pack-access-changed',
    refusalAction: READ_AUDIT_ACTION,
    async handler(request): Promise<EvidencePackSummary> {
      const opened = await openFor(request, deps, READ_AUDIT_ACTION);
      await storeSuccess(request, deps, READ_AUDIT_ACTION, opened);
      markPrivate(request);
      const { record } = opened;
      return { status: 'stored', packId: record.packId, investigationId: record.investigationId, sourceId: record.sourceId, createdAtUtc: record.createdAtUtc, sizeBytes: record.sizeBytes, sha256: record.sha256, detail: opened.detail ?? packDetailOf(opened.bytes, opened.manifest), manifest: summaryManifestOf(opened.manifest) };
    },
  };
}

export function createPackDownloadRoute(deps: PackRoutesDeps): ExtensionRoute {
  return {
    method: 'GET',
    url: EVIDENCE_PACK_DOWNLOAD_URL,
    changesOnRead: true,
    permission: 'principal',
    params: evidencePackReadParamsSchema,
    query: evidencePackReadQuerySchema,
    responseSchema: evidencePackFileSchema,
    download: true,
    lostAccessReason: 'pack-access-changed',
    refusalAction: DOWNLOAD_AUDIT_ACTION,
    async handler(request): Promise<{ readonly bytes: Uint8Array; readonly filename: string; readonly mediaType: 'application/zip' }> {
      const opened = await openFor(request, deps, DOWNLOAD_AUDIT_ACTION);
      await storeSuccess(request, deps, DOWNLOAD_AUDIT_ACTION, opened);
      markPrivate(request);
      return { bytes: opened.bytes, filename: evidencePackFilename(opened.record.packId), mediaType: 'application/zip' };
    },
  };
}
