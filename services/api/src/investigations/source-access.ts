import { COMMUNITY_POLICY_VERSION, type PolicyDecision } from '@neburyx/contracts';
import type { FastifyBaseLogger } from 'fastify';
import { AppError, RulesRefusal } from '../errors.js';
import type { AccessMark, AccessTags } from '../identity/access-tag.js';
import { listDecisionOf, sourceDecisionOf, type DeclaredTypesOf } from '../identity/source-decision.js';
import { sourceViewOf, viewUnderLimits, type SourceView } from '../gate/source-view.js';
import type { SavedLimitsReader } from '../mapping/limits-in-force.js';
import { entityLoadTemplate } from '../gate/templates/entity-load.js';
import { restrictionOf, type Restriction } from '../mapping/narrow.js';
import type { MappingModel, SourceModel } from '../mapping/model.js';
import { isRevealed } from '../masking/reveal-permit.js';
import type { RequestLimiter } from '../rate/request-limiter.js';
import type { AuditEvent, AuditSink, Principal, Seams } from '../seams/seams.js';
import { faultsWhenUnanswered } from '../seams/work-person.js';
import { holdDecision } from '../gate/one-decision.js';
import { noteSourceOf } from '../identity/request-sources.js';

const ENTITY_LOAD_AUDIT_ACTION = entityLoadTemplate.auditAction;
/** A saved investigation, or a view of one, asked for by a person who no longer holds the grant on its source. */
const SAVED_WORK_AUDIT_ACTION = 'investigation.open';

const UNAVAILABLE_DETAIL = { detail: { reason: 'policy-unavailable' } } as const;
const policyUnavailable = (decision: PolicyDecision): boolean => !decision.allowed && decision.reason === 'policy-unavailable';

interface SourceAccessCall {
  readonly traceId: string;
  readonly principal: Principal;
  readonly sourceId: string;
  /** The audit action of the denied event: the entity read's unless the caller names its own (a search). */
  readonly auditAction?: string;
  /** The caller's investigation the call is about, which the event of a refusal names. */
  readonly investigationId?: string;
  /** Counts the call as one request once the person may read the source: the shorthand for `require`, then `admit`. Only the call that is the request's own sets it. */
  readonly rate?: 'count';
  /** A policy that could not answer fails the call and records nothing, for a caller that would take something from the person on a refusal. */
  readonly unanswered?: 'fault';
  /** For a refusal: the policy answered that it could not decide, which the event says so that it is not read as a lost right. */
  readonly policyUnavailable?: boolean;
}

/** The grant check of a caller that records its own refusal. */
export interface GrantCheck {
  /** As `requireGrant`, answering nothing and recording nothing when the grant is not held. */
  heldGrant(call: { readonly traceId: string; readonly principal: Principal; readonly sourceId: string }): Promise<GrantHeld | undefined>;
}

/** The person's access as one page of a list over several sources is made under. */
interface ListAccess {
  /** What the pages of the list are bound to. */
  readonly version: string;
  /** Of the sources asked about, those the list shows: the ones the person may read, and the ones no longer configured. */
  readonly sourceIds: readonly string[];
  /** As `sourceVersion`, for one of the sources asked about. */
  versionOf(sourceId: string): string | undefined;
  /** Whether something of the source is hidden from the person. */
  restrictedOn(sourceId: string): boolean;
  /** What of the source is hidden from the person; none where nothing is. */
  restrictionOn(sourceId: string): Restriction | undefined;
}

/** What the decision that let a person at their saved work says of it: the mark the answer carries, for a signed-in person, and the types to leave out of it. */
export interface GrantHeld {
  readonly mark: AccessMark | undefined;
  readonly restriction: Restriction | undefined;
  readonly policyVersion: string;
}

/** What a request names of a source's mapping. */
export interface NamedTypes {
  readonly entityTypes?: readonly string[];
  readonly relationshipTypes?: readonly string[];
  readonly ruleIds?: readonly string[];
  readonly presetIds?: readonly string[];
}

