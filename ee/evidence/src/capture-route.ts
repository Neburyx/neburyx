import { randomUUID } from 'node:crypto';
import {
  checkPng,
  EVIDENCE_PACK_CAPTURE_URL,
  MAX_VIEW_IMAGE_BYTES,
  EvidencePackError,
  EvidenceUnavailableError,
  evidencePackCaptureParamsSchema,
  evidencePackCaptureRequestSchema,
  evidencePackCreatedSchema,
  ExtensionRefusal,
  type AuditEvent,
  type AuditSink,
  type EvidencePackCreated,
  type EvidencePackStore,
  type EvidenceUnavailableReason,
  type ExtensionLogger,
  type ExtensionRequest,
  type ExtensionRoute,
  rethrowRulesFailure,
} from '@neburyx/contracts';
import { assemblePack } from './assemble-pack.js';
import type { PackSigner } from './signer.js';

/** The body of a capture: the picture as base64 text and the references around it. */
export const EVIDENCE_PACK_CAPTURE_BODY_LIMIT = 12_582_912;
/** The action the audit event of a capture is written under. */
export const CAPTURE_AUDIT_ACTION = 'evidence.pack.create';
/** The build carries no version of its own to write into a pack. */
const GENERATOR_VERSION = 'unversioned';

type Reason = Exclude<EvidenceUnavailableReason, 'not-in-this-edition'>;

/** What the route needs from the extension, read at each call because the stores are opened after the routes are made. */
export interface CaptureDeps {
  /** The store and the signer when packs are ready; otherwise the reason they are not. */
  readonly current: () => { readonly ready: true; readonly store: EvidencePackStore; readonly signer: PackSigner } | { readonly ready: false; readonly reason: Reason };
  /** The writer that takes an event in the transaction of the pack's record. */
  readonly audit: () => AuditSink | undefined;
  /** Where the warning goes when the event of a refusal could not be queued. */
  readonly logger?: () => ExtensionLogger | undefined;
  readonly clock?: () => Date;
  readonly newId?: () => string;
}

/** The event of a capture refused for the person's role or access, through the queue: the refusal releases nothing, so it is never withheld for its event. */
async function recordRefusal(request: ExtensionRequest, deps: CaptureDeps, cause: 'role' | 'grant'): Promise<void> {
  const { investigation } = request;
  const event: AuditEvent = {
    actorId: request.principalId,
    actorRole: request.principalRole,
    action: CAPTURE_AUDIT_ACTION,
    result: 'denied',
    traceId: request.traceId,
    ...(investigation === undefined ? {} : { sourceId: investigation.sourceId, resourceType: 'investigation', resourceRef: investigation.id }),
    detail: { evidencePackAccess: { cause } },
  };
  const refusalAudit = request.audit;
  try {
    await refusalAudit.record(event);
  } catch {
    deps.logger?.()?.warn({ event: 'evidence.pack.refusal_not_queued', traceId: request.traceId }, 'the event of a refused pack call could not be queued');
  }
}

/** The bytes of a base64 text that is canonical, or undefined for text that is not (padding wrong, stray bits, a length no base64 text has). */
function bytesOfCanonicalBase64(text: string): Uint8Array | undefined {
  if (text.length % 4 !== 0) return undefined;
  const bytes = Buffer.from(text, 'base64');
  return bytes.length <= MAX_VIEW_IMAGE_BYTES && bytes.toString('base64') === text ? bytes : undefined;
}

/** The refusal of a capture that fails before the audit: never a path, a key or a value. */
class CaptureCancelled extends Error {}
class CaptureAuditFailed extends Error {}

function principalRefOf(request: ExtensionRequest): string {
  const signed = request.signText?.(`evidence-principal:${request.principalId}`);
  if (signed === undefined) throw new Error('no key to reference the person with');
  return signed;
}

