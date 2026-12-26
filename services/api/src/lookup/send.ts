import { COMMUNITY_POLICY_VERSION, LOOKUP_APPROVAL_MINUTES, sameAllowance, type AnswerTags, type AuditEvent, type LookupDispatchState, type LookupOutcome, type LookupSendRequest, type LookupSendResponse, type LookupUnavailableCode, LOOKUP_UNAVAILABLE_CODES } from '@neburyx/contracts';
import type { LookupApprovalStore } from '../db/lookup-approvals-repository.js';
import type { InvestigationStore } from '../db/investigations-repository.js';
import type { EntityReader } from '../entities/entity-reader.js';
import type { PlannedFrom } from '../gate/types.js';
import { AppError } from '../errors.js';
import { sourceStateOf, type ChangeCall } from '../investigations/investigation-service.js';
import { readOnlyStatusOf } from '../investigations/read-only.js';
import type { SourceAccess } from '../investigations/source-access.js';
import type { MappingModel } from '../mapping/model.js';
import type { RequestRelease } from '../identity/release-check.js';
import { identityHashOf } from '../registry/identity-hash.js';
import type { AuditSink, Principal } from '../seams/seams.js';
import { openApproval, sourceMarkOf, type Approval } from './approval.js';
import { buildPayload } from './payload.js';
import type { LookupRegistry } from './registry.js';
import { shownItems } from './result-text.js';
import type { LookupRunning } from './running.js';
import { createLookupProvider, LookupCancelled, type LookupTransport } from './transport.js';

const SEND_AUDIT_ACTION = 'lookup.send';
const OUTCOME_AUDIT_ACTION = 'lookup.outcome';
const UNCONFIRMED_AUDIT_ACTION = 'lookup.unconfirmed';
const APPROVAL_AUDIT_ACTION = 'lookup.approval';
const unavailableCodeOf = (code: string): LookupUnavailableCode => LOOKUP_UNAVAILABLE_CODES.find((known) => known === code) ?? 'destination-unavailable';

interface Call {
  readonly traceId: string;
  readonly principal: Principal;
  readonly signal: AbortSignal;
}

export interface LookupSender {
  send(call: Call & { readonly request: LookupSendRequest; readonly release?: RequestRelease }): Promise<LookupSendResponse>;
  /** Uses an approval up so it can never be sent; nothing leaves. */
  deny(call: ChangeCall & { readonly traceId: string; readonly principal: Principal; readonly approvalToken: string }): Promise<void>;
}

interface Deps {
  readonly registry: LookupRegistry;
  readonly mapping: MappingModel;
  readonly store: Pick<InvestigationStore, 'readInvestigation'> & LookupApprovalStore;
  readonly entities: EntityReader;
  /** Asked for what is written or sent of a source with no read of it: it refuses where this process may not serve the source by its rules. */
  readonly access: Pick<SourceAccess, 'require' | 'requireView' | 'sourceVersion'>;
  /** Throws where the recorded type rules of the source stop this process. Unlike `access.sourceVersion` it asks no decision. */
  readonly confirmRules: (sourceId: string) => Promise<void>;
  /** What the answer says of its source, from the decisions of this request. */
  readonly answerTagsFor?: (principal: Principal, sourceId: string) => AnswerTags;
  readonly running: LookupRunning;
  readonly transport: LookupTransport;
  readonly sign: (text: string) => string;
  /** What the event keeps of the payload's hash: keyed, so the trail confirms no guess of what was sent. */
  readonly recordedHash: (payloadHash: string) => string;
  /** The writer of events that must be stored before the request leaves and before its answer is shown. */
  readonly durable: AuditSink;
  /** The queued writer, for what is only a record of what became of an approval. */
  readonly refusalAudit: AuditSink;
  readonly logger: { warn(fields: object, message: string): void };
  readonly now?: () => number;
}

/** The sender holds the person's one running lookup from before the approval is claimed until the answer is stored, so the provider's own guard has nothing left to do. */
const HELD_BY_THE_SENDER: LookupRunning = { isRunning: () => false, begin: () => () => undefined };
const changed = (): AppError => new AppError('CONFLICT', { reason: 'lookup-changed' });
const invalid = (): AppError => new AppError('INVALID_REQUEST', { reason: 'lookup-approval-invalid' });