/** Whether the request names something the mapping declares and the person does not see. */
function namesHidden(whole: SourceModel, seen: SourceModel, named: NamedTypes): boolean {
  const hidden = <T>(all: readonly T[], left: readonly T[], keyOf: (item: T) => string, names: readonly string[] = []): boolean =>
    names.some((name) => all.some((item) => keyOf(item) === name) && !left.some((item) => keyOf(item) === name));
  return (
    hidden(whole.entities, seen.entities, (entity) => entity.type, named.entityTypes) ||
    hidden(whole.relationships, seen.relationships, (row) => row.type, named.relationshipTypes) ||
    hidden(whole.derived, seen.derived, (rule) => rule.id, named.ruleIds) ||
    hidden(whole.presets, seen.presets, (preset) => preset.id, named.presetIds)
  );
}

/** Whether the person may read a source, asked before anything else about it is looked at. A source that is not configured and one the person may not read answer the same `NOT_FOUND`, so a link never tells them apart. The gate still authorizes the read. */
export interface SourceAccess {
  /** Answers the version of the decision that allowed it. */
  require(call: SourceAccessCall): Promise<string>;
  /** `require`, and with it the source as that same decision leaves it, which a service builds its requests from, and whether that decision masks personal data whatever the request asks. */
  requireView(call: SourceAccessCall): Promise<{
    readonly policyVersion: string;
    readonly view: SourceView;
    /** Whether a read of this request masks the person's values, as the gate will decide it, given what the request itself asks. */
    readonly masksValues: (asked: boolean) => boolean;
    /** The mark of that decision, for a signed-in person. */
    readonly mark?: AccessMark;
    /** The saved limits could not be read, so the view states the file's and nothing may be handed out without the gate, which refuses. */
    readonly limitsUnread?: true;
  }>;
  /** The largest page a read of the source may ask for in this request. */
  pageInForce?(sourceId: string, traceId: string): Promise<number>;
  /** Asks whether the person still holds the grant on the source of work they saved, configured or not: without it the work answers as a record that is not there. Nothing is read and no request is counted. Answers the mark of the decision, for a signed-in person. */
  requireGrant(call: { readonly traceId: string; readonly principal: Principal; readonly sourceId: string }): Promise<GrantHeld>;
  /** Stores a denied read and throws `NOT_FOUND`, for a request that names a type the person may not see: it answers as a record that is not there, and `AUDIT_UNAVAILABLE` when the event cannot be stored. */
  refuseHidden(call: SourceAccessCall): Promise<never>;
  /** Records a denied change of work that another person made and shared, and throws `ACCESS_DENIED`. */
  refuseNotOwner(call: SourceAccessCall): Promise<never>;
  /** Records a denied read of a source the person may not read, or one that is not configured, and throws `NOT_FOUND`. */
  refuseUnreadable(call: SourceAccessCall): Promise<never>;
  /** Refuses a type that the source, as the person sees it, does not have, with `NOT_FOUND`: recorded `denied` when something is hidden from them, since the type may be a hidden one, and `refused` otherwise. `AUDIT_UNAVAILABLE` when the event cannot be stored. */
  refuseType(call: SourceAccessCall, view: SourceView): Promise<never>;
  /** Whether the request names something of the source that is hidden from the person. */
  hides(sourceId: string, view: SourceView, named: NamedTypes): boolean;
  /** For a request that its checks are about to refuse: records `denied` when it names something hidden from the person, and nothing otherwise. The event is not waited for, so the time taken does not say which it was. */
  noteHidden(call: SourceAccessCall, view: SourceView, named: NamedTypes): void;
  /** Counts one request of the person on the source against its rate, or throws `RATE_LIMITED`. Asked after `require`, so a source the person may not read never answers it. */
  admit(call: { readonly traceId: string; readonly principal: Principal; readonly sourceId: string }): void;
  /** A source no longer in the configuration is kept: it is the person's own work and the policy cannot be asked about it. Nothing is audited, because nothing was read. */
  readable(call: { readonly principal: Principal; readonly sourceIds: readonly string[] }): Promise<string[]>;
  /** `readable`, `sourceVersion` and the version the cursors of a list are bound to, from one decision on each source. */
  list(call: { readonly principal: Principal; readonly sourceIds: readonly string[] }): Promise<ListAccess>;
  /** The version of the person's decision on one source, and none when they may not read it. A source no longer configured has one only for a person no sign-in resolved. */
  sourceVersion(call: { readonly principal: Principal; readonly sourceId: string }): Promise<string | undefined>;
}