/** Captures the view the request names as one signed pack, stored with its audit event in one transaction. */
export function createCaptureRoute(deps: CaptureDeps): ExtensionRoute {
  const now = deps.clock ?? (() => new Date());
  const newId = deps.newId ?? randomUUID;
  return {
    method: 'POST',
    url: EVIDENCE_PACK_CAPTURE_URL,
    permission: 'principal',
    params: evidencePackCaptureParamsSchema,
    investigation: { param: 'id', missing: 'NOT_FOUND' },
    requestSchema: evidencePackCaptureRequestSchema,
    bodyLimit: EVIDENCE_PACK_CAPTURE_BODY_LIMIT,
    responseSchema: evidencePackCreatedSchema,
    successStatus: 201,
    answerTags: 'investigation',
    idempotent: {
      restricted: 'facts',
      commits: true,
      sourceOf: (_body, investigation) => {
        if (investigation === undefined) throw new Error('the capture route has no investigation');
        return investigation.sourceId;
      },
      recheck: async (request) => {
        if (request.principalRole !== 'administrator' && request.principalRole !== 'investigator') {
          await recordRefusal(request, deps, 'role');
          return false;
        }
        if (!deps.current().ready || request.investigation === undefined || request.investigationReadable === undefined) return 'unavailable';
        try {
          await request.investigationReadable(request.investigation.id, request.investigation.sourceId);
          return true;
        } catch (error) {
          rethrowRulesFailure(error);
          // the source was judged before this: what is left is an investigation gone or changed, which is no refusal of access
          return 'unavailable';
        }
      },
    },
    async handler(request): Promise<EvidencePackCreated> {
      const role = request.principalRole;
      if (role !== 'administrator' && role !== 'investigator') {
        await recordRefusal(request, deps, 'role');
        throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
      }
      const held = deps.current();
      if (!held.ready) throw new ExtensionRefusal({ code: 'EVIDENCE_UNAVAILABLE', reason: held.reason });
      const { investigation, readCapture } = request;
      if (investigation === undefined || readCapture === undefined) throw new Error('the capture route is not wired');
      const body = evidencePackCaptureRequestSchema.parse(request.body);
      const mask = body.mask === true;
      let viewImage: Uint8Array | undefined;
      if (body.viewImage !== undefined) {
        // the picture is judged before the first read of the source, so a refused one costs no read
        viewImage = bytesOfCanonicalBase64(body.viewImage);
        const checked = viewImage === undefined ? undefined : checkPng(viewImage);
        if (viewImage === undefined || checked === undefined || !checked.ok) throw new ExtensionRefusal({ code: 'INVALID_REQUEST', reason: 'view-image-refused' });
      }
      const view = await readCapture({ investigationId: investigation.id, sourceId: investigation.sourceId, mask }, { entities: body.entities, edges: body.edges, aggregates: body.aggregates, derived: body.derived });
      // drawn by a client that had not asked for the mask the read was made with: it may show what the pack must not
      const drawnUnmasked = view.masked && (!mask || request.maskRaised === true);
      if (drawnUnmasked) viewImage = undefined;
      // the canvas draws counts of what a view does not list, and nothing can take one out of a picture: a person a type is hidden from gets none
      if (view.restricted === true) viewImage = undefined;
      const createdAt = now();
      const packId = newId();
      const built = await assemblePack(
        {
          packId,
          investigationId: investigation.id,
          sourceId: investigation.sourceId,
          capturedAtUtc: createdAt.toISOString(),
          view,
          policyVersion: view.policyVersion,
          principalRef: principalRefOf(request),
          masked: view.masked,
          generatorVersion: GENERATOR_VERSION,
          ...(viewImage === undefined ? {} : { viewImage }),
        },
        held.signer,
      );
      const writer = deps.audit();
      if (writer === undefined) throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
      let sourceLost = false;
      try {
        const record = await held.store.append(
          { packId, investigationId: investigation.id, sourceId: investigation.sourceId, createdBy: request.principalId, createdAtUtc: createdAt.toISOString(), sha256: built.sha256, sourceIdentityHash: view.sourceIdentityHash, policyVersion: view.policyVersion },
          built.chunks,
          async (stored, transaction) => {
            // the rules of the source, or the person's grant of it, may have changed since it was read: the record is rolled back then
            if ((await request.sourceReadable?.(investigation.sourceId)) === false) {
              sourceLost = true;
              throw new ExtensionRefusal({ code: 'ACCESS_DENIED' });
            }
            // looked at with the file written and the row inserted, so that a refusal keeps neither and the answer which says no pack was kept is true
            await request.confirmBeforeKeeping?.('pack-binding-changed');
            // the event is written in the transaction of the record: it commits with it or the record is rolled back
            try {
              await writer.record(
                {
                  actorId: request.principalId,
                  actorRole: role,
                  action: CAPTURE_AUDIT_ACTION,
                  result: 'success',
                  sourceId: investigation.sourceId,
                  resourceType: 'investigation',
                  resourceRef: investigation.id,
                  traceId: request.traceId,
                  detail: { evidencePack: { packId: stored.packId, sha256: stored.sha256, nodes: built.manifest.counts.nodes, edges: built.manifest.counts.edges, sizeBytes: stored.sizeBytes } },
                },
                { signal: request.signal, ...(transaction === undefined ? {} : { transaction }) },
              );
            } catch {
              throw new CaptureAuditFailed();
            }
            if (request.signal.aborted) throw new CaptureCancelled();
          },
        );
        return { packId: record.packId, sha256: record.sha256, sizeBytes: record.sizeBytes, createdAtUtc: record.createdAtUtc };
      } catch (error) {
        // the person look of the answer does not run for a refusal, so the route records this one
        if (sourceLost) await recordRefusal(request, deps, 'grant');
        if (error instanceof CaptureAuditFailed) throw new ExtensionRefusal({ code: 'AUDIT_UNAVAILABLE' });
        if (error instanceof EvidenceUnavailableError) throw new ExtensionRefusal({ code: 'EVIDENCE_UNAVAILABLE', reason: error.reason === 'not-in-this-edition' ? 'not-configured' : error.reason });
        if (error instanceof EvidencePackError && error.code === 'duplicate') throw new ExtensionRefusal({ code: 'CONFLICT', reason: 'pack-id-taken' });
        // a cancel, an invalid record, a failed integrity check or an I/O failure: nothing was kept, and the answer says nothing of why
        throw error;
      }
    },
  };
}