/** Reads the subject again as the person may see it now and builds the payload, or says it changed. A source that cannot be reached is said plainly; every other failure is one answer. */
export function createLookupSender(deps: Deps): LookupSender {
  const now = deps.now ?? Date.now;

  async function queued(call: { readonly traceId: string; readonly principal: Principal }, approval: Pick<Approval, 'sourceId' | 'investigationId' | 'approvalId' | 'destinationId'>, reason: 'denied' | 'expired'): Promise<void> {
    await deps.refusalAudit.record({ actorId: call.principal.id, actorRole: call.principal.role, action: APPROVAL_AUDIT_ACTION, result: 'refused', sourceId: approval.sourceId, investigationId: approval.investigationId, resourceType: 'lookup-approval', resourceRef: approval.approvalId, traceId: call.traceId, detail: { lookup: { phase: 'approval', reason, destinationId: approval.destinationId } } }).catch(() => {
      deps.logger.warn({ event: 'lookup.audit_failed', action: APPROVAL_AUDIT_ACTION, traceId: call.traceId }, 'the record of an outside lookup could not be queued');
    });
  }

  function opened(call: { readonly principal: Principal }, token: string): { readonly approval: Approval; readonly expiresAtMs: number } {
    const found = openApproval(deps.sign, token, now());
    if (found === undefined || found.approval.actorId !== call.principal.id) throw invalid();
    return found;
  }

  async function store(event: AuditEvent): Promise<boolean> {
    try {
      await deps.durable.record(event);
      return true;
    } catch {
      deps.logger.warn({ event: 'lookup.audit_failed', action: event.action, traceId: event.traceId }, 'the record of an outside lookup could not be stored');
      return false;
    }
  }

  /** Whether the approval is still of what the person may do on the source, and of the source its id names now; asked before anything is read. */
  async function stillCurrent(call: { readonly traceId: string; readonly principal: Principal }, approval: Approval): Promise<boolean> {
    const source = deps.mapping.sources.find((candidate) => candidate.id === approval.sourceId);
    if (source === undefined) return false;
    let version: string;
    try {
      version = await deps.access.require({ traceId: call.traceId, principal: call.principal, sourceId: source.id, unanswered: 'fault' });
    } catch (error) {
      if (error instanceof AppError && error.code === 'NOT_FOUND') throw changed();
      throw error;
    }
    const mark = sourceMarkOf(deps.sign, identityHashOf(source));
    if (version === COMMUNITY_POLICY_VERSION) return (approval.sourceMark ?? mark) === mark;
    return sameAllowance(approval.policyVersion, version) && approval.sourceMark === mark;
  }

  /** What the source is decided as for the person now, as a read is held to it. */
  async function decidedNow(call: { readonly traceId: string; readonly principal: Principal }, approval: Approval): Promise<PlannedFrom> {
    try {
      const { view, policyVersion, masksValues } = await deps.access.requireView({ traceId: call.traceId, principal: call.principal, sourceId: approval.sourceId, unanswered: 'fault' });
      return { restriction: view.restriction, mask: masksValues(approval.mask), policyVersion };
    } catch (error) {
      if (error instanceof AppError && error.code === 'NOT_FOUND') throw changed();
      throw error;
    }
  }

  /** Uses up an approval that can no longer be sent, and refuses it as expired. */
  async function lapsed(call: { readonly traceId: string; readonly principal: Principal }, approval: Approval, beforeWrite: () => Promise<void>): Promise<never> {
    const claim = await deps.store.claimLookupApproval(approval.approvalId, { actorId: approval.actorId, investigationId: approval.investigationId, sourceId: approval.sourceId }, now(), beforeWrite);
    if (claim === 'expired' || claim === 'claimed') await queued(call, approval, 'expired');
    throw new AppError('CONFLICT', { reason: 'lookup-approval-expired', approvalMinutes: LOOKUP_APPROVAL_MINUTES });
  }

  return {
    async deny(call) {
      const { approval, expiresAtMs } = opened(call, call.approvalToken);
      // the policy is asked only where the recorded rules stop this process, and then only a person who may read the source is refused
      await deps.confirmRules(approval.sourceId).catch(() => deps.access.sourceVersion({ principal: call.principal, sourceId: approval.sourceId }));
      const claim = await deps.store.claimLookupApproval(approval.approvalId, { actorId: approval.actorId, investigationId: approval.investigationId, sourceId: approval.sourceId }, now(), call.beforeWrite);
      if (claim === 'other') throw invalid();
      if (claim === 'used') throw new AppError('CONFLICT', { reason: 'lookup-approval-used' });
      if (claim === 'expired' || expiresAtMs <= now()) await queued(call, approval, 'expired');
      else if (claim === 'unknown') throw new AppError('CONFLICT', { reason: 'lookup-approval-used' });
      else await queued(call, approval, 'denied');
    },

    async send(call) {
      const { principal, request } = call;
      const { approval, expiresAtMs } = opened(call, request.approvalToken);
      const binding = { actorId: approval.actorId, investigationId: approval.investigationId, sourceId: approval.sourceId };
      const withheld = { resourceType: 'lookup-approval', resourceRef: approval.approvalId, sourceId: approval.sourceId, investigationId: approval.investigationId };
      // made inside each claim of the approval, so that a person who has changed by then uses none up
      const unchangedAtClaim = async (): Promise<void> => {
        call.release?.actsAs(SEND_AUDIT_ACTION);
        await call.release?.confirm(withheld).catch((error: unknown) => {
          if (error instanceof AppError && error.code === 'CONFLICT') throw changed();
          throw error;
        });
      };
      await deps.access.sourceVersion({ principal, sourceId: approval.sourceId });
      if (expiresAtMs <= now() || !(await stillCurrent(call, approval))) await lapsed(call, approval, unchangedAtClaim);
      if (deps.running.isRunning(principal.id)) throw new AppError('CONFLICT', { reason: 'lookup-running' });

      // what the approval was made for must still be what is configured, readable and unchanged, or nothing is sent and nothing says which
      const destination = deps.registry.get(approval.destinationId);
      if (destination === undefined || destination.digest !== approval.destinationDigest) throw changed();
      if ((request.mask === true) !== approval.mask) throw changed();
      const stored = await deps.store.readInvestigation(approval.investigationId, principal.id);
      if (stored === undefined || stored.investigation.sourceId !== approval.sourceId || readOnlyStatusOf(stored.investigation.status) !== undefined || sourceStateOf(deps.mapping, stored.investigation) !== 'available') throw changed();
      // the read is held to a decision taken before the approval is asked about once more, so that what is read is read as what was approved
      const plannedFrom = await decidedNow(call, approval);
      if (!(await stillCurrent(call, approval))) await lapsed(call, approval, unchangedAtClaim);
      let node;
      try {
        node = await deps.entities.read({ traceId: call.traceId, principal, sourceId: approval.sourceId, entityType: approval.entityType, stableId: approval.stableId, mask: approval.mask, rate: 'count', unanswered: 'fault', plannedFrom, signal: call.signal });
      } catch (error) {
        if (error instanceof AppError && (error.code === 'NOT_FOUND' || error.code === 'ACCESS_DENIED' || error.code === 'CONFLICT')) throw changed();
        throw error;
      }
      const built = buildPayload(destination, node);
      if (built.entries.length === 0 || built.hash !== approval.payloadHash) throw changed();

      const end = deps.running.begin(principal.id);
      if (end === undefined) throw new AppError('CONFLICT', { reason: 'lookup-running' });
      try {
        // asked before the approval is taken, so that rules recorded while the source was read do not use it up
        await deps.access.sourceVersion({ principal, sourceId: approval.sourceId });
        const claim = await deps.store.claimLookupApproval(approval.approvalId, binding, now(), unchangedAtClaim);
        if (claim === 'other') throw invalid();
        if (claim === 'expired') {
          await queued(call, approval, 'expired');
          throw new AppError('CONFLICT', { reason: 'lookup-approval-expired', approvalMinutes: LOOKUP_APPROVAL_MINUTES });
        }
        if (claim !== 'claimed') throw new AppError('CONFLICT', { reason: 'lookup-approval-used' });

        const sendId = approval.approvalId;
        const base = { actorId: principal.id, actorRole: principal.role, sourceId: approval.sourceId, investigationId: approval.investigationId, resourceType: 'lookup-approval', resourceRef: sendId, traceId: call.traceId } as const;
        const parameters = built.entries.map((entry) => entry.parameter);
        // what became of a send whose first record is stored; when this cannot be stored too, the send is queued as unconfirmed
        const recordOutcome = async (outcome: LookupOutcome, code: LookupUnavailableCode | undefined, sizeBytes: number, dispatched: LookupDispatchState): Promise<boolean> => {
          if (await store({ ...base, action: OUTCOME_AUDIT_ACTION, result: outcome === 'found' || outcome === 'not-found' ? 'success' : 'failed', detail: { lookup: { phase: 'outcome', sendId, outcome, ...(code === undefined ? {} : { code }), sizeBytes, dispatched } } })) return true;
          await deps.refusalAudit.record({ ...base, action: UNCONFIRMED_AUDIT_ACTION, result: 'failed', detail: { lookup: { phase: 'unconfirmed', sendId, outcome, dispatched } } }).catch(() => {
            deps.logger.warn({ event: 'lookup.audit_failed', action: UNCONFIRMED_AUDIT_ACTION, traceId: call.traceId }, 'the record of an outside lookup could not be queued');
          });
          return false;
        };
        // the first record is stored before one byte leaves: when it cannot be, nothing is sent
        if (!(await store({ ...base, action: SEND_AUDIT_ACTION, result: 'success', detail: { lookup: { phase: 'send', sendId, destinationId: destination.id, parameters, payloadHash: deps.recordedHash(built.hash) } } }))) throw new AppError('AUDIT_UNAVAILABLE', { sent: false, dispatched: 'no' });

        // the values are of the source: the rules are confirmed for this send itself, and a refusal leaves nothing
        try {
          await deps.access.sourceVersion({ principal, sourceId: approval.sourceId });
        } catch (error) {
          if (!(await recordOutcome('cancelled', undefined, 0, 'no'))) throw new AppError('AUDIT_UNAVAILABLE', { sent: false, dispatched: 'no' });
          throw error;
        }

        const read: { bytes: number; dispatched: LookupDispatchState } = { bytes: 0, dispatched: 'no' };
        // a payload leaves only while the person is who the request started as, asked last, once the destination is found
        let refused: { readonly error: unknown } | undefined;
        const beforeDispatch = async (): Promise<void> => {
          try {
            await call.release?.confirm(withheld);
          } catch (error) {
            refused = { error };
            throw error;
          }
        };
        const provider = createLookupProvider(destination, principal.id, { transport: deps.transport, running: HELD_BY_THE_SENDER, read, beforeDispatch });
        let outcome: LookupOutcome;
        let code: LookupUnavailableCode | undefined;
        let shown: ReturnType<typeof shownItems> | undefined;
        try {
          const result = await provider.lookup({ approvalId: sendId, kind: destination.kind, subject: { sourceId: approval.sourceId, entityType: approval.entityType, stableId: approval.stableId }, parameters: Object.fromEntries(built.entries.map((entry) => [entry.parameter, entry.value])) }, call.signal);
          if (result.status === 'found') {
            outcome = 'found';
            read.dispatched = 'yes';
            shown = shownItems(result);
          } else if (result.status === 'not-found') {
            outcome = 'not-found';
            read.dispatched = 'yes';
          }
          else if (result.code === 'timeout') outcome = 'timed-out';
          else if (result.code === 'too-large') {
            // the answer came back, so the request had been written out
            outcome = 'too-large';
            read.dispatched = 'yes';
          }
          else {
            outcome = 'unavailable';
            code = unavailableCodeOf(result.code);
          }
        } catch (error) {
          if (refused !== undefined) {
            // nothing left, so the refusal is the answer whether or not the second record is stored; where it is not, the send is queued as unconfirmed
            await recordOutcome('cancelled', undefined, 0, 'no');
            // only a changed role or changed grants is the lookup's own refusal: a lost session, a lost source and a failed read answer as they are
            throw refused.error instanceof AppError && refused.error.code === 'CONFLICT' ? changed() : refused.error;
          }
          if (!(error instanceof LookupCancelled)) throw error;
          outcome = 'cancelled';
        }

        // the second record is stored before the answer is shown or used; when it cannot be, the answer is withheld and the send is unconfirmed
        if (!(await recordOutcome(outcome, code, read.bytes, read.dispatched))) throw new AppError('AUDIT_UNAVAILABLE', { sent: true, dispatched: read.dispatched });
        // the destination may say the values back, so its answer is given only to a person whose access is still what it was; the refusal says whether the payload left
        call.release?.answersDenied('lookup-result-withheld');
        await call.release?.confirmForRelease(withheld).catch((error: unknown) => {
          if (!(error instanceof AppError) || error.code !== 'ACCESS_DENIED') throw error;
          throw new AppError('ACCESS_DENIED', { reason: 'lookup-result-withheld', dispatched: read.dispatched });
        });
        return {
          outcome,
          ...(code === undefined ? {} : { code }),
          destination: { id: destination.id, label: destination.label, host: destination.host },
          retrievedAt: new Date(now()).toISOString(),
          dispatched: read.dispatched,
          sizeBytes: read.bytes,
          parameterNames: parameters,
          ...(outcome === 'timed-out' ? { timeoutSeconds: Math.max(1, Math.round(destination.timeoutMs / 1000)) } : {}),
          ...(outcome === 'too-large' ? { maxResultKiB: Math.max(1, Math.ceil(destination.maxResultBytes / 1024)) } : {}),
          ...(outcome === 'timed-out' ? { timeoutMs: destination.timeoutMs } : {}),
          ...(outcome === 'too-large' ? { maxResultBytes: destination.maxResultBytes } : {}),
          ...(shown === undefined ? {} : { items: shown }),
          ...deps.answerTagsFor?.(principal, approval.sourceId),
        };
      } finally {
        end();
      }
    },
  };
}