/** A source that is no longer configured has no decision to take a version from: only for a person no sign-in resolved, whose access never changes, does it have one. */
const unconfiguredVersion = (principal: Principal): string | undefined => (principal.grantsVersion === undefined ? COMMUNITY_POLICY_VERSION : undefined);

export function createSourceAccess(deps: { readonly mapping: MappingModel; readonly seams: Pick<Seams, 'policy' | 'audit'>; /** The writer that stores an event before it returns, for a refusal that answers as something that is not there. */ readonly durableAudit: AuditSink; readonly declaredTypesOf?: DeclaredTypesOf | undefined; readonly logger: Pick<FastifyBaseLogger, 'warn'> & Partial<Pick<FastifyBaseLogger, 'info'>>; readonly limiter?: RequestLimiter; readonly tags?: AccessTags | undefined; readonly savedLimits?: SavedLimitsReader }): SourceAccess & GrantCheck {
  const refusalOf = (call: SourceAccessCall, configured: boolean, result: 'denied' | 'refused'): AuditEvent => ({ actorId: call.principal.id, actorRole: call.principal.role, action: call.auditAction ?? ENTITY_LOAD_AUDIT_ACTION, result, ...(configured ? { sourceId: call.sourceId } : {}), ...(configured && call.investigationId !== undefined ? { investigationId: call.investigationId } : {}), traceId: call.traceId, ...(call.policyUnavailable === true ? UNAVAILABLE_DETAIL : {}) });

  async function recordRefusal(call: SourceAccessCall, configured: boolean, result: 'denied' | 'refused'): Promise<void> {
    await deps.seams.audit.record(refusalOf(call, configured, result));
  }

  /** As `recordRefusal`, for a refusal whose answer is the same whether or not the event could be written. */
  async function noteRefusal(call: SourceAccessCall, configured: boolean, result: 'denied' | 'refused'): Promise<void> {
    await recordRefusal(call, configured, result).catch(() => {
      deps.logger.warn({ event: 'identity.refusal_not_recorded', traceId: call.traceId }, 'the event of a refusal could not be written');
    });
  }

  function admit(call: { readonly traceId: string; readonly principal: Principal; readonly sourceId: string }): void {
    if (deps.limiter === undefined) return;
    const source = deps.mapping.sources.find((candidate) => candidate.id === call.sourceId);
    if (source === undefined) return;
    try {
      deps.limiter.admit({ sourceId: call.sourceId, principalId: call.principal.id }, source.budgets.requestsPerMinute);
    } catch (error) {
      if (error instanceof AppError && error.code === 'RATE_LIMITED') {
        const { retryAfterMs } = error.details as { retryAfterMs: number };
        deps.logger.info?.({ event: 'request.rate_limited', traceId: call.traceId, sourceId: call.sourceId, retryAfterMs }, 'request rate limited');
      }
      throw error;
    }
  }

  /** A type refusal answers as a record that is not there, which is answered only once its event is stored: so is this, on the same writer, and the two answer alike when the store is down. */
  async function refuseAsMissing(call: SourceAccessCall, result: 'denied' | 'refused'): Promise<never> {
    await deps.durableAudit
      .record(refusalOf(call, true, result))
      .catch(() => {
        deps.logger.warn({ event: 'identity.refusal_not_recorded', traceId: call.traceId }, 'the event of a refusal could not be written');
        throw new AppError('AUDIT_UNAVAILABLE');
      });
    throw new AppError('NOT_FOUND');
  }

  async function refuse(call: SourceAccessCall, configured: boolean, decision: PolicyDecision): Promise<never> {
    await recordRefusal({ ...call, policyUnavailable: policyUnavailable(decision) }, configured, 'denied');
    throw new AppError('NOT_FOUND');
  }

  /** The policy's decision on a source. Whatever the policy throws is answered as one fault, so it never chooses the response. */
  async function decisionOn({ traceId, principal, sourceId }: { readonly traceId: string; readonly principal: Principal; readonly sourceId: string }): ReturnType<typeof sourceDecisionOf> {
    try {
      return await sourceDecisionOf(deps.seams.policy, { principal, sourceId }, deps.declaredTypesOf);
    } catch (error) {
      if (error instanceof RulesRefusal) throw error;
      deps.logger.warn({ event: 'identity.source_check_failed', traceId }, 'whether the person may read the source could not be read; the request is not run');
      throw new AppError('INTERNAL_ERROR');
    }
  }

  async function requireView(call: SourceAccessCall): ReturnType<SourceAccess['requireView']> {
    const source = deps.mapping.sources.find((candidate) => candidate.id === call.sourceId);
    // asked for an ID no source has too, so that a policy that fails answers both alike
    const decision = await decisionOn(call);
    if (faultsWhenUnanswered(call.unanswered) && !decision.allowed && decision.reason === 'policy-unavailable') {
      deps.logger.warn({ event: 'identity.source_check_failed', traceId: call.traceId }, 'whether the person may read the source could not be read; the request is not run');
      throw new AppError('INTERNAL_ERROR');
    }
    if (source === undefined || !decision.allowed) return refuse(call, source !== undefined, decision);
    // an answer can be made from this decision alone, a cached count or a refused type among them, so it is held as a read's is
    holdDecision(call.sourceId, { restriction: restrictionOf(decision), policyVersion: decision.policyVersion });
    noteSourceOf(call.principal, call.sourceId, call.auditAction ?? ENTITY_LOAD_AUDIT_ACTION);
    if (call.rate === 'count') admit(call);
    const masksValues = (asked: boolean): boolean => asked || (decision.maskSensitive && !isRevealed(decision, call.principal, call.sourceId, asked));
    const mark = deps.tags?.markOf(call.principal.id, decision, source);
    const saved = await deps.savedLimits?.of(call.sourceId, call.traceId);
    const view = viewUnderLimits(sourceViewOf(source, restrictionOf(decision)), saved === 'unavailable' ? undefined : saved?.get(call.sourceId));
    return { policyVersion: decision.policyVersion, view, masksValues, ...(mark === undefined ? {} : { mark }), ...(saved === 'unavailable' ? { limitsUnread: true as const } : {}) };
  }

  async function pageInForce(sourceId: string, traceId: string): Promise<number> {
    const source = deps.mapping.sources.find((candidate) => candidate.id === sourceId);
    if (source === undefined) return 1;
    const saved = await deps.savedLimits?.of(sourceId, traceId);
    return viewUnderLimits(sourceViewOf(source, undefined), saved === 'unavailable' ? undefined : saved?.get(sourceId)).source.budgets.maxPage;
  }

  function grantOf({ principal, sourceId }: { readonly principal: Principal; readonly sourceId: string }, decision: PolicyDecision): Awaited<ReturnType<GrantCheck['heldGrant']>> {
    if (!decision.allowed) return undefined;
    noteSourceOf(principal, sourceId, SAVED_WORK_AUDIT_ACTION);
    return { mark: deps.tags?.markOf(principal.id, decision, deps.mapping.sources.find((candidate) => candidate.id === sourceId)), restriction: restrictionOf(decision), policyVersion: decision.policyVersion };
  }

  async function heldGrant(call: { readonly traceId: string; readonly principal: Principal; readonly sourceId: string }): ReturnType<GrantCheck['heldGrant']> {
    return grantOf(call, await decisionOn(call));
  }

  async function requireGrant(call: { readonly traceId: string; readonly principal: Principal; readonly sourceId: string }): ReturnType<SourceAccess['requireGrant']> {
    const decision = await decisionOn(call);
    const held = grantOf(call, decision);
    if (held !== undefined) return held;
    const { traceId, principal, sourceId } = call;
    await deps.seams.audit.record({ actorId: principal.id, actorRole: principal.role, action: SAVED_WORK_AUDIT_ACTION, result: 'denied', sourceId, traceId, ...(policyUnavailable(decision) ? UNAVAILABLE_DETAIL : {}) }).catch(() => {
      throw new AppError('AUDIT_UNAVAILABLE');
    });
    throw new AppError('NOT_FOUND');
  }

  function hides(sourceId: string, view: SourceView, named: NamedTypes): boolean {
    const whole = deps.mapping.sources.find((source) => source.id === sourceId);
    return whole !== undefined && namesHidden(whole, view.source, named);
  }

  return {
    hides,
    admit,
    requireView,
    requireGrant,
    heldGrant,
    require: async (call) => (await requireView(call)).policyVersion,
    refuseHidden: (call) => refuseAsMissing(call, 'denied'),
    async refuseNotOwner(call) {
      await noteRefusal(call, true, 'denied');
      throw new AppError('ACCESS_DENIED');
    },
    async refuseUnreadable(call) {
      await noteRefusal(call, deps.mapping.sources.some((source) => source.id === call.sourceId), 'denied');
      throw new AppError('NOT_FOUND');
    },
    refuseType: (call, view) => refuseAsMissing(call, view.allowlist.hidden === undefined ? 'refused' : 'denied'),
    noteHidden(call, view, named) {
      if (hides(call.sourceId, view, named)) void noteRefusal(call, true, 'denied');
    },
    async list({ principal, sourceIds }) {
      const configured = deps.mapping.sources.map((source) => source.id);
      // a signed-in person's grant is asked for a source that is no longer configured too
      const asked = principal.grantsVersion === undefined ? configured : [...new Set([...configured, ...sourceIds])];
      const { version, versions, restrictions } = await listDecisionOf(deps.seams.policy, { principal, configured: asked, listed: sourceIds }, deps.declaredTypesOf);
      return {
        version,
        sourceIds: sourceIds.filter((id) => !asked.includes(id) || versions.has(id)),
        versionOf: (sourceId) => (configured.includes(sourceId) ? versions.get(sourceId) : unconfiguredVersion(principal)),
        restrictedOn: (sourceId) => restrictions.has(sourceId),
        restrictionOn: (sourceId) => restrictions.get(sourceId),
      };
    },
    async sourceVersion({ principal, sourceId }) {
      if (!deps.mapping.sources.some((source) => source.id === sourceId)) return unconfiguredVersion(principal);
      const decision = await sourceDecisionOf(deps.seams.policy, { principal, sourceId }, deps.declaredTypesOf);
      return decision.allowed ? decision.policyVersion : undefined;
    },
    async readable(call) {
      const decided = await Promise.all(
        call.sourceIds.map(async (sourceId) => {
          if (call.principal.grantsVersion === undefined && !deps.mapping.sources.some((source) => source.id === sourceId)) return true;
          return (await sourceDecisionOf(deps.seams.policy, { principal: call.principal, sourceId }, deps.declaredTypesOf)).allowed;
        }),
      );
      return call.sourceIds.filter((_sourceId, index) => decided[index] === true);
    },
  };
}
